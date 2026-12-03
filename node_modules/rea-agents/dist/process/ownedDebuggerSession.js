import { readFile } from "node:fs/promises";
import { HOST_PLATFORM } from "../platform/HostPlatform.js";
import { DEBUGGER_COMMAND_DEADLINE_SETTING, DEBUGGER_MAX_COMMAND_OUTPUT_BYTES_SETTING, } from "../config/debuggerSessionLimits.js";
import { analysisSettingLimit } from "../domain/analysisSettingDefinitions.js";
import { AnalysisCancelledError, AnalysisCapabilityUnavailableError, AnalysisResourceConstraintError, cancelledBy, } from "../domain/analysisErrorCore.js";
import { parseLinuxProcessStat } from "./LinuxProcessStat.js";
import { OwnedDebuggerCleanupError, OwnedDebuggerStopFailure, } from "./ownedDebuggerCleanupError.js";
import { errorMessage } from "../kernel/errorMessage.js";
/**
 * A provider's refusal or failure to detach its inferior, naming why. Other
 * detach errors are reported as `detach-failed`.
 */
export class OwnedDebuggerDetachFailure extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
        this.name = "OwnedDebuggerDetachFailure";
    }
}
const RUNTIME_DEBUGGER_SETTINGS = {
    [DEBUGGER_COMMAND_DEADLINE_SETTING]: "debugger.command_deadline_ms",
    [DEBUGGER_MAX_COMMAND_OUTPUT_BYTES_SETTING]: "debugger.max_command_output_bytes",
};
const runtimeDebuggerSetting = (admission) => RUNTIME_DEBUGGER_SETTINGS[admission.setting];
/** Structured limit for a debugger budget that update_analysis_settings can change. */
export const debuggerAnalysisLimit = (admission) => {
    const setting = runtimeDebuggerSetting(admission);
    return setting === undefined
        ? undefined
        : analysisSettingLimit(setting, admission.value, admission.source);
};
/** Structured facts a limit error exposes. The sentence is display text. */
export const debuggerAdmissionDiagnostics = (admission) => {
    const analysisSetting = runtimeDebuggerSetting(admission);
    const update_mode = analysisSetting === undefined ? "restart" : "runtime";
    return {
        setting: admission.setting,
        effective_value: admission.value,
        source: admission.source,
        default_value: admission.defaultValue,
        minimum: admission.minimum,
        maximum: admission.maximum,
        unit: admission.unit,
        update_mode,
        pending_restart: false,
        ...(analysisSetting === undefined
            ? {}
            : { analysis_setting: analysisSetting }),
    };
};
/** Name the setting, the effective value, its source, and the range. */
export const debuggerAdmissionRecovery = (admission) => {
    const facts = debuggerAdmissionDiagnostics(admission);
    const identity = facts.analysis_setting === undefined
        ? admission.setting
        : `${facts.analysis_setting} (launch seed ${admission.setting})`;
    const change = facts.update_mode === "runtime"
        ? `It can be changed at runtime with update_analysis_settings.`
        : `Set ${admission.setting} in the environment that starts REA to a positive decimal integer from ${String(admission.minimum)} to ${String(admission.maximum)}, then restart REA.`;
    return `The effective ${identity} value is ${String(admission.value)} ${admission.unit} (source ${admission.source}; default ${String(admission.defaultValue)} ${admission.unit}, floor ${String(admission.minimum)} ${admission.unit}, maximum ${String(admission.maximum)} ${admission.unit}). ${change}`;
};
/** Fixed startup deadline. Distinct from the shared command deadline setting. */
export const fixedDeadlineGuidance = (what, timeoutMs) => ({
    userMessage: `${what} reached its ${String(timeoutMs)} ms deadline (deadlineExpired). This release has no runtime override.`,
    remediationAction: `This ${String(timeoutMs)} ms deadline has no runtime override. Allow execution, cleanup and delivery headroom in the outer MCP client deadline. Confirm outstanding work and cleanup before retrying.`,
});
/** Shared command deadline. The setting, not a per-provider constant, owns the cap. */
export const configurableDeadlineGuidance = (what, admission) => {
    const recovery = debuggerAdmissionRecovery(admission);
    const limit = debuggerAnalysisLimit(admission);
    return {
        userMessage: `${what} reached its ${String(admission.value)} ms deadline (deadlineExpired). ${recovery}`,
        remediationAction: recovery,
        diagnostics: debuggerAdmissionDiagnostics(admission),
        ...(limit === undefined ? {} : { limit }),
    };
};
/** Capacity refusal whose projection carries the setting, value, source, and range. */
export const debuggerResourceConstraintError = (operation, resource, summary, remediation, admission, reported) => {
    const facts = debuggerAdmissionDiagnostics(admission);
    const recovery = debuggerAdmissionRecovery(admission);
    const limit = debuggerAnalysisLimit(admission);
    return new AnalysisResourceConstraintError(operation, resource, `${summary} ${recovery}`, { ...facts, ...reported }, {
        remediationAction: `${remediation} ${recovery}`,
        diagnostics: facts,
        ...(limit === undefined ? {} : { limit }),
    });
};
/**
 * Failure a debugger session keeps while its process is not confirmed stopped.
 * A later cleanup retry reports it again, so it keeps the primary outcome: a
 * cancellation stays a cancellation with the caller's reason instead of
 * becoming a capability refusal for the target.
 */
