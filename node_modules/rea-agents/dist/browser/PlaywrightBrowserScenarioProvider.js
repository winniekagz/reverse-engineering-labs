import { QueuedProviderClose } from "../providers/QueuedProviderClose.js";
import { finalizedResult, runOwned } from "../providers/runOwned.js";
import { withPlaywrightExecutionBoundary, PLAYWRIGHT_CLEANUP_CONFIRMATION_TIMEOUT_MS, } from "./PlaywrightExecutionBoundary.js";
import { analysisErrorWithCleanupDependencies, providerCleanupErrorFromFailures, } from "../domain/analysisErrorCleanup.js";
import { AnalysisCleanupLease, AnalysisCleanupLeaseGroup, } from "../resources/index.js";
import { ProviderCleanupError } from "../domain/providerCleanupError.js";
import { BROWSER_SCENARIO_START_STEP_ID, } from "../domain/browserScenarioValues.js";
import { browserScenarioCaptureSchema, } from "../domain/browserScenarioCapture.js";
import { classifyBrowserScenarioCompleteness, } from "../domain/browserScenarioCaptureValues.js";
import { AnalysisError } from "../domain/analysisErrorBase.js";
import { AnalysisCancelledError, AnalysisCapabilityUnavailableError, } from "../domain/analysisErrorCore.js";
import { BrowserObservationError, browserCleanupObservation, } from "../domain/browserObservationError.js";
import { ProviderAdapterError } from "../domain/providerAdapterError.js";
import { err, ok } from "../domain/result.js";
import { notExecutedActionError, } from "./ScenarioActionSequence.js";
import { browserScenarioCaptureData, browserScenarioGlobalCompleteness, completedCaptureWithIncompleteCleanup, } from "./BrowserScenarioPartialObservation.js";
const OPERATION = "capture_browser_scenario";
import { PLAYWRIGHT_BROWSER_SCENARIO_PROVIDER_IDENTITY } from "./providerIdentities.js";
const SNAPSHOT_KINDS = [
    "screenshot",
    "dom",
    "accessibility",
    "url",
    "history",
    "storage",
];
const requestedForStep = (scenario, stepIndex) => new Set([
    ...scenario.capture.after_each_step,
    ...(stepIndex === scenario.actions.length ? scenario.capture.at_end : []),
]);
const unavailableArtifacts = (requested, reason) => {
    const state = (kind) => requested.has(kind)
        ? { state: "missing", reason }
        : { state: "not_requested" };
    return {
        screenshot: state("screenshot"),
        dom: state("dom"),
        accessibility: state("accessibility"),
        url: state("url"),
        history: state("history"),
        storage: state("storage"),
    };
};
const stepCompleteness = (artifacts, status) => {
    const missing = SNAPSHOT_KINDS.filter((section) => artifacts[section].state === "missing");
    const truncated = SNAPSHOT_KINDS.filter((section) => artifacts[section].state === "truncated");
    if (status !== "completed")
        missing.push("action");
    return classifyBrowserScenarioCompleteness(missing, truncated);
};
const createStep = (input) => {
    const base = {
        step_index: input.stepIndex,
        step_id: input.stepId,
        action: input.action,
        elapsed_ms: input.elapsedMs,
        before_url: input.beforeUrl,
        after_url: input.afterUrl,
        event_sequence_start: input.eventStart,
        event_sequence_end: input.eventEnd,
        artifacts: input.artifacts,
        completeness: stepCompleteness(input.artifacts, input.status),
    };
    return input.status === "completed"
        ? { ...base, status: "completed", error: null }
        : { ...base, status: input.status, error: input.error };
};
const initialStep = async (input) => {
    const { session, scenario, elapsedMs, signal } = input;
    const artifacts = await session.capture(requestedForStep(scenario, 0), signal);
    return createStep({
        stepIndex: 0,
        stepId: BROWSER_SCENARIO_START_STEP_ID,
        action: "goto_start",
        status: "completed",
        elapsedMs,
        beforeUrl: session.sanitizeUrl(session.initialUrl),
        afterUrl: session.sanitizeUrl(session.currentUrl()),
        error: null,
        eventStart: 1,
        eventEnd: session.lastEventSequence(),
        artifacts,
    });
};
const executeStep = async (input) => {
    const { session, scenario, action, stepIndex, stoppedBy, signal } = input;
    const beforeUrl = session.sanitizeUrl(session.currentUrl());
    const eventStart = session.nextEventSequence();
    const requested = requestedForStep(scenario, stepIndex);
    if (stoppedBy !== undefined) {
        const error = notExecutedActionError(stoppedBy);
        return createStep({
            stepIndex,
            stepId: action.step_id,
            action: action.action,
            status: "cancelled",
            elapsedMs: 0,
            beforeUrl,
            afterUrl: beforeUrl,
            error,
            eventStart,
            eventEnd: session.lastEventSequence(),
            artifacts: unavailableArtifacts(requested, error),
        });
    }
    const actionStartedAt = performance.now();
    session.setStep(stepIndex);
    const requestCancelled = () => signal?.aborted === true;
    let outcome = {
        status: "completed",
        error: null,
    };
    if (requestCancelled()) {
        outcome = { status: "cancelled", error: "scenario request cancelled" };
    }
    else {
        try {
            await session.perform(action, signal);
        }
        catch (cause) {
            outcome = {
                status: cause instanceof AnalysisCancelledError ||
                    (cause instanceof AnalysisError && cause.userCategory === "cancelled")
                    ? "cancelled"
                    : "failed",
                error: session.redactError(cause),
            };
        }
    }
    const artifacts = outcome.status === "cancelled" || requestCancelled()
        ? unavailableArtifacts(requested, "scenario request cancelled")
        : await session.capture(requested, signal);
    return createStep({
        stepIndex,
        stepId: action.step_id,
        action: action.action,
        ...outcome,
        elapsedMs: Math.max(0, Math.round(performance.now() - actionStartedAt)),
        beforeUrl,
        afterUrl: session.sanitizeUrl(session.currentUrl()),
        eventStart,
        eventEnd: session.lastEventSequence(),
        artifacts,
    });
};
const runScenario = async (openSession, scenario, options, retainCleanup) => {
    if (options.signal?.aborted)
        throw new BrowserObservationError(OPERATION, "cancelled", {
            cause: options.signal.reason,
        });
    const startedAt = performance.now();
    const session = await openSession(scenario, {
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        retainCleanup,
    });
    const steps = [];
    let cleanup = "incomplete";
    let primary;
    let incompleteCleanup;
    const completeCapture = () => {
        if (incompleteCleanup !== undefined)
            return completedCaptureWithIncompleteCleanup({
                session,
                scenario,
                startedAt,
                steps,
                cleanup: incompleteCleanup,
            });
        const completeness = browserScenarioGlobalCompleteness(session, steps);
        return browserScenarioCaptureSchema.parse({
            ...browserScenarioCaptureData({
                session,
                scenario,
                startedAt,
                steps,
                cleanup,
            }),
            completeness,
        });
    };
    const partial = (limitation) => ({
        kind: "browser-scenario-observation",
        capture: browserScenarioCaptureData({
            session,
            scenario,
            startedAt,
            steps,
            cleanup,
            limitations: [limitation],
        }),
    });
    const cleanupLimitation = "Scenario observations are partial because browser cleanup could not be confirmed.";
    const finalized = await runOwned(async () => {
        steps.push(await initialStep({
            session,
            scenario,
            elapsedMs: Math.max(0, Math.round(performance.now() - startedAt)),
            signal: options.signal,
        }));
        let stoppedBy;
        for (const [offset, action] of scenario.actions.entries()) {
            const step = await executeStep({
                session,
                scenario,
                action,
                stepIndex: offset + 1,
                stoppedBy,
                signal: options.signal,
            });
            steps.push(step);
            if (stoppedBy === undefined && step.status !== "completed")
                stoppedBy = step.status;
        }
        return ok(undefined);
    }, {
        providerId: PLAYWRIGHT_BROWSER_SCENARIO_PROVIDER_IDENTITY.id,
        operation: OPERATION,
        signal: options.signal,
        inspectPrimary: (result) => {
            if (!result.ok)
                primary = result.error;
        },
        close: async () => {
            try {
                cleanup = await session.close();
            }
            catch (cause) {
                primary?.retainPartialObservation(partial(cleanupLimitation));
                const observation = browserCleanupObservation(cause);
                const redactText = (value) => session.redactError(new Error(value));
                retainCleanup(session.cleanupLease, redactText);
                if (primary === undefined &&
                    options.signal?.aborted !== true &&
                    steps.every(({ status }) => status === "completed") &&
                    session.captureFinalized?.() === true) {
                    incompleteCleanup = {
                        reason: redactText(observation.reason),
                        resources: observation.resources.map(redactText),
                    };
                    return;
                }
                const failure = new BrowserObservationError(OPERATION, "cleanup_failed", {
                    cause,
                    cleanup: observation,
                    detail: `Browser scenario cleanup could not be confirmed: ${observation.reason}. Collected steps and events are retained in partial_observation. Review the reported resources before retrying.`,
                });
                new AnalysisCleanupLeaseGroup(failure, [session.cleanupLease]);
                throw failure;
            }
            primary?.retainPartialObservation(partial("Scenario capture ended after an operation failed; uncollected steps are not represented."));
        },
        partial: () => {
            if (cleanup === "incomplete")
                return partial(cleanupLimitation);
            const capture = completeCapture();
            return {
                kind: "browser-scenario-observation",
                capture: {
                    ...capture,
                    limitations: [
                        ...capture.limitations,
                        "Scenario capture was cancelled; collected steps, observations, and cleanup state are retained.",
                    ],
                },
            };
        },
    });
    const result = finalizedResult(finalized);
    if (!result.ok)
        throw result.error;
    return completeCapture();
};
/** Controlled Playwright/CDP scenario driver with exact process ownership. */
export class PlaywrightBrowserScenarioProvider {
    openSession;
    #tail = Promise.resolve();
    #closeState = new QueuedProviderClose();
    #pendingCleanup = new Map();
    constructor(openSession) {
        this.openSession = openSession;
    }
    identity() {
        return PLAYWRIGHT_BROWSER_SCENARIO_PROVIDER_IDENTITY;
    }
    captureScenario(scenario, options = {}) {
        if (this.#closeState.requested)
            return Promise.resolve(err(this.#closedError()));
        const operation = this.#tail.then(() => this.#closeState.requested
            ? err(this.#closedError())
            : this.#captureScenario(scenario, options));
        this.#tail = operation.then(() => undefined, () => undefined);
        return operation;
    }
    async #captureScenario(scenario, options) {
        const pending = await this.#retryCleanup();
        if (pending !== undefined)
            return err(pending);
        const retained = [];
        try {
            return ok(await runScenario(this.openSession, scenario, options, (lease, redactText = (value) => value) => {
                this.#pendingCleanup.set(lease, redactText);
                retained.push(lease);
            }));
        }
        catch (cause) {
            const primary = cause instanceof AnalysisError
                ? cause
                : new ProviderAdapterError(PLAYWRIGHT_BROWSER_SCENARIO_PROVIDER_IDENTITY.id, OPERATION, { cause });
            // A lease the failed attempt already released is not retained cleanup.
            for (const lease of retained)
                if (lease.released)
                    this.#pendingCleanup.delete(lease);
            const unreleased = retained.filter((lease) => !lease.released);
            if (unreleased.length === 0)
                return err(primary);
            const cleanup = new ProviderCleanupError(PLAYWRIGHT_BROWSER_SCENARIO_PROVIDER_IDENTITY.id, unreleased.flatMap((lease) => (lease.cleanupResources ?? []).map(this.#pendingCleanup.get(lease) ?? ((value) => value))), { reason: "Browser scenario cleanup capabilities remain retained." }, { operation: OPERATION, cause });
            this.#bindCleanup(cleanup, unreleased);
            return err(analysisErrorWithCleanupDependencies(primary, cleanup, OPERATION));
        }
    }
    async close() {
        return this.#closeState.closeAfter(this.#tail, () => this.#retryCleanup());
    }
    #closedError() {
        return new AnalysisCapabilityUnavailableError(PLAYWRIGHT_BROWSER_SCENARIO_PROVIDER_IDENTITY.id, OPERATION, "Browser scenario provider is closing.");
    }
    #bindCleanup(error, leases) {
        new AnalysisCleanupLeaseGroup(error, leases);
        const projections = this.#pendingCleanup;
        error.bindCleanupResourceOwner({
            get cleanupResources() {
                const pending = leases.filter((lease) => !lease.released);
                if (pending.some((lease) => lease.cleanupResources === undefined))
                    return undefined;
                return [
                    ...new Set(pending.flatMap((lease) => (lease.cleanupResources ?? []).map(projections.get(lease) ?? ((value) => value)))),
                ];
            },
        });
    }
    async #retryCleanup() {
        const failures = [];
        for (const [pending, redactText] of this.#pendingCleanup) {
            try {
                await withPlaywrightExecutionBoundary(() => pending.release(), PLAYWRIGHT_CLEANUP_CONFIRMATION_TIMEOUT_MS);
                this.#pendingCleanup.delete(pending);
            }
            catch (cause) {
                const failure = new ProviderCleanupError(PLAYWRIGHT_BROWSER_SCENARIO_PROVIDER_IDENTITY.id, (pending.cleanupResources ?? []).map(redactText), {
                    reason: redactText(browserCleanupObservation(cause).reason),
                }, { operation: OPERATION, cause });
                this.#bindCleanup(failure, [pending]);
                failures.push(failure);
            }
        }
        if (failures.length === 0)
            return undefined;
        if (failures.length === 1)
            return failures[0];
        return providerCleanupErrorFromFailures(PLAYWRIGHT_BROWSER_SCENARIO_PROVIDER_IDENTITY.id, failures, "One or more browser scenario resources remain owned.", { operation: OPERATION, message: "Browser scenario cleanup failed" });
    }
}
