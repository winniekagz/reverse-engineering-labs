import { capturedProviderOutput } from "./capturedProviderOutput.js";
import { AnalysisCleanupLease, AnalysisCleanupLeaseGroup, ArtifactReaderFailure, ArtifactResourceScope, readStableArtifact, streamStableArtifact, } from "../resources/index.js";
import { AnalysisError, } from "../domain/analysisErrorBase.js";
import { AnalysisArtifactChangedError, AnalysisResourceConstraintError, AnalysisOutputError, cancelledBy, carriedReason, } from "../domain/analysisErrorCore.js";
import { analysisErrorWithCleanupDependencies, providerCleanupErrorFromFailures, } from "../domain/analysisErrorCleanup.js";
import { projectAnalysisError } from "../domain/analysisErrorProjection.js";
import { ProviderCleanupError } from "../domain/providerCleanupError.js";
import { err } from "../domain/result.js";
import { readLinuxResourceLimits, } from "./LinuxResourceLimits.js";
import { OwnedCommandFailure, ownedCommandResources } from "./OwnedCommand.js";
import { deadlineParameterLimit, MAX_NODE_TIMER_DELAY_MS, } from "../domain/analysisResourceLimits.js";
/** Limitations shared by resource-limited artifact producer observations. */
export const ARTIFACT_PRODUCER_LIMITATION = "Linux prlimit enforces the reported per-process address-space, per-file and CPU limits before execution with no core dumps, preserving tighter inherited soft and hard limits. Input, command deadline and retained output budgets are reported in limits; producer_limits can change their requested defaults on the next call without restart. Output overflow fails. Parser and transport bounds remain independent. These are per-process/per-file limits, not aggregate memory or filesystem quotas; caller-supplied tools and the limiter are trusted.";
/** Own admission, artifact descriptors, producer cleanup and private workspaces together. */
export class ArtifactAnalysisResources {
    providerId;
    operation;
    readArtifact;
    readKernelLimits;
    capacity;
    classify;
    #artifacts;
    #pending = new Map();
    #tail = Promise.resolve();
    #busy = false;
    #closed = false;
    constructor(providerId, operation, readArtifact, readKernelLimits, capacity, classify) {
        this.providerId = providerId;
        this.operation = operation;
        this.readArtifact = readArtifact;
        this.readKernelLimits = readKernelLimits;
        this.capacity = capacity;
        this.classify = classify;
        this.#artifacts = { scope: new ArtifactResourceScope(), operation };
    }
    run(work, signal, operation = this.operation) {
        if (this.#closed || signal?.aborted)
            return Promise.resolve(err(cancelledBy(operation, carriedReason(signal?.aborted ? signal.reason : undefined))));
        if (this.#busy)
            return Promise.resolve(err(new AnalysisResourceConstraintError(operation, "capacity", this.capacity.message, this.capacity.details, { measuredExhaustion: true })));
        this.#busy = true;
        const running = this.#tail
            .then(() => this.#artifacts.scope.run(() => {
            // Failed descriptor cleanup still belongs to the preceding request until
            // this scope has drained it and admits acquisition for the new request.
            this.#artifacts.operation = operation;
            if (signal?.aborted)
                return Promise.resolve(err(cancelledBy(operation, signal)));
            return work();
        }))
            .catch((cause) => err(this.classify(cause, {
            kind: "resources",
            operation: this.#artifacts.operation,
        })))
            .finally(() => {
            this.#busy = false;
        });
        this.#tail = running.then(() => undefined, () => undefined);
        return running;
    }
    read(path, maximumBytes, signal) {
        return this.readArtifact(path, maximumBytes, signal, undefined, this.#artifacts.scope);
    }
    /** Stream-hash a bounded regular file without buffering its full bytes in heap. */
    async hash(path, maximumBytes, signal) {
        if (this.readArtifact === readStableArtifact) {
            const streamed = await streamStableArtifact(path, maximumBytes, {
                retainBytes: () => 0,
                onChunk: () => undefined,
                signal,
                resourceScope: this.#artifacts.scope,
            });
            return { bytes: streamed.size, sha256: streamed.sha256 };
        }
        const snapshot = await this.read(path, maximumBytes, signal);
        return { bytes: snapshot.bytes.byteLength, sha256: snapshot.sha256 };
    }
    /** Admit a selected input and classify its physical failure before later stages. */
    async readSelectedArtifact(input) {
        const operation = this.#artifacts.operation;
        try {
            return await this.read(input.path, input.budget.effective_value, input.signal);
        }
        catch (cause) {
            throw this.classify(cause, { kind: "selected-input", operation, input });
        }
    }
    /** The read budget and recovery for a selected input larger than it admits. */
    selectedFileSize(input, operation) {
        const { budget } = input;
        return (cause, details) => new AnalysisResourceConstraintError(operation, "file-size", cause.message, { input_bytes: budget.effective_value }, {
            ...details,
            cause,
            limit: cause.observedBytes === undefined ||
                cause.observedBytes > BigInt(Number.MAX_SAFE_INTEGER)
                ? budget
                : { ...budget, required_value: Number(cause.observedBytes) },
            retryable: false,
        });
    }
    readLimits(limits) {
        return this.readKernelLimits(limits, this.#artifacts.scope);
    }
    /** Finish bounded identity reads after output, independently of caller cancellation. */
    async readCommandAfterRun(command, limiter, capturedOutput, operation = this.operation) {
        const read = async (path) => {
            try {
                return await this.hash(path, 64 * 1024 * 1024);
            }
            catch (cause) {
                throw this.classify(cause, {
                    kind: "integrity",
                    operation,
                    path,
                    capturedOutput,
                });
            }
        };
        const current = await read(command);
        const currentLimiter = await read(limiter.path);
        if (currentLimiter.sha256 !== limiter.sha256)
            throw new AnalysisArtifactChangedError(operation, limiter.path, "Configured resource limiter changed during analysis.", { capturedOutput });
        return current;
    }
    /** A post-run identity read whose failure shows the file changed. */
    integrityChanged(cause, path, details, operation) {
        return ["limit", "integrity", "path"].includes(cause.reason)
            ? new AnalysisArtifactChangedError(operation, path, `Post-run identity verification failed for ${path}: ${cause.message}`, details)
            : undefined;
    }
    retain(root, owner) {
        const retained = this.#pending.get(root);
        const resources = () => this.#resourcesFor(root);
        this.#pending.set(root, {
            owner: owner ?? retained?.owner,
            operation: retained?.operation ?? this.#artifacts.operation,
            lease: retained?.lease ??
                new AnalysisCleanupLease(() => this.#releaseRoot(root), {
                    get cleanupResources() {
                        return resources();
                    },
                }),
        });
    }
    /** Keep a failed command's cleanup owner with the workspace that acquired it. */
    retainCommandCleanup(root, cause) {
        if (root !== undefined &&
            cause instanceof OwnedCommandFailure &&
            cause.cleanupOwner !== undefined)
            this.retain(root, cause.cleanupOwner);
    }
    get pendingPaths() {
        return [...this.#pending.keys()].map((root) => root.path);
    }
    #resourcesFor(root) {
        const retained = this.#pending.get(root);
        if (retained === undefined)
            return [];
        const ownership = retained.owner?.launch.ownership;
        return ownership === undefined
            ? [root.path]
            : ownedCommandResources(ownership, root.path);
    }
    async release() {
        const failures = [];
        for (const [root, retained] of this.#pending) {
            try {
                await retained.lease.release();
            }
            catch (cause) {
                const diagnostics = cause instanceof ProviderCleanupError ? cause.diagnostics : undefined;
                const failure = new ProviderCleanupError(this.providerId, this.#resourcesFor(root), {
                    ...diagnostics,
                    reason: cause instanceof ProviderCleanupError
                        ? String(diagnostics?.reason ?? cause.message)
                        : String(cause),
                }, { operation: retained.operation, cause });
                new AnalysisCleanupLeaseGroup(failure, [retained.lease]);
                failures.push(failure);
            }
        }
        if (failures.length === 0)
            return;
        if (failures.length === 1)
            throw failures[0];
        throw providerCleanupErrorFromFailures(this.providerId, failures, {
            reason: "One or more analysis runtime resources remain owned.",
            failures: failures.map((failure) => projectAnalysisError(failure)),
        }, {
            operation: failures[0]?.operation ?? this.#artifacts.operation,
            message: "Analysis runtime cleanup remains incomplete",
        });
    }
    async #releaseRoot(root) {
        const retained = this.#pending.get(root);
        if (retained === undefined)
            return;
        if (retained.owner !== undefined) {
            const stopped = await retained.owner.stop();
            if (stopped.status === "incomplete") {
                const cleanup = stopped.cleanupResult;
                throw new ProviderCleanupError(this.providerId, this.#resourcesFor(root), {
                    reason: stopped.reason,
                    ...(cleanup?.failures === undefined
                        ? {}
                        : {
                            failures: cleanup.failures.map((failure) => ({ ...failure })),
                        }),
                    ...(cleanup?.unverified === undefined
                        ? {}
                        : {
                            unverified: cleanup.unverified.map((process) => ({
                                ...process,
                            })),
                        }),
                }, { operation: retained.operation });
            }
            this.#pending.set(root, { ...retained, owner: undefined });
        }
        if (this.#artifacts.scope.hasPending)
            throw new ProviderCleanupError(this.providerId, [root.path], {
                reason: "Artifact resources remain owned; the private runtime root is retained until their cleanup succeeds.",
            }, { operation: retained.operation });
        await root.close();
        this.#pending.delete(root);
    }
    /**
     * This provider's report for a read whose own cleanup failed: its cleanup
     * error, bound to the read's descriptor leases (or to a retained unresolved
     * lease), composed with what the read reports apart from that cleanup.
     */
    readCleanupFailure(cause, primary, capturedOutput, operation = this.operation) {
        const observation = cause.cleanup;
        const failure = new ProviderCleanupError(this.providerId, observation.resources, {
            reason: observation.reason,
            ...(capturedOutput === undefined
                ? {}
                : { captured_output: { ...capturedOutput } }),
        }, { operation, cause });
        let leases = cause.cleanupLeases;
        if (leases === undefined) {
            // An unreported capability cannot be recovered by observing an empty scope.
            // Retain the unresolved source failure and refuse replacement admission.
            const unresolved = new AnalysisCleanupLease(async () => {
                throw cause;
            }, observation.resources);
            this.#artifacts.scope.retain({
                kind: "lease",
                resource: observation.resources[0] ?? "Unresolved artifact cleanup",
                lease: unresolved,
            });
            leases = [unresolved];
        }
        new AnalysisCleanupLeaseGroup(failure, leases);
        if (cause.partialObservation !== undefined)
            (primary ?? failure).retainPartialObservation(cause.partialObservation);
        return primary === undefined
            ? failure
            : analysisErrorWithCleanupDependencies(primary, failure, operation);
    }
    /** How this provider's owned producer commands report, for the shared classifiers. */
    commandContext({ selected: limits, defaults, output }, effectiveLimits, operation) {
        return {
            providerId: this.providerId,
            operation,
            capturedOutput: capturedProviderOutput,
            timeout: {
                ms: limits.command_timeout_ms,
                limit: deadlineParameterLimit("producer_limits.command_timeout_ms", limits.command_timeout_ms, defaults.command_timeout_ms),
                userMessage: `The owned producer command reached its ${String(limits.command_timeout_ms)} ms deadline. This is not a client-side timeout; extending only the MCP client's deadline does not change this budget.`,
                remediationAction: `${limits.command_timeout_ms < MAX_NODE_TIMER_DELAY_MS ? `Increase producer_limits.command_timeout_ms above ${String(limits.command_timeout_ms)} milliseconds on the next call (range 1..${String(MAX_NODE_TIMER_DELAY_MS)}); no restart is required.` : `producer_limits.command_timeout_ms is already at the runtime timer maximum ${String(MAX_NODE_TIMER_DELAY_MS)} milliseconds; no higher deadline is supported. Narrow the selected work if that preserves the required observation.`} Inspect retained observations and confirm cleanup before retrying. This does not raise CPU, memory, output, parser or external client limits.`,
            },
            outputLimit: {
                limits: { output_bytes: limits.output_bytes },
                limit: output,
                // The capture stops at the budget, so the output it needs is unmeasured.
                recovery: { retryable: false },
            },
            resourceSignal: (signal) => {
                const reported = effectiveLimits === undefined
                    ? "The effective inherited limit was not reported."
                    : `The effective inherited limits are ${String(effectiveLimits.address_space_bytes)} bytes of address space, ${String(effectiveLimits.file_bytes)} bytes per file, and ${String(effectiveLimits.cpu_seconds)} CPU seconds.`;
                // A producer can raise SIGXCPU/SIGXFSZ without exhausting the retained
                // rlimit, so an unchanged retry is not a proven failure.
                return {
                    limits: effectiveLimits === undefined ? null : { ...effectiveLimits },
                    recovery: {
                        retryable: true,
                        remediationAction: `${reported} REA retains the tighter inherited limit. Review producer_limits.${signal === "SIGXFSZ" ? "file_bytes" : "cpu_seconds"} for a new call; a higher requested policy cannot raise a tighter inherited soft or hard limit. No REA restart is needed for a per-call update. A smaller artifact may finish inside the retained limit. The signal does not prove that ceiling was exhausted, so an unchanged retry may succeed or may fail the same way.`,
                    },
                };
            },
            dialect: (_outcome, _details, unclassified) => unclassified(),
        };
    }
    close() {
        this.#closed = true;
        const work = this.#tail.then(() => this.#closeResources());
        this.#tail = work.catch(() => undefined);
        return work;
    }
    async #closeResources() {
        let descriptorFailure;
        try {
            await this.#artifacts.scope.close();
        }
        catch (cause) {
            descriptorFailure = this.classify(cause, {
                kind: "resources",
                operation: this.#artifacts.operation,
            });
        }
        try {
            await this.release();
        }
        catch (cause) {
            if (descriptorFailure !== undefined && cause instanceof AnalysisError)
                throw analysisErrorWithCleanupDependencies(descriptorFailure, cause, this.#artifacts.operation);
            throw cause;
        }
        if (descriptorFailure !== undefined)
            throw descriptorFailure;
    }
}