/**
 * The cleanup observation and diagnostic an incomplete stop adds to any error
 * that reports it. The code projects as `details.diagnostics.debugger_cleanup`.
 */
export const incompleteStopFacts = ({ code, reason }, resources) => ({
    cleanup: { reason, resources: [...resources] },
    diagnostics: { debugger_cleanup: code },
});
export const retainedDebuggerCleanupFailure = (debugger_, operation, { code, reason }, resources, callerOptions = {}) => {
    const { cleanup, diagnostics } = incompleteStopFacts({ code, reason }, resources);
    const options = {
        ...callerOptions,
        diagnostics: { ...callerOptions.diagnostics, ...diagnostics },
    };
    const primary = options.cause;
    if (primary instanceof AnalysisCancelledError) {
        const { cause: _, ...cancelledOptions } = options;
        return cancelledBy(operation, primary, {
            ...cancelledOptions,
            capturedOutput: options.capturedOutput ?? primary.capturedOutput,
            partialObservation: options.partialObservation ?? primary.partialObservation,
            cleanup,
        });
    }
    return new AnalysisCapabilityUnavailableError(debugger_.provider, operation, `The owned ${debugger_.displayName} process could not be confirmed stopped: ${reason}`, { ...options, cleanup });
};
const DETACH_TIMEOUT_MS = 1_000;
const MAX_LATE_DEBUGGER_OUTPUT_BYTES = 64 * 1024;
/** Read one Linux identity; absence is distinct from unreadable or malformed data. */
export const readLinuxProcessStartTime = async (pid) => {
    if (HOST_PLATFORM.platform !== "linux")
        throw new Error("Inferior process identity verification requires Linux /proc.");
    let stat;
    try {
        stat = await readFile(`/proc/${pid}/stat`, "utf8");
    }
    catch (cause) {
        if (typeof cause === "object" &&
            cause !== null &&
            "code" in cause &&
            cause.code === "ENOENT")
            return null;
        throw cause;
    }
    const parsed = parseLinuxProcessStat(stat);
    if (parsed === undefined || parsed.pid !== Number(pid))
        throw new Error(`Inferior PID ${pid} has an unreadable process identity.`);
    return parsed.startTime;
};
/** Confirm only that every previously identified inferior process has ended. */
export const verifyOwnedInferiorsEnded = async (identities, readStartTime = readLinuxProcessStartTime) => {
    let foundIdentity = false;
    for (const identity of identities) {
        foundIdentity = true;
        const observed = await readStartTime(identity.pid);
        if (observed === identity.startTime)
            return false;
    }
    return foundIdentity;
};
const detachAttempts = new WeakMap();
const detachOutcomes = new WeakMap();
const isVerifiedDetachResult = (result) => typeof result === "object" &&
    result !== null &&
    (("status" in result && result.status === "no-inferior") ||
        ("status" in result &&
            result.status === "detached" &&
            "outputSink" in result &&
            result.outputSink === "durable"));
/** Preserve a provider's declaration that only termination remains. */
const detachOutcomeFor = (result) => isVerifiedDetachResult(result)
    ? { kind: "confirmed" }
    : result.status === "unavailable"
        ? { kind: "unavailable", reason: result.reason }
        : { kind: "unconfirmed" };
