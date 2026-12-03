import { OwnerCancellation } from "../domain/analysisErrorCore.js";
import { RegularFileCleanupFailure } from "../filesystem/OwnedRegularFile.js";
import { assertProcessOwnershipInspectionActive, ProcessOwnershipInspectionCancelled, ProcessOwnershipIdentityBatchFailure, } from "./ProcessInspectionCancellation.js";
import { prepareProcessOwnershipInspection, systemProcessOwnershipHost, } from "./ProcessOwnershipObservation.js";
import { DarwinProcessOwnershipInspectionError } from "./DarwinProcessRunTokenReader.js";
import { finished, Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ProviderProcessSupervisor, spawnOwnedProviderProcess, } from "./ProviderProcess.js";
import { cleanupOwnedProcessGroup, } from "./ProcessOwnership.js";
import { AbortedWait, waitForAbortable } from "./AbortablePromise.js";
import { ProviderStartupDeadline } from "./ProviderDeadline.js";
import { errorMessage } from "../kernel/errorMessage.js";
import { launcherFailureOf } from "./launchFailure.js";
/** A short-lived command failed its lifecycle or complete-output contract. */
export class OwnedCommandFailure extends Error {
    reason;
    snapshot;
    cleanupFailure;
    resources;
    cleanupOwner;
    #cancellation;
    /** Opaque caller reason observed by the owner, distinct from physical causes. */
    get cancellation() {
        return this.#cancellation;
    }
    processError;
    cleanupResult;
    collectionFailure;
    #preparationFailure;
    get preparationFailure() {
        return this.#preparationFailure;
    }
    /** Failure-time inspection facts remain available after cleanup releases their owners. */
    #inspectionCleanup;
    get inspectionCleanup() {
        return this.#inspectionCleanup;
    }
    constructor(reason, message, snapshot = null, cleanupFailure = null, options, resources = [], cleanupOwner) {
        super(message, options);
        this.reason = reason;
        this.snapshot = snapshot;
        this.cleanupFailure = cleanupFailure;
        this.resources = resources;
        this.cleanupOwner = cleanupOwner;
        this.#cancellation =
            options?.cancellation === undefined
                ? undefined
                : { reason: options.cancellation.reason };
        this.processError = options?.processError;
        this.cleanupResult = options?.cleanupResult;
        this.collectionFailure = options?.collectionFailure ?? false;
        this.#preparationFailure = options?.preparationFailure;
        this.#inspectionCleanup = options?.inspectionCleanup;
    }
}
/** Report recorded launch identities; these labels do not authorize signaling. */
export const ownedCommandResources = (ownership, directory) => [
    ownership.runId,
    ...(directory === undefined ? [] : [directory]),
    `pid:${ownership.leaderPid}`,
    `process-group:${ownership.processGroupId}`,
];
/** Keep independently bounded macOS helper compilation outside a short command deadline.
 * Other platforms still prepare inside runOwnedCommand: Linux ps has no separate deadline.
 */
export const prepareOwnedCommand = async (signal) => {
    if (systemProcessOwnershipHost.platform !== "darwin")
        return;
    try {
        assertProcessOwnershipInspectionActive(signal);
        await prepareProcessOwnershipInspection(signal);
    }
    catch (cause) {
        throwCommandPreparationFailure(cause, signal?.aborted === true ? "cancelled" : undefined);
    }
};
/** Both preparation stages preserve physical failures, opaque cancellation and exact owners. */
export function throwCommandPreparationFailure(cause, interruption) {
    // A caller's raw abort reason remains opaque even if it is a typed error.
    const cancellation = ProcessOwnershipInspectionCancelled.from(cause);
    const preparationFailure = cause instanceof DarwinProcessOwnershipInspectionError ||
        cause instanceof RegularFileCleanupFailure ||
        cause instanceof ProcessOwnershipIdentityBatchFailure
        ? cause
        : cancellation;
    // Preparation owns its physical outcome and any retained helper resources.
    if (preparationFailure instanceof RegularFileCleanupFailure ||
        (preparationFailure instanceof ProcessOwnershipIdentityBatchFailure &&
            preparationFailure.origin === "physical") ||
        (preparationFailure instanceof DarwinProcessOwnershipInspectionError &&
            preparationFailure.cancellation === undefined))
        throw preparationFailure;
    const preparationCancellation = preparationFailure instanceof DarwinProcessOwnershipInspectionError
        ? preparationFailure.cancellation
        : undefined;
    if (cancellation !== undefined || preparationCancellation !== undefined)
        throw new OwnedCommandFailure(interruption ?? "cancelled", interruption !== "timeout"
            ? "Command cancelled during ownership preparation."
            : "Command deadline elapsed during ownership preparation.", null, null, {
            cause,
            ...(interruption === "timeout"
                ? {}
                : {
                    cancellation: {
                        reason: cancellation === undefined
                            ? preparationCancellation?.reason
                            : cancellation.reason,
                    },
                }),
            ...(preparationFailure === undefined ? {} : { preparationFailure }),
        });
    throw cause;
}
/**
 * Ownership preparation could not start a process it needed, such as the
 * macOS ownership helper's compiler, because the host lacked capacity. The
 * command cannot start for the same reason, so callers report it as their own
 * host-capacity launch failure. Other preparation failures, including a
 * missing helper compiler, say nothing about the command's executable.
 */
