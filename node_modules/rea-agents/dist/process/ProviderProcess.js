import { err, ok } from "../domain/result.js";
import { AnalysisCleanupRelease } from "../domain/analysisCleanupRelease.js";
import { HOST_PLATFORM } from "../platform/HostPlatform.js";
import { DarwinProcessOwnershipInspectionError } from "./DarwinProcessRunTokenReader.js";
import { processInspectionCleanupFailures, } from "./ProcessInspectionCleanup.js";
import { assertProcessOwnershipInspectionActive } from "./ProcessInspectionCancellation.js";
import { ProcessAdmissionError } from "./ProcessAdmissionError.js";
import { nameSpawnedExecutable } from "./launchFailure.js";
import { spawn } from "node:child_process";
import { WindowsOwnedProcess } from "../windows/WindowsOwnedProcess.js";
import { materializeProcessOutputToken, ProcessOutputTokenScanner, } from "./ProcessOutputTokenScanner.js";
import { prepareProcessOwnershipInspection, systemProcessOwnershipHost, } from "./ProcessOwnershipObservation.js";
import { ProcessOwnershipEvidenceOwner } from "./ProcessOwnershipEvidence.js";
import { mergeEnvironmentOverrides } from "./snapshotEnvironment.js";
import { RUNTIME_EXHAUSTION_TOKENS, runtimeExhaustion, } from "./RuntimeExhaustion.js";
import { isStrictUtf8 } from "../domain/strictUtf8.js";
import { errorMessage } from "../kernel/errorMessage.js";
const DEFAULT_TERMINATION_GRACE_MS = 250;
const DEFAULT_KILL_GRACE_MS = 1_000;
const OUTPUT_CLOSE_GRACE_MS = 1_000;
const MAX_LATE_OUTPUT_BYTES = 64 * 1024;
const outputCheckpoints = new WeakMap();
const incompleteCleanup = (failure) => ({
    status: "incomplete",
    reason: failure.reason,
    cleanupResult: failure,
});
/**
 * Spawn a provider in an owned Windows job or dedicated POSIX process group.
 *
 * The caller remains responsible for persisting any ownership manifest and for
 * selecting provider-specific command arguments or environment values.
 */
export const spawnOwnedProviderProcess = async (options) => {
    assertProcessOwnershipInspectionActive(options.signal);
    await prepareProcessOwnershipInspection(options.signal);
    assertProcessOwnershipInspectionActive(options.signal);
    const platform = options.platform ?? HOST_PLATFORM.platform;
    const sweepTokenOwnedProcesses = options.sweepTokenOwnedProcesses === true && platform !== "win32";
    let captureBaseline;
    if (sweepTokenOwnedProcesses) {
        const capture = systemProcessOwnershipHost.captureBaseline;
        if (capture === undefined)
            throw new ProcessAdmissionError("baseline_unavailable");
        captureBaseline = await capture(options.signal);
        assertProcessOwnershipInspectionActive(options.signal);
    }
    const hostEnvironment = options.hostEnvironment ?? process.env;
    const selectedEnvironment = mergeEnvironmentOverrides(hostEnvironment, options.env ?? {}, platform);
    // Ownership is the final layer, including when a caller used another casing.
    // Resolve undefined overrides before the launchers omit unset variables.
    const environment = mergeEnvironmentOverrides(selectedEnvironment, { REA_PROCESS_RUN_ID: options.runId }, platform);
    if (platform === "win32" && HOST_PLATFORM.platform === "win32") {
        const child = new WindowsOwnedProcess(options.command, options.arguments, options.cwd, environment, options.windowsVerbatimArguments ?? false, {
            protocolStdin: options.stdin === "pipe",
            ...(options.memoryLimitBytes === undefined
                ? {}
                : { memoryLimitBytes: options.memoryLimitBytes }),
        });
        return {
            process: child,
            ownership: {
                runId: options.runId,
                leaderPid: child.pid,
                processGroupId: child.pid,
                expectedParentPid: process.pid,
            },
            cleanup: () => child.cleanup(),
        };
    }
    if (options.memoryLimitBytes !== undefined)
        throw new ProcessAdmissionError("memory_limit_unsupported");
    let child;
    try {
        child = spawn(options.command, [...options.arguments], {
            shell: false,
            windowsHide: true,
            stdio: [options.stdin ?? "ignore", "pipe", "pipe"],
            detached: platform !== "win32",
            windowsVerbatimArguments: options.windowsVerbatimArguments ?? false,
            env: environment,
            ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        });
    }
    catch (cause) {
        throw nameSpawnedExecutable(cause, options.command);
    }
    await waitForSpawn(child);
    const pid = child.pid;
    if (pid === undefined)
        throw new ProcessAdmissionError("launcher_pid_missing");
    const ownership = {
        runId: options.runId,
        leaderPid: pid,
        processGroupId: pid,
        expectedParentPid: process.pid,
        evidenceOwner: new ProcessOwnershipEvidenceOwner(),
        ...(sweepTokenOwnedProcesses
            ? {
                sweepTokenOwnedProcesses: true,
                captureBaseline: captureBaseline,
            }
            : {}),
        ...(options.expectedCommand === null
            ? {}
            : { expectedCommand: options.expectedCommand ?? options.command }),
    };
    return {
        process: child,
        ownership,
        requestStop: (signal) => signalUnreapedGroup(child, pid, signal),
    };
};
/**
 * Node sets exitCode or signalCode in the callback that reaps the leader, so
 * until then the leader's PID still names the group the launch created.
 */