const waitForInferiorDetach = async (session, detach) => {
    let attempt = detachAttempts.get(session);
    if (attempt === undefined) {
        // Providers may use `this` to access their command transport.
        const pending = Promise.resolve().then(() => detach.call(session));
        const tracked = pending.then((result) => {
            detachAttempts.delete(session);
            detachOutcomes.set(session, detachOutcomeFor(result));
            return result;
        }, (cause) => {
            detachAttempts.delete(session);
            detachOutcomes.set(session, { kind: "unconfirmed" });
            throw cause;
        });
        attempt = tracked;
        detachAttempts.set(session, tracked);
    }
    let timer;
    try {
        return await Promise.race([
            attempt,
            new Promise((resolve) => {
                timer = setTimeout(() => resolve(undefined), DETACH_TIMEOUT_MS);
            }),
        ]);
    }
    finally {
        clearTimeout(timer);
    }
};
const finishExitedDebuggerSession = async (session, debuggerName, platform, status, reason) => {
    try {
        session.supervisor.limitAdditionalOutputBytes(MAX_LATE_DEBUGGER_OUTPUT_BYTES);
        if (!(await session.supervisor.waitForOutputClose(1_000))) {
            return {
                status: "incomplete",
                code: "output-unsettled",
                reason: platform === "win32"
                    ? `Owned ${debuggerName} process leader exited, but its Windows Job Object still has active descendants or has not reported settlement.`
                    : `Owned ${debuggerName} process leader exited, but inherited output streams are still open or have not reported settlement.`,
            };
        }
    }
    catch (cause) {
        return {
            status: "incomplete",
            code: "output-unsettled",
            reason: platform === "win32"
                ? `Owned ${debuggerName} Windows Job Object settlement could not be verified: ${errorMessage(cause)}`
                : `Owned ${debuggerName} inherited output stream settlement could not be verified: ${errorMessage(cause)}`,
        };
    }
    if (platform !== "win32")
        session.supervisor.unrefOutputStreams();
    session.supervisor.dispose();
    return status === "stopped_inferior_unknown"
        ? {
            status,
            reason: reason ??
                `Owned ${debuggerName} was terminated without a verified inferior detach.`,
        }
        : { status };
};
/**
 * Stop only the directly owned debugger process, never its process group or target.
 * A provider may declare detach `unavailable` when its command transport cannot
 * resynchronize; the owned process is then terminated and the inferior's state
 * and output route remain unknown. The caller must permanently close command
 * admission before the first attempt; retries retain completed detach facts
 * while process termination is pending.
 */