export const preparationHostCapacityFailure = (cause) => {
    if (cause instanceof OwnedCommandFailure && cause.cancellation !== undefined)
        return undefined;
    const preparation = cause instanceof OwnedCommandFailure ? cause.preparationFailure : cause;
    if (!(preparation instanceof DarwinProcessOwnershipInspectionError) ||
        preparation.cancellation !== undefined)
        return undefined;
    const launch = launcherFailureOf(preparation.cause);
    return launch?.kind === "host-exhausted" ? launch : undefined;
};
/** Execute a single owned process with independent cleanup and bounded diagnostic retention. */
export const runOwnedCommand = async (spawn, limits, options = {}) => {
    const callerSignal = options.signal ?? spawn.signal;
    if (callerSignal?.aborted)
        throw new OwnedCommandFailure("cancelled", "Command cancelled before launch.", null, null, { cancellation: { reason: callerSignal.reason } });
    const deadline = limits.timeoutMs === null
        ? undefined
        : new ProviderStartupDeadline(limits.timeoutMs, callerSignal);
    const control = deadline ?? {
        signal: callerSignal ?? new AbortController().signal,
        get interruption() {
            return callerSignal?.aborted === true ? "cancelled" : undefined;
        },
    };
    try {
        return await collectOwnedCommand(spawn, limits, options.launcher ?? spawnOwnedProviderProcess, control, callerSignal, options.retainCleanup);
    }
    finally {
        deadline?.dispose();
    }
};
const exitFailure = {
    message: "Command failed; inspect its exit status and diagnostics.",
};
const observedProcessFailure = (failure, snapshot, collectionFailure) => new OwnedCommandFailure("process", failure.message, snapshot, null, {
    ...("cause" in failure ? { cause: failure.cause } : {}),
    processError: failure.processError,
    collectionFailure,
});
const collectOwnedCommand = async (spawn, limits, launcher, deadline, callerSignal, retainCleanup) => {
    const signal = deadline.signal;
    let launched;
    try {
        launched = await launcher({
            ...spawn,
            ...(limits.stdin === undefined ? {} : { stdin: "pipe" }),
            signal,
        });
    }
    catch (cause) {
        throwCommandPreparationFailure(cause, deadline.interruption);
    }
    let exceeded = false;
    let outputLimitObservedBeforeInterruption = false;
    let processFailure;
    let processFailureBeforeInterruption;
    const waitWake = new AbortController();
    const wakeSignal = AbortSignal.any([signal, waitWake.signal]);
    const wakeMonitor = () => {
        if (!waitWake.signal.aborted)
            waitWake.abort(OwnerCancellation.noLongerNeeded);
    };
    const recordCollectionFailure = (failure) => {
        processFailure ??= failure;
        if (deadline.interruption === undefined)
            processFailureBeforeInterruption ??= {
                ...processFailure,
                collectionFailure: true,
            };
        wakeMonitor();
    };
    const supervisor = new ProviderProcessSupervisor({
        ...launched,
        ownsProcessLifetime: true,
        cleanup: launched.cleanup ??
            (() => cleanupOwnedProcessGroup(launched.ownership)),
    }, {
        captureStdout: limits.stdout === undefined,
        maxDiagnosticBytes: limits.diagnosticBytes,
        ...(limits.runtime === undefined ? {} : { runtime: limits.runtime }),
        onDiagnostic: (event) => {
            if (event.type === "output" && event.truncated === true) {
                exceeded = true;
                if (deadline.interruption === undefined)
                    outputLimitObservedBeforeInterruption = true;
                wakeMonitor();
            }
            if (event.type === "error") {
                recordCollectionFailure({
                    message: event.message,
                    ...(event.cause === undefined
                        ? {}
                        : { cause: event.cause, processError: event.cause }),
                });
            }
            if (event.type === "exit" && deadline.interruption === undefined) {
                const acceptedNonzeroExit = limits.acceptNonZeroExit === true &&
                    event.code !== null &&
                    event.code !== 0 &&
                    event.signal === null;
                if (event.signal !== null ||
                    (event.code !== null && event.code !== 0 && !acceptedNonzeroExit))
                    processFailureBeforeInterruption ??= {
                        ...exitFailure,
                        collectionFailure: false,
                    };
            }
        },
    });
    // A command that fails or is interrupted destroys its sink with its stdout.
    const abandoned = new AbortController();
    const collectionSignal = AbortSignal.any([signal, abandoned.signal]);
    const consumed = consumeStdout(launched.process.stdout, limits.stdout, collectionSignal, limits.maxStdoutBytes === undefined
        ? undefined
        : {
            maxBytes: limits.maxStdoutBytes,
            exceeded: () => {
                exceeded = true;
                if (deadline.interruption === undefined)
                    outputLimitObservedBeforeInterruption = true;
                wakeMonitor();
            },
        });
    void consumed.then((failure) => {
        if (failure !== undefined)
            recordCollectionFailure(failure);
    });
    let inputFailure;
    const inputCompleted = limits.stdin === "closed-pipe"
        ? finishCommandInput(launched.process.stdin, (cause) => {
            inputFailure ??= {
                cause,
                message: `stdin stream failed: ${errorMessage(cause)}`,
                processError: cause instanceof Error ? cause : undefined,
            };
            recordCollectionFailure(inputFailure);
            abandoned.abort(OwnerCancellation.noLongerNeeded);
        })
        : Promise.resolve();
    let failure;
    const interruptionOrObservedFailure = (interruption, snapshot = null) => {
        if (interruption === undefined)
            return;
        if (outputLimitObservedBeforeInterruption)
            return new OwnedCommandFailure("output-limit", "Command diagnostic output exceeded its complete-output budget.", snapshot);
        if (processFailureBeforeInterruption !== undefined)
            return observedProcessFailure(processFailureBeforeInterruption, snapshot, processFailureBeforeInterruption.collectionFailure);
        return new OwnedCommandFailure(interruption, interruption === "cancelled"
            ? "Command cancelled."
            : "Command deadline elapsed.", snapshot, null, interruption === "cancelled"
            ? { cancellation: { reason: signal.reason } }
            : undefined);
    };
    try {
        while (!(await supervisor.waitForOutputClose(undefined, wakeSignal))) {
            const interrupted = interruptionOrObservedFailure(deadline.interruption);
            if (interrupted !== undefined)
                throw interrupted;
            if (exceeded)
                throw new OwnedCommandFailure("output-limit", "Command diagnostic output exceeded its complete-output budget.");
            if (processFailure !== undefined)
                throw observedProcessFailure(processFailure, null, true);
            if (waitWake.signal.aborted)
                break;
        }
        // Output has closed, but the sink may still be parsing what it buffered.
        const sinkFailure = await waitForAbortable(consumed, collectionSignal);
        if (!(sinkFailure instanceof AbortedWait))
            processFailure ??= sinkFailure;
        await waitForAbortable(inputCompleted, collectionSignal);
        const snapshot = supervisor.snapshot();
        const interrupted = interruptionOrObservedFailure(deadline.interruption, snapshot);
        if (interrupted !== undefined)
            throw interrupted;
        if (exceeded)
            throw new OwnedCommandFailure("output-limit", "Command diagnostic output exceeded its complete-output budget.", snapshot);
        const acceptedNonzeroExit = limits.acceptNonZeroExit === true &&
            snapshot.exitCode !== null &&
            snapshot.exitCode !== undefined &&
            snapshot.exitCode !== 0 &&
            snapshot.signal === null;
        if (processFailure !== undefined)
            throw observedProcessFailure(processFailure, snapshot, true);
        if ((snapshot.exitCode !== 0 || snapshot.signal !== null) &&
            !acceptedNonzeroExit)
            throw observedProcessFailure(exitFailure, snapshot, false);
        limits.observeCompleted?.(snapshot);
    }
    catch (cause) {
        failure =
            cause instanceof OwnedCommandFailure
                ? cause
                : new OwnedCommandFailure("process", "Command collection failed.", null, null, { cause });
    }
    // A finished sink ignores this; an unfinished one is destroyed.
    wakeMonitor();
    abandoned.abort(OwnerCancellation.noLongerNeeded);
    const stopped = await supervisor.stop(limits.termination === undefined ? {} : { termination: limits.termination });
    const snapshot = supervisor.snapshot();
    // An input error can arrive after finish while process cleanup is still pending.
    if (failure === undefined && inputFailure !== undefined)
        failure =
            interruptionOrObservedFailure(deadline.interruption, snapshot) ??
                observedProcessFailure(inputFailure, snapshot, true);
    const cancellation = failure?.cancellation ??
        (callerSignal?.aborted ? { reason: callerSignal.reason } : undefined);
    if (stopped.status === "incomplete" && retainCleanup !== undefined)
        retainCleanup(supervisor, stopped);
    else if (stopped.status === "incomplete") {
        // A completed run interrupted during final cleanup is reported as that
        // interruption, as when the cleanup succeeds (below); only the retry
        // owner differs.
        const interruption = failure !== undefined
            ? undefined
            : callerSignal?.aborted
                ? "cancelled"
                : deadline.interruption === "timeout"
                    ? "timeout"
                    : undefined;
        throw new OwnedCommandFailure(failure?.reason ?? interruption ?? "process", failure?.message ??
            (interruption === "cancelled"
                ? "Command cancelled during final cleanup."
                : interruption === "timeout"
                    ? "Command deadline elapsed during final cleanup."
                    : "Command cleanup failed."), snapshot, stopped.reason, {
            cancellation,
            ...(failure === undefined
                ? {}
                : { cause: failure, processError: failure.processError }),
            ...(stopped.cleanupResult === undefined
                ? {}
                : { cleanupResult: stopped.cleanupResult }),
            ...(stopped.inspectionCleanup === undefined
                ? {}
                : { inspectionCleanup: stopped.inspectionCleanup }),
            ...(failure?.collectionFailure === true
                ? { collectionFailure: true }
                : {}),
        }, ownedCommandResources(launched.ownership, spawn.cwd), supervisor);
    }
    if (failure !== undefined)
        throw new OwnedCommandFailure(failure.reason, failure.message, snapshot, failure.cleanupFailure, {
            cause: failure,
            cancellation,
            processError: failure.processError,
            ...(failure.cleanupResult === undefined
                ? {}
                : { cleanupResult: failure.cleanupResult }),
            ...(failure.inspectionCleanup === undefined
                ? {}
                : { inspectionCleanup: failure.inspectionCleanup }),
            ...(failure.collectionFailure ? { collectionFailure: true } : {}),
        }, failure.resources);
    if (callerSignal?.aborted)
        throw new OwnedCommandFailure("cancelled", "Command cancelled.", snapshot, null, {
            cancellation: { reason: callerSignal.reason },
        });
    // The absolute deadline can elapse while successful cleanup is awaited.
    if (deadline.interruption === "timeout")
        throw new OwnedCommandFailure("timeout", "Command deadline elapsed during final cleanup.", snapshot);
    return snapshot;
};
/** Observe completion before sending EOF; listeners stay with input through cleanup retries. */
const finishCommandInput = (input, failed) => {
    if (input === null || input === undefined) {
        failed(new Error("stdin stream is unavailable"));
        return Promise.resolve();
    }
    return new Promise((resolve) => {
        const failure = (cause) => {
            failed(cause);
            resolve();
        };
        input.on("error", failure);
        finished(input, { readable: false }, (cause) => {
            if (cause !== undefined && cause !== null)
                failure(cause);
            // finished() also accepts ended, empty writes when close interrupts _final.
            else if (!input.writableFinished)
                failure(new Error("closed before writable finalization completed"));
            else
                resolve();
        });
        try {
            input.end();
        }
        catch (cause) {
            failure(cause);
        }
    });
};
/** Bytes an owned command wrote to stdout, kept whole for binary protocols. */
export class OwnedCommandStdoutBytes extends Writable {
    #chunks = [];
    #length = 0;
    /** The bytes received so far. */
    get bytes() {
        return Buffer.concat(this.#chunks, this.#length);
    }
    _write(chunk, _encoding, callback) {
        this.#chunks.push(chunk);
        this.#length += chunk.byteLength;
        callback();
    }
}
/**
 * Pass at most `maxBytes` to the sink, report the first byte beyond them, and
 * keep draining so the command is stopped by its owner rather than by a full
 * pipe.
 */
const stdoutLimit = (limit) => {
    let passed = 0;
    let reported = false;
    return new Transform({
        transform(chunk, _encoding, callback) {
            const remaining = limit.maxBytes - passed;
            if (chunk.byteLength <= remaining) {
                passed += chunk.byteLength;
                callback(null, chunk);
                return;
            }
            if (remaining > 0)
                this.push(chunk.subarray(0, remaining));
            passed = limit.maxBytes;
            if (!reported) {
                reported = true;
                limit.exceeded();
            }
            callback();
        },
    });
};
/**
 * Pipe stdout into its sink until `signal` aborts, which destroys both; settles
 * with the observed failure, including the sink's cause.
 */
const consumeStdout = (stdout, sink, signal, limit) => {
    if (sink === undefined)
        return Promise.resolve(undefined);
    if (stdout === null) {
        sink.destroy();
        return Promise.resolve({ message: "stdout stream is unavailable" });
    }
    return (limit === undefined
        ? pipeline(stdout, sink, { signal })
        : pipeline(stdout, stdoutLimit(limit), sink, { signal })).then(() => undefined, (cause) => ({
        message: `stdout stream failed: ${errorMessage(cause)}`,
        cause,
    }));
};