const signalUnreapedGroup = (child, processGroupId, signal) => {
    if (child.exitCode !== null || child.signalCode !== null)
        return false;
    try {
        process.kill(-processGroupId, signal);
        return true;
    }
    catch {
        return false;
    }
};
/**
 * Supervises only generic process resources; wire protocol remains adapter-owned.
 *
 * Output retention is complete per stream; adapters own resource budgets. Stop
 * first honors token-verified group cleanup when supplied, otherwise it uses a
 * bounded TERM-to-KILL escalation for a directly owned child.
 */
export class ProviderProcessSupervisor {
    launch;
    #options;
    #stdout = new ProcessOutputCapture();
    #stderr = new ProcessOutputCapture();
    #exit = deferred();
    #outputClose = deferred();
    #outputClosed = false;
    #outputIncomplete = false;
    #stdoutObservedBytes = 0;
    #stderrObservedBytes = 0;
    #diagnosticTruncated = false;
    #stdoutMarker;
    #stderrMarker;
    #onStdout = (chunk) => {
        this.#capture("stdout", this.#stdout, chunk);
    };
    #onStderr = (chunk) => {
        this.#capture("stderr", this.#stderr, chunk);
    };
    #onStdoutEnd = () => {
        this.#stdoutMarker?.finish();
    };
    #onStderrEnd = () => {
        this.#stderrMarker?.finish();
    };
    #onStdoutError = (cause) => {
        this.#recordStreamError("stdout", cause);
    };
    #onStderrError = (cause) => {
        this.#recordStreamError("stderr", cause);
    };
    #onExit = (code, signal) => {
        this.#recordExit(code, signal);
    };
    #onClose = (code, signal) => {
        this.#recordExit(code, signal);
        this.#outputClosed = true;
        const onDiagnostic = this.#options.onDiagnostic;
        if (!this.#disposed && onDiagnostic !== undefined) {
            const raw = this.#captureSnapshotRaw();
            onDiagnostic(diagnosticEventWithLazySnapshot({ type: "output-close" }, raw));
        }
        this.#outputClose.resolve(undefined);
    };
    #onMemoryLimit = () => {
        this.#options.onMemoryLimit?.();
    };
    #onError = (cause) => {
        this.#options.onDiagnostic?.({
            type: "error",
            message: cause.message,
            cause,
        });
    };
    #exitObservation;
    #stopPromise;
    #stopRequested = false;
    #release = new AnalysisCleanupRelease();
    #disposed = false;
    #maxAggregateDiagnosticBytes;
    #maxStreamDiagnosticBytes;
    #outputEpoch = 0;
    #inspectionCleanup = new Map();
    constructor(launch, options = {}) {
        this.launch = launch;
        this.#options = options;
        const budget = options.maxDiagnosticBytes;
        if (typeof budget === "number")
            this.#maxAggregateDiagnosticBytes = budget;
        else if (budget !== undefined)
            this.#maxStreamDiagnosticBytes = {
                stdout: budget.stdout,
                stderr: budget.stderr,
            };
        this.#resetMarkers();
        if (options.captureStdout !== false)
            this.#attach(launch.process.stdout, "stdout");
        this.#attach(launch.process.stderr, "stderr");
        launch.process.once("exit", this.#onExit);
        launch.process.once("close", this.#onClose);
        launch.process.on("error", this.#onError);
        if (this.#options.onMemoryLimit !== undefined)
            launch.process.once("memory-limit", this.#onMemoryLimit);
        if (launch.process.exitCode !== null || launch.process.signalCode !== null)
            this.#recordExit(launch.process.exitCode, launch.process.signalCode);
    }
    /**
     * Recorded process exit without concatenating retained stream diagnostics.
     * Undefined until exit or close is observed.
     */
    observedExit() {
        const exit = this.#exitObservation;
        if (exit === undefined)
            return undefined;
        return { code: exit.code, signal: exit.signal };
    }
    /** Whether the process owner acknowledged output closure, separately from exit. */
    observedOutputClose() {
        return this.#outputClosed;
    }
    /** Latest retained output and exit observation, with explicit configured truncation. */
    snapshot() {
        const outputIncomplete = this.#outputIncomplete || this.launch.process.outputIncomplete === true;
        return {
            ...(this.#diagnosticTruncated || outputIncomplete
                ? { diagnosticTruncated: true }
                : {}),
            stdout: this.#stdout.snapshot(this.#stdoutObservedBytes),
            stderr: this.#stderr.snapshot(this.#stderrObservedBytes),
            exitCode: this.#exitObservation?.code,
            signal: this.#exitObservation?.signal,
            ...(this.launch.process.memoryLimitReached === true
                ? { memoryLimitReached: true }
                : {}),
            ...(this.#stopRequested ? { stopRequested: true } : {}),
            ...(outputIncomplete ? { outputIncomplete: true } : {}),
            ...this.#runtimeExhaustionWithin({ stdout: 0, stderr: 0 }),
        };
    }
    /** Capture event-time bytes and flags without materializing UTF-8 strings yet. */
    #captureSnapshotRaw() {
        const outputIncomplete = this.#outputIncomplete || this.launch.process.outputIncomplete === true;
        return {
            diagnosticTruncated: this.#diagnosticTruncated || outputIncomplete,
            stdout: this.#stdout.snapshotRaw(this.#stdoutObservedBytes),
            stderr: this.#stderr.snapshotRaw(this.#stderrObservedBytes),
            exitCode: this.#exitObservation?.code,
            signal: this.#exitObservation?.signal,
            memoryLimitReached: this.launch.process.memoryLimitReached === true,
            stopRequested: this.#stopRequested,
            outputIncomplete,
            runtimeExhaustion: this.#captureRuntimeExhaustionWithin({
                stdout: 0,
                stderr: 0,
            }),
        };
    }
    /** Mark the current raw-byte position without copying or retaining output. */
    checkpointOutput() {
        const checkpoint = Object.freeze({});
        outputCheckpoints.set(checkpoint, {
            owner: this,
            epoch: this.#outputEpoch,
            stdout: this.#stdoutObservedBytes,
            stderr: this.#stderrObservedBytes,
        });
        return checkpoint;
    }
    /** Snapshot only bytes produced after a valid checkpoint on this supervisor. */
    snapshotOutputSince(checkpoint) {
        const position = typeof checkpoint === "object" && checkpoint !== null
            ? outputCheckpoints.get(checkpoint)
            : undefined;
        if (position === undefined ||
            position.owner !== this ||
            position.epoch !== this.#outputEpoch)
            return {
                snapshot: {
                    stdout: { text: "", bytes: 0, observedBytes: 0 },
                    stderr: { text: "", bytes: 0, observedBytes: 0 },
                    exitCode: this.#exitObservation?.code,
                    signal: this.#exitObservation?.signal,
                    outputIncomplete: true,
                    diagnosticTruncated: true,
                },
                complete: false,
            };
        const stdout = this.#stdout.snapshotRange(position.stdout, this.#stdoutObservedBytes);
        const stderr = this.#stderr.snapshotRange(position.stderr, this.#stderrObservedBytes);
        const incomplete = stdout.complete === false ||
            stderr.complete === false ||
            this.#outputIncomplete ||
            this.launch.process.outputIncomplete === true;
        return {
            snapshot: {
                ...(incomplete ? { diagnosticTruncated: true } : {}),
                stdout: stdout.stream,
                stderr: stderr.stream,
                exitCode: this.#exitObservation?.code,
                signal: this.#exitObservation?.signal,
                ...(this.launch.process.memoryLimitReached === true
                    ? { memoryLimitReached: true }
                    : {}),
                ...(incomplete ? { outputIncomplete: true } : {}),
                ...this.#runtimeExhaustionWithin(position),
            },
            complete: !incomplete,
            ...this.#markersWithin(position),
        };
    }
    #markersWithin(position) {
        const stdout = this.#stdoutMarker?.latestWithin(position.stdout, this.#stdoutObservedBytes);
        const stderr = this.#stderrMarker?.latestWithin(position.stderr, this.#stderrObservedBytes);
        const markers = [
            ...(stdout === undefined
                ? []
                : [{ stream: "stdout", ...stdout }]),
            ...(stderr === undefined
                ? []
                : [{ stream: "stderr", ...stderr }]),
        ];
        return markers.length === 0 ? {} : { markers };
    }
    /** The runtime's exhaustion report after a position; stderr is preferred. */
    #captureRuntimeExhaustionWithin(position) {
        const runtime = this.#options.runtime;
        if (runtime === undefined)
            return undefined;
        const stderr = this.#stderrMarker?.snapshotLatestWithin(position.stderr, this.#stderrObservedBytes);
        if (stderr !== undefined)
            return { runtime, stream: "stderr", token: stderr };
        const stdout = this.#stdoutMarker?.snapshotLatestWithin(position.stdout, this.#stdoutObservedBytes);
        return stdout === undefined
            ? undefined
            : { runtime, stream: "stdout", token: stdout };
    }
    #runtimeExhaustionWithin(position) {
        const raw = this.#captureRuntimeExhaustionWithin(position);
        return raw === undefined
            ? {}
            : { runtimeExhaustion: materializeRuntimeExhaustion(raw) };
    }
    #resetMarkers() {
        const runtime = this.#options.runtime;
        const marker = runtime === undefined
            ? this.#options.outputToken
            : RUNTIME_EXHAUSTION_TOKENS[runtime];
        this.#stdoutMarker =
            marker === undefined ? undefined : new ProcessOutputTokenScanner(marker);
        this.#stderrMarker =
            marker === undefined ? undefined : new ProcessOutputTokenScanner(marker);
    }
    /** Begin a new observation on a retained process without retaining earlier output. */
    resetOutput() {
        this.#outputEpoch += 1;
        this.#stdout.reset();
        this.#stderr.reset();
        this.#stdoutObservedBytes = 0;
        this.#stderrObservedBytes = 0;
        this.#diagnosticTruncated = false;
        this.#resetMarkers();
    }
    /** Wait for process exit up to a caller-owned bounded interval. */
    async waitForExit(timeoutMs) {
        return waitForProcessEvent(this.#exitObservation !== undefined, this.#exit.promise, timeoutMs);
    }
    /** Wait until output streams close; omit the timeout to await physical completion.
     * WindowsOwnedProcess closes only after its whole Job Object settles.
     */
    async waitForOutputClose(timeoutMs, signal) {
        return waitForProcessEvent(this.#outputClosed, this.#outputClose.promise, timeoutMs, signal);
    }
    /** Bound additional retained bytes while still draining all later output. */
    limitAdditionalOutputBytes(maxBytes) {
        if (!Number.isSafeInteger(maxBytes) || maxBytes < 0)
            throw new RangeError("Additional output limit must be a non-negative safe integer.");
        const retained = this.#stdout.bytes + this.#stderr.bytes;
        const requestedLimit = Math.min(Number.MAX_SAFE_INTEGER, retained + maxBytes);
        this.#maxAggregateDiagnosticBytes =
            this.#maxAggregateDiagnosticBytes === undefined
                ? requestedLimit
                : Math.min(this.#maxAggregateDiagnosticBytes, requestedLimit);
    }
    /** Unreference inherited output pipes without closing streams shared with descendants. */
    unrefOutputStreams() {
        for (const stream of [
            this.launch.process.stdout,
            this.launch.process.stderr,
        ]) {
            const unref = stream
                ?.unref;
            unref?.call(stream);
        }
    }
    /** Adopt only explicit inspection capabilities into this process owner's existing lifetime. */
    retainInspectionFailure(cause) {
        for (const failure of processInspectionCleanupFailures(cause)) {
            const owner = failure instanceof DarwinProcessOwnershipInspectionError
                ? failure.cleanupOwner
                : failure.owner;
            const key = owner ?? failure;
            if (this.#inspectionCleanup.has(key))
                continue;
            this.#inspectionCleanup.set(key, {
                failure,
                origin: cause,
                cause: failure instanceof DarwinProcessOwnershipInspectionError
                    ? (failure.cleanupFailure ?? failure)
                    : failure.cleanupCause,
            });
        }
    }
    async #retryInspectionCleanup() {
        for (const [key, retained] of this.#inspectionCleanup) {
            const owner = retained.failure instanceof DarwinProcessOwnershipInspectionError
                ? retained.failure.cleanupOwner
                : retained.failure.owner;
            if (owner === undefined)
                continue;
            try {
                await owner.close();
                this.#inspectionCleanup.delete(key);
            }
            catch (cause) {
                retained.cause = cause;
            }
        }
    }
    #inspectionCleanupSnapshot() {
        const retained = [...this.#inspectionCleanup.values()];
        return {
            causes: [...new Set(retained.map(({ origin }) => origin))],
            failures: retained.map(({ failure, cause }) => ({ failure, cause })),
        };
    }
    /** Retry only held inspection resources; success makes no process-cleanup claim. */
    async retryInspectionCleanup() {
        await this.#retryInspectionCleanup();
        return this.#inspectionCleanup.size === 0
            ? ok(undefined)
            : err(this.#inspectionCleanupSnapshot());
    }
    #inspectionStopFailure(reason) {
        return {
            status: "incomplete",
            reason,
            ...(this.#inspectionCleanup.size === 0
                ? {}
                : { inspectionCleanup: this.#inspectionCleanupSnapshot() }),
        };
    }
    /**
     * Confirmed once a stop proves this process ended; errors reporting the
     * process read it instead of being told.
     */
    get cleanupRelease() {
        return this.#release;
    }
    /** Share each stop attempt; incomplete cleanup retains ownership and permits retry. */
    stop(options = {}) {
        if (this.launch.ownsProcessLifetime && this.#exitObservation === undefined)
            this.#stopRequested = true;
        this.#stopPromise ??= this.#stop(options).then((result) => {
            if (result.status === "incomplete")
                this.#stopPromise = undefined;
            else if (result.status !== "not-owned")
                this.#release.confirm();
            return result;
        });
        return this.#stopPromise;
    }
    /** Detach capture and process listeners after an adapter releases ownership. */
    dispose() {
        if (this.#disposed)
            return;
        // Releasing capture before close cannot establish a complete output history.
        if (!this.#outputClosed)
            this.#outputIncomplete = true;
        this.#disposed = true;
        this.launch.process.stdout?.off("data", this.#onStdout);
        this.launch.process.stdout?.off("error", this.#onStdoutError);
        this.launch.process.stdout?.off("end", this.#onStdoutEnd);
        this.launch.process.stderr?.off("data", this.#onStderr);
        this.launch.process.stderr?.off("error", this.#onStderrError);
        this.launch.process.stderr?.off("end", this.#onStderrEnd);
        this.launch.process.off("exit", this.#onExit);
        this.launch.process.off("close", this.#onClose);
        this.launch.process.off("error", this.#onError);
        this.launch.process.off("memory-limit", this.#onMemoryLimit);
    }
    /** Release event-loop references so incomplete cleanup does not prevent host exit. */
    unref() {
        const process = this.launch.process;
        process.unref?.();
        process.stdin?.unref?.();
        process.stdout?.unref?.();
        process.stderr?.unref?.();
    }
    /** Restore event-loop references when retrying supervised process cleanup. */
    ref() {
        const process = this.launch.process;
        process.ref?.();
        process.stdin?.ref?.();
        process.stdout?.ref?.();
        process.stderr?.ref?.();
    }
    async #stop(options) {
        if (this.launch.ownsProcessLifetime) {
            this.ref();
            // Bound retention throughout termination and failed cleanup, including retries.
            this.limitAdditionalOutputBytes(MAX_LATE_OUTPUT_BYTES);
        }
        let completed = false;
        try {
            const result = await this.#stopWithin(options);
            completed = result.status !== "incomplete";
            if (completed && result.status !== "not-owned" && !this.#outputClosed) {
                // Exit proves process lifetime only. Bound final retention while draining
                // inherited pipes; a lost output tail does not revoke verified cleanup.
                if (!(await this.waitForOutputClose(OUTPUT_CLOSE_GRACE_MS))) {
                    this.#outputIncomplete = true;
                    this.unref();
                }
            }
            if (!completed)
                this.unref();
            return result;
        }
        finally {
            if (completed)
                this.dispose();
        }
    }
    async #stopWithin(options) {
        try {
            if (!this.launch.ownsProcessLifetime)
                return { status: "not-owned" };
            await this.#retryInspectionCleanup();
            if (this.#inspectionCleanup.size > 0)
                return this.#inspectionStopFailure([...this.#inspectionCleanup.values()]
                    .map(({ cause }) => errorMessage(cause))
                    .join("; "));
            if (this.launch.cleanup !== undefined) {
                // The command's own stop request comes first; owned cleanup then
                // kills whatever remains, so the grace period only delays it.
                if (options.termination !== undefined &&
                    options.cleanupResult === undefined &&
                    this.#exitObservation === undefined &&
                    this.launch.requestStop?.(options.termination.signal) === true)
                    await this.waitForExit(options.termination.graceMs);
                const graceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
                const exitObservedBeforeCleanup = this.#exitObservation !== undefined;
                const cleanup = await this.#ownedCleanup(options.cleanupResult);
                if (!cleanup.cleaned) {
                    // Process tables can show the launcher mid-exit until verification
                    // gives up. The supervisor's own exit observation is positive proof
                    // that verification lacked, so verify again only after it arrives.
                    if (exitObservedBeforeCleanup || !(await this.waitForExit(graceMs)))
                        return incompleteCleanup(cleanup);
                    const settled = await this.launch.cleanup();
                    return settled.cleaned
                        ? { status: "verified-cleanup" }
                        : incompleteCleanup(settled);
                }
                if (await this.waitForExit(graceMs))
                    return { status: "verified-cleanup" };
                const retried = await this.launch.cleanup();
                if (!retried.cleaned)
                    return incompleteCleanup(retried);
                if (await this.waitForExit(graceMs))
                    return { status: "verified-cleanup" };
                return {
                    status: "incomplete",
                    reason: "verified process-group cleanup did not stop the launcher",
                };
            }
            if (this.#exitObservation !== undefined)
                return { status: "already-exited" };
            this.#signal("SIGTERM");
            if (await this.waitForExit(options.terminationGraceMs ?? DEFAULT_TERMINATION_GRACE_MS))
                return { status: "terminated" };
            this.#signal("SIGKILL");
            if (await this.waitForExit(options.killGraceMs ?? DEFAULT_KILL_GRACE_MS))
                return { status: "killed" };
            return {
                status: "incomplete",
                reason: "owned provider process did not exit after SIGKILL",
            };
        }
        catch (cause) {
            this.retainInspectionFailure(cause);
            return this.#inspectionStopFailure(cause instanceof Error
                ? cause.message
                : "owned provider process cleanup failed");
        }
    }
    #ownedCleanup(supplied) {
        if (supplied !== undefined)
            return Promise.resolve(supplied);
        const cleanup = this.launch.cleanup;
        return cleanup === undefined
            ? Promise.resolve({
                cleaned: false,
                reason: "owned provider process has no cleanup capability",
            })
            : cleanup();
    }
    #signal(signal) {
        if (this.#exitObservation !== undefined)
            return;
        this.launch.process.kill(signal);
    }
    #attach(stream, name) {
        if (name === "stdout") {
            stream?.on("data", this.#onStdout);
            stream?.on("error", this.#onStdoutError);
            stream?.on("end", this.#onStdoutEnd);
        }
        else {
            stream?.on("data", this.#onStderr);
            stream?.on("error", this.#onStderrError);
            stream?.on("end", this.#onStderrEnd);
        }
    }
    #recordStreamError(stream, cause) {
        this.#outputIncomplete = true;
        this.#options.onDiagnostic?.({
            type: "error",
            message: `${stream} stream failed: ${cause.message}`,
            cause,
        });
    }
    #capture(stream, capture, chunk) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (stream === "stdout") {
            this.#stdoutMarker?.scan(bytes, this.#stdoutObservedBytes);
            this.#stdoutObservedBytes += bytes.byteLength;
        }
        else {
            this.#stderrMarker?.scan(bytes, this.#stderrObservedBytes);
            this.#stderrObservedBytes += bytes.byteLength;
        }
        const aggregateRemaining = this.#maxAggregateDiagnosticBytes === undefined
            ? bytes.byteLength
            : Math.max(0, this.#maxAggregateDiagnosticBytes -
                this.#stdout.bytes -
                this.#stderr.bytes);
        const streamLimit = this.#maxStreamDiagnosticBytes?.[stream];
        const streamRemaining = streamLimit === undefined
            ? bytes.byteLength
            : Math.max(0, streamLimit - capture.bytes);
        let truncated;
        if (this.#options.diagnosticRetention === "tail") {
            // The stream may give up its own earlier bytes to keep these.
            const limit = Math.min(capture.bytes + aggregateRemaining, streamLimit ?? Number.MAX_SAFE_INTEGER);
            truncated = capture.appendTail(bytes, limit) > 0;
        }
        else {
            const retained = Math.min(bytes.byteLength, aggregateRemaining, streamRemaining);
            if (retained > 0)
                capture.append(bytes.subarray(0, retained));
            truncated = retained < bytes.byteLength;
        }
        if (truncated)
            this.#diagnosticTruncated = true;
        this.#options.onDiagnostic?.({
            type: "output",
            stream,
            bytes: bytes.byteLength,
            totalBytes: stream === "stdout"
                ? this.#stdoutObservedBytes
                : this.#stderrObservedBytes,
            ...(truncated ? { truncated: true } : {}),
        });
    }
    #recordExit(code, signal) {
        if (this.#exitObservation !== undefined)
            return;
        this.#exitObservation = { code, signal };
        this.#exit.resolve(this.#exitObservation);
        const onDiagnostic = this.#options.onDiagnostic;
        if (onDiagnostic === undefined)
            return;
        const raw = this.#captureSnapshotRaw();
        onDiagnostic(diagnosticEventWithLazySnapshot({ type: "exit", code, signal }, raw));
    }
}
const materializeRuntimeExhaustion = (raw) => runtimeExhaustion(raw.runtime, raw.stream, materializeProcessOutputToken(raw.token));
const materializeProviderProcessSnapshot = (raw) => ({
    ...(raw.diagnosticTruncated ? { diagnosticTruncated: true } : {}),
    stdout: materializeCapturedOutput(raw.stdout.chunks, raw.stdout.bytes, raw.stdout.observedBytes),
    stderr: materializeCapturedOutput(raw.stderr.chunks, raw.stderr.bytes, raw.stderr.observedBytes),
    exitCode: raw.exitCode,
    signal: raw.signal,
    ...(raw.memoryLimitReached ? { memoryLimitReached: true } : {}),
    ...(raw.stopRequested ? { stopRequested: true } : {}),
    ...(raw.outputIncomplete ? { outputIncomplete: true } : {}),
    ...(raw.runtimeExhaustion === undefined
        ? {}
        : {
            runtimeExhaustion: materializeRuntimeExhaustion(raw.runtimeExhaustion),
        }),
});
const diagnosticEventWithLazySnapshot = (fields, raw) => {
    let pending = raw;
    let snapshot;
    return Object.defineProperty({ ...fields }, "snapshot", {
        enumerable: true,
        get() {
            if (snapshot === undefined) {
                snapshot = materializeProviderProcessSnapshot(pending);
                pending = undefined;
            }
            return snapshot;
        },
    });
};
const EMPTY_CHUNKS = [];
const DISCARDED_CHUNK = Buffer.alloc(0);
const EMPTY_OUTPUT_BUFFER = Buffer.alloc(0);
const materializeCapturedOutput = (chunks, bytes, observedBytes) => {
    const buffer = chunks.length === 0
        ? EMPTY_OUTPUT_BUFFER
        : chunks.length === 1
            ? chunks[0]
            : Buffer.concat(chunks, bytes);
    return snapshotOutputBuffer(buffer, observedBytes);
};
const snapshotOutputBuffer = (buffer, observedBytes) => {
    if (buffer.byteLength === 0)
        return { text: "", bytes: 0, observedBytes };
    const text = buffer.toString("utf8");
    const invalidUtf8 = !isStrictUtf8(buffer);
    return {
        text,
        bytes: buffer.byteLength,
        observedBytes,
        ...(invalidUtf8 ? { invalidUtf8: true } : {}),
    };
};
class ProcessOutputCapture {
    #chunks = [];
    #head = 0;
    #headOffset = 0;
    // Copy-on-write: shared with pending lazy snapshots until the next mutation or reset.
    #sharedChunks = false;
    // not-an-allowance: retained length of a tail buffer that drops its front past the limit instead of refusing input.
    #bytes = 0;
    /** Observed bytes before the first retained one, which tail retention dropped. */
    #start = 0;
    get bytes() {
        return this.#bytes;
    }
    #activeChunks() {
        if (this.#head === 0 && this.#headOffset === 0)
            return this.#chunks;
        const active = this.#chunks.slice(this.#head);
        if (active.length > 0 && this.#headOffset > 0)
            active[0] = active[0].subarray(this.#headOffset);
        return active;
    }
    #mutableChunks() {
        if (this.#sharedChunks) {
            this.#chunks = this.#chunks.slice();
            this.#sharedChunks = false;
        }
        return this.#chunks;
    }
    reset() {
        if (this.#sharedChunks) {
            this.#chunks = [];
            this.#sharedChunks = false;
        }
        else {
            this.#chunks.length = 0;
        }
        this.#head = 0;
        this.#headOffset = 0;
        this.#bytes = 0;
        this.#start = 0;
    }
    append(chunk) {
        this.#bytes += chunk.byteLength;
        this.#mutableChunks().push(Buffer.from(chunk));
    }
    /**
     * Keep the latest `limit` bytes; returns how many observed bytes this
     * dropped. A UTF-8 character the cut splits is dropped whole.
     */
    appendTail(chunk, limit) {
        const before = this.#start;
        const kept = chunk.subarray(Math.max(0, chunk.byteLength - limit));
        this.append(kept);
        this.#start += chunk.byteLength - kept.byteLength;
        const cut = kept.byteLength < chunk.byteLength || this.#bytes > limit;
        this.#dropFront(this.#bytes - limit, cut);
        return this.#start - before;
    }
    /** Drop the first `count` retained bytes and, after a cut, the rest of a character it split. */
    #dropFront(count, cut) {
        let remaining = Math.max(0, count);
        while (this.#head < this.#chunks.length) {
            const first = this.#chunks[this.#head];
            const available = first.byteLength - this.#headOffset;
            let drop = Math.min(remaining, available);
            // UTF-8 continuation bytes are 0b10xxxxxx.
            while (cut &&
                drop < available &&
                ((first[this.#headOffset + drop] ?? 0) & 0xc0) === 0x80)
                drop += 1;
            this.#bytes -= drop;
            this.#start += drop;
            remaining -= Math.min(remaining, drop);
            if (drop === available) {
                this.#chunks[this.#head] = DISCARDED_CHUNK;
                this.#head += 1;
                this.#headOffset = 0;
            }
            else {
                if (drop > 0)
                    this.#headOffset += drop;
                break;
            }
        }
        if (this.#head === this.#chunks.length) {
            if (this.#sharedChunks) {
                this.#chunks = [];
                this.#sharedChunks = false;
            }
            else {
                this.#chunks.length = 0;
            }
            this.#head = 0;
            this.#headOffset = 0;
        }
        else if (this.#head >= 64 && this.#head * 2 >= this.#chunks.length) {
            this.#chunks = this.#chunks.slice(this.#head);
            this.#head = 0;
            this.#sharedChunks = false;
        }
    }
    snapshotRaw(observedBytes) {
        if (this.#head >= this.#chunks.length)
            return { chunks: EMPTY_CHUNKS, bytes: 0, observedBytes };
        if (this.#head > 0 || this.#headOffset > 0) {
            this.#chunks = this.#activeChunks();
            this.#head = 0;
            this.#headOffset = 0;
        }
        this.#sharedChunks = true;
        return {
            chunks: this.#chunks,
            bytes: this.#bytes,
            observedBytes,
        };
    }
    snapshot(observedBytes) {
        return materializeCapturedOutput(this.#activeChunks(), this.#bytes, observedBytes);
    }
    snapshotRange(start, end) {
        // Positions are observed bytes; the retained ones start at #start.
        const retainedEnd = this.#start + this.#bytes;
        const availableEnd = Math.max(this.#start, Math.min(end, retainedEnd));
        const availableStart = Math.min(Math.max(start, this.#start), availableEnd);
        const chunks = [];
        let offset = this.#start;
        for (let index = this.#head; index < this.#chunks.length; index += 1) {
            const raw = this.#chunks[index];
            const chunk = index === this.#head && this.#headOffset > 0
                ? raw.subarray(this.#headOffset)
                : raw;
            const chunkEnd = offset + chunk.byteLength;
            const from = Math.max(availableStart, offset);
            const to = Math.min(availableEnd, chunkEnd);
            if (to > from)
                chunks.push(chunk.subarray(from - offset, to - offset));
            offset = chunkEnd;
            if (offset >= availableEnd)
                break;
        }
        const buffer = Buffer.concat(chunks, availableEnd - availableStart);
        return {
            stream: snapshotOutputBuffer(buffer, Math.max(0, end - start)),
            complete: start === end ||
                (start >= this.#start && start <= retainedEnd && end <= retainedEnd),
        };
    }
}
const deferred = () => {
    let resolver;
    const promise = new Promise((resolve) => {
        resolver = resolve;
    });
    return {
        promise,
        resolve: (value) => {
            resolver?.(value);
        },
    };
};
const waitForSpawn = (child) => new Promise((resolve, reject) => {
    const onSpawn = () => {
        child.off("error", onError);
        resolve();
    };
    const onError = (cause) => {
        child.off("spawn", onSpawn);
        reject(cause);
    };
    child.once("spawn", onSpawn);
    child.once("error", onError);
});
const waitForProcessEvent = async (observed, event, timeoutMs, signal) => {
    if (observed)
        return true;
    if (signal?.aborted === true)
        return false;
    let timer;
    let onAbort;
    try {
        return await Promise.race([
            event.then(() => true),
            new Promise((resolve) => {
                if (timeoutMs !== undefined)
                    timer = setTimeout(() => resolve(false), Math.max(0, timeoutMs));
                if (signal !== undefined) {
                    onAbort = () => resolve(false);
                    signal.addEventListener("abort", onAbort, { once: true });
                }
            }),
        ]);
    }
    finally {
        if (timer !== undefined)
            clearTimeout(timer);
        if (onAbort !== undefined)
            signal?.removeEventListener("abort", onAbort);
    }
};