export const stopOwnedDebuggerProcess = async (session, debuggerName, options = {}) => {
    const platform = options.platform ?? HOST_PLATFORM.platform;
    if (session.exited) {
        if (detachAttempts.has(session))
            return {
                status: "incomplete",
                code: "detach-pending",
                reason: `Owned ${debuggerName} inferior detach is still pending after the process exited.`,
            };
        const detachOutcome = detachOutcomes.get(session);
        if (detachOutcome?.kind === "unconfirmed" ||
            (detachOutcome === undefined && session.inferiorStateUnknown?.() === true)) {
            try {
                if ((await session.verifyInferiorsEndedAfterExit?.()) !== true)
                    return {
                        status: "incomplete",
                        code: "inferior-disposition-unverified",
                        reason: `Owned ${debuggerName} inferior disposition was not verified before the debugger exited, and no owner proof confirms the identified inferior processes have ended.`,
                    };
                detachOutcomes.set(session, { kind: "inferior-ended" });
            }
            catch (cause) {
                return {
                    status: "incomplete",
                    code: "inferior-identity-unverified",
                    reason: `Owned ${debuggerName} inferior process identity could not be verified after debugger exit: ${errorMessage(cause)}`,
                };
            }
        }
        // A recorded provider declaration already established that serialized
        // detach is impossible; process exit cannot turn that into a verified one.
        return finishExitedDebuggerSession(session, debuggerName, platform, detachOutcome?.kind === "unavailable"
            ? "stopped_inferior_unknown"
            : "already_exited", detachOutcome?.kind === "unavailable" ? detachOutcome.reason : undefined);
    }
    if (platform === "win32")
        return {
            status: "incomplete",
            code: "windows-stop-unsafe",
            reason: `Owned ${debuggerName} process cannot be stopped safely on Windows because job termination can also terminate its inferior processes.`,
        };
    // Admission remains closed once cleanup starts. A verified detach is an
    // owned completion fact, even when terminating the debugger later fails.
    // Retrying the command transport can no longer improve that fact and may
    // block termination if shutdown already made the transport unavailable.
    // An `unavailable` declaration is equally final: serialized detach cannot
    // be performed now, so only terminating the owned process completes
    // cleanup, with the inferior's disposition left unknown.
    let unverifiedTerminationReason;
    const detachOutcome = detachOutcomes.get(session);
    if (detachOutcome?.kind !== "confirmed") {
        if (detachOutcome?.kind === "unavailable") {
            unverifiedTerminationReason = detachOutcome.reason;
        }
        else {
            try {
                if (session.detachInferior === undefined) {
                    detachOutcomes.set(session, { kind: "unconfirmed" });
                    return {
                        status: "incomplete",
                        code: "detach-unsupported",
                        reason: `Owned ${debuggerName} inferior detach cannot be verified because the provider has no detach capability.`,
                    };
                }
                const detached = await waitForInferiorDetach(session, session.detachInferior);
                if (detached === undefined)
                    return {
                        status: "incomplete",
                        code: "detach-timeout",
                        reason: `Owned ${debuggerName} inferior detach was not verified within ${String(DETACH_TIMEOUT_MS)} ms. This release has no runtime override.`,
                    };
                if (detached.status === "unavailable") {
                    unverifiedTerminationReason = detached.reason;
                }
                else if (!isVerifiedDetachResult(detached)) {
                    detachOutcomes.set(session, { kind: "unconfirmed" });
                    return {
                        status: "incomplete",
                        code: "detach-unconfirmed",
                        reason: `Owned ${debuggerName} provider did not confirm no inferior or detachment with a durable output sink.`,
                    };
                }
                else
                    detachOutcomes.set(session, { kind: "confirmed" });
            }
            catch (cause) {
                return {
                    status: "incomplete",
                    code: cause instanceof OwnedDebuggerDetachFailure
                        ? cause.code
                        : "detach-failed",
                    reason: `Owned ${debuggerName} inferior detach could not be verified: ${errorMessage(cause)}`,
                };
            }
        }
    }
    session.launched.process.kill("SIGTERM");
    if (!(await session.supervisor.waitForExit(300))) {
        session.launched.process.kill("SIGKILL");
        const exitedAfterKill = await session.supervisor.waitForExit(1_000);
        if (exitedAfterKill)
            return finishExitedDebuggerSession(session, debuggerName, platform, unverifiedTerminationReason === undefined
                ? "stopped"
                : "stopped_inferior_unknown", unverifiedTerminationReason);
        return {
            status: "incomplete",
            code: "process-did-not-exit",
            reason: `Owned ${debuggerName} process did not exit after direct termination.`,
        };
    }
    return finishExitedDebuggerSession(session, debuggerName, platform, unverifiedTerminationReason === undefined
        ? "stopped"
        : "stopped_inferior_unknown", unverifiedTerminationReason);
};
/**
 * Stop every owned session and retain failed sessions for possible recovery.
 * Callers must block replacement admission and drain in-flight starts until
 * this settles; incomplete cleanup leaves the old owner in the map for retry.
 *
 * Closing all sessions means their owner is finishing, so a retained session
 * stops holding the host's event loop, as a supervised provider does after
 * incomplete cleanup. Ownership in this process is unchanged, and a retry
 * restores the references.
 */
export const closeOwnedDebuggerSessions = async (sessions, stop, debuggerName) => {
    const entries = [...sessions.entries()];
    for (const [, session] of entries)
        session.supervisor.ref();
    const results = await Promise.allSettled(entries.map(async ([, session]) => stop(session)));
    const failures = [];
    const retained = [];
    for (const [index, settled] of results.entries()) {
        const [key, session] = entries[index];
        if (settled.status === "rejected") {
            failures.push(settled.reason instanceof Error
                ? settled.reason
                : new Error(String(settled.reason)));
            retained.push(session);
        }
        else if (settled.value.status === "incomplete") {
            failures.push(new OwnedDebuggerStopFailure(settled.value));
            retained.push(session);
        }
        else if (sessions.get(key) === session)
            sessions.delete(key);
    }
    if (failures.length === 0)
        return;
    for (const session of retained)
        session.supervisor.unref();
    throw new OwnedDebuggerCleanupError(failures, `One or more owned ${debuggerName} processes did not stop cleanly`, retained.flatMap(({ launched }) => launched.process.pid ?? []));
};
