import { fileStatStamp, sameFileStatStamp, } from "../filesystem/FileStatStamp.js";
import { capturedProviderOutput } from "../process/capturedProviderOutput.js";
import { HOST_PLATFORM } from "../platform/HostPlatform.js";
import { processInspectionFailure } from "./OwnedCommandCleanup.js";
import { snapshotEnvironment } from "../process/snapshotEnvironment.js";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { err, ok } from "../domain/result.js";
import { ProviderCleanupError } from "../domain/providerCleanupError.js";
import { DarwinProcessOwnershipInspectionError } from "../process/DarwinProcessRunTokenReader.js";
import { OwnedCommandFailure, runOwnedCommand, } from "../process/OwnedCommand.js";
import { utf8HeadExcerpt } from "../domain/utf8HeadExcerpt.js";
import { DEFAULT_NATIVE_COMMAND_TIMEOUT_MS } from "../domain/native/nativeDeadlines.js";
import { NATIVE_COMMAND_OUTPUT_BUDGET_BYTES } from "../domain/native/nativeCommandOutput.js";
import { selectArtifactCommandPath, } from "../process/ArtifactCommandPath.js";
import { ArtifactReaderFailure } from "../resources/index.js";
import { isAbortOf } from "../process/SignalAbort.js";
/**
 * Failure diagnostics keep only an excerpt of each stream. Successful
 * analysis needs complete output, but a failed command's error would
 * otherwise repeat up to the whole output budget to the caller.
 */
export const NATIVE_FAILURE_DIAGNOSTIC_BYTES = 64 * 1024;
/** Native command failure with retained partial output and cleanup status. */
export class NativeCommandFailure extends Error {
    tool;
    reason;
    exitCode;
    capture;
    cleanupFailure;
    cleanupResources;
    /** Caller-owned cancellation fact retained separately from the physical cause. */
    cancellation;
    cleanupOwner;
    cleanupFailures;
    cleanupMarker;
    detail;
    preparationFailure;
    constructor(tool, reason, exitCode = null, options, capture = null, cleanupFailure = null, cleanupResources = []) {
        super(`Native command ${tool} failed: ${reason}`, options);
        this.tool = tool;
        this.reason = reason;
        this.exitCode = exitCode;
        this.capture = capture;
        this.cleanupFailure = cleanupFailure;
        this.cleanupResources = cleanupResources;
        this.cancellation =
            options?.cancellation === undefined
                ? undefined
                : { reason: options.cancellation.reason };
        this.cleanupOwner = options?.cleanupOwner;
        this.cleanupFailures = options?.cleanupFailures ?? [];
        this.cleanupMarker = options?.cleanupMarker;
        this.preparationFailure =
            options?.cause instanceof NativeCommandFailure
                ? options.cause.preparationFailure
                : processInspectionFailure(options?.cause);
        this.detail = options?.detail ?? this.preparationFailure?.message ?? null;
    }
}
/** Run allowlisted Xcode tools directly without a shell. */
export class XcrunCommandRunner {
    resolveTool;
    launcher;
    environment;
    #cleanupMarkers = new Map();
    #cleanupAttempt;
    #digests = new Map();
    constructor(environment, resolveTool = (tool, signal, launcher, timeoutMs) => resolveXcrunTool(tool, this.environment, signal, launcher, timeoutMs, (path, signal) => this.#digestTool(tool, path, signal)), launcher) {
        this.resolveTool = resolveTool;
        this.launcher = launcher;
        this.environment = snapshotEnvironment(environment, HOST_PLATFORM.platform);
    }
    run(tool, arguments_, options) {
        if (!ALLOWED_TOOLS.has(tool))
            return Promise.resolve(err(new NativeCommandFailure(tool, "unavailable")));
        return this.#runAfterCleanup(tool, arguments_, options);
    }
    async #digestTool(tool, path, signal) {
        const before = await statExecutable(path);
        const cached = this.#digests.get(tool);
        if (signal?.aborted !== true &&
            before !== undefined &&
            cached?.path === path &&
            sameFileStatStamp(cached.stamp, before))
            return cached.sha256;
        this.#digests.delete(tool);
        const sha256 = await hashFile(path, signal);
        if (before !== undefined) {
            const after = await statExecutable(path);
            if (signal?.aborted !== true &&
                after !== undefined &&
                sameFileStatStamp(before, after))
                this.#digests.set(tool, { path, stamp: after, sha256 });
        }
        return sha256;
    }
    /** Retry every retained owner; a failed retry prevents another command launch. */
    retryCleanup() {
        if (this.#cleanupMarkers.size === 0)
            return Promise.resolve([]);
        if (this.#cleanupAttempt !== undefined)
            return this.#cleanupAttempt;
        this.#cleanupAttempt = this.#retryCleanup().finally(() => {
            this.#cleanupAttempt = undefined;
        });
        return this.#cleanupAttempt;
    }
    async #runAfterCleanup(tool, arguments_, options) {
        const pendingFailures = await this.retryCleanup();
        if (pendingFailures.length > 0)
            return err(commandCleanupFailure(tool, pendingFailures));
        const resolved = await this.resolveTool(tool, options.signal, this.launcher, options.timeoutMs);
        if (!resolved.ok) {
            return err(this.#retainCleanupOwner(resolved.error));
        }
        const captured = await captureProcess(resolved.value.invocationPath, arguments_, tool, options, this.environment, this.launcher);
        if (!captured.ok)
            return err(this.#retainCleanupOwner(captured.error));
        return ok({
            ...captured.value,
            tool,
            executable: resolved.value.invocationPath,
            executableSha256: resolved.value.sha256,
            toolVersion: null,
            versionReason: "Tool exposes no uniform stable version flag; executable SHA-256 is a prelaunch file sample and does not prove atomic OS image binding.",
            arguments: [...arguments_],
        });
    }
    async #retryCleanup() {
        const failures = [];
        for (const [owner, marker] of this.#cleanupMarkers) {
            let reason;
            try {
                const stopped = await owner.stop();
                if (stopped.status === "not-owned") {
                    reason = "native command ownership remains unresolved";
                }
                else if (stopped.status !== "incomplete") {
                    // The marker reads the supervisor's release of this stop.
                    this.#cleanupMarkers.delete(owner);
                    continue;
                }
                else
                    reason =
                        stopped.reason || "native command cleanup remains unverified";
            }
            catch (cause) {
                reason =
                    cause instanceof Error
                        ? cause.message || cause.name
                        : String(cause) || "native command cleanup failed unexpectedly";
            }
            failures.push({
                owner,
                reason: reason ?? "native command cleanup remains unverified",
                resources: commandProcessResources(owner),
                marker,
            });
        }
        return failures;
    }
    #retainCleanupOwner(failure) {
        const owner = failure.cleanupOwner;
        if (owner === undefined)
            return failure;
        let marker = failure.cleanupMarker ?? this.#cleanupMarkers.get(owner);
        if (marker === undefined) {
            marker = new ProviderCleanupError("native-macos", commandProcessResources(owner), {
                reason: failure.cleanupFailure ??
                    "native command cleanup remains incomplete",
            }, { operation: "native_command", cause: failure });
        }
        marker.bindCleanupReleaseClaim(owner.cleanupRelease);
        this.#cleanupMarkers.set(owner, marker);
        if (failure.cleanupMarker === marker)
            return failure;
        return new NativeCommandFailure(failure.tool, failure.reason, failure.exitCode, {
            cause: failure,
            ...(failure.cancellation === undefined
                ? {}
                : { cancellation: failure.cancellation }),
            cleanupOwner: owner,
            cleanupFailures: failure.cleanupFailures,
            cleanupMarker: marker,
            ...(failure.detail === null ? {} : { detail: failure.detail }),
        }, failure.capture, failure.cleanupFailure, failure.cleanupResources);
    }
}
const commandProcessResources = (owner) => {
    const ownership = owner.launch.ownership;
    return ownership === undefined
        ? ["native-command-process"]
        : [
            ownership.runId,
            `pid:${String(ownership.leaderPid)}`,
            `process-group:${String(ownership.processGroupId)}`,
        ];
};
const commandCleanupFailure = (tool, failures) => new NativeCommandFailure(tool, "io", null, {
    cleanupFailures: failures,
    cause: new AggregateError(failures.map(({ reason, resources }) => new Error(`${reason} (${resources.join(", ")})`)), "Previously owned native command cleanup remains incomplete"),
}, null, failures
    .map(({ reason, resources }) => `${resources.join(", ")}: ${reason}`)
    .join("; "), [...new Set(failures.flatMap(({ resources }) => resources))]);
const ALLOWED_TOOLS = new Set([
    "codesign",
    "dyld_info",
    "dwarfdump",
    "file",
    "lipo",
    "nm",
    "plutil",
    "strings",
    "swift-demangle",
    "vtool",
]);
const statExecutable = async (filePath) => {
    try {
        const info = await stat(filePath, { bigint: true });
        if (!info.isFile())
            return undefined;
        return fileStatStamp(info);
    }
    catch {
        return undefined;
    }
};
/** Locate an Xcode tool through `xcrun --find` and sample its executable digest. */
export const resolveXcrunTool = async (tool, environment, signal, launcher, timeoutMs, digest = hashFile) => {
    const found = await captureProcess("/usr/bin/xcrun", ["--find", tool], "xcrun", {
        ...(signal === undefined ? {} : { signal }),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
    }, environment, launcher);
    if (!found.ok) {
        return err(new NativeCommandFailure(tool, found.error.reason === "nonzero-exit" ||
            found.error.reason === "unavailable"
            ? "unavailable"
            : found.error.reason, found.error.exitCode, {
            cause: found.error,
            ...(found.error.cleanupOwner === undefined
                ? {}
                : { cleanupOwner: found.error.cleanupOwner }),
            ...(found.error.cleanupFailures.length === 0
                ? {}
                : { cleanupFailures: found.error.cleanupFailures }),
            ...(found.error.cleanupMarker === undefined
                ? {}
                : { cleanupMarker: found.error.cleanupMarker }),
            ...(found.error.cancellation === undefined
                ? {}
                : { cancellation: found.error.cancellation }),
            ...(found.error.detail === null
                ? {}
                : { detail: found.error.detail }),
        }, found.error.capture, found.error.cleanupFailure, found.error.cleanupResources));
    }
    if (found.value.exitCode !== 0)
        return err(new NativeCommandFailure(tool, "unavailable", found.value.exitCode, undefined, failureCapture(found.value, false)));
    const candidate = found.value.stdout.trim();
    if (!candidate.startsWith("/"))
        return err(new NativeCommandFailure(tool, "unavailable", found.value.exitCode, undefined, failureCapture(found.value, false)));
    try {
        const selected = await selectArtifactCommandPath(candidate, signal);
        return ok({
            ...selected,
            sha256: await digest(selected.resolvedPath, signal),
        });
    }
    catch (cause) {
        const capture = failureCapture(found.value, false);
        const cancellation = signal?.aborted === true ? { reason: signal.reason } : undefined;
        const observedCancellation = isAbortOf(cause, signal) ||
            (signal?.aborted === true &&
                cause instanceof ArtifactReaderFailure &&
                cause.reason === "cancelled" &&
                cause.cause === signal.reason);
        return err(new NativeCommandFailure(tool, observedCancellation ? "cancelled" : "io", capture.exitCode, {
            cause,
            ...(cancellation === undefined ? {} : { cancellation }),
        }, capture));
    }
};
/** Bound one command's output for failure diagnostics, keeping observed byte totals. */
export const failureCapture = (capture, truncated) => {
    const stdout = utf8HeadExcerpt(capture.stdout, NATIVE_FAILURE_DIAGNOSTIC_BYTES);
    const stderr = utf8HeadExcerpt(capture.stderr, NATIVE_FAILURE_DIAGNOSTIC_BYTES);
    return {
        stdout: stdout.text,
        stderr: stderr.text,
        // Byte counts stay the observed totals, not the excerpt lengths.
        stdoutBytes: capture.stdoutBytes,
        stderrBytes: capture.stderrBytes,
        exitCode: capture.exitCode,
        signal: capture.signal,
        truncated: truncated || stdout.truncated || stderr.truncated,
    };
};
const captureProcess = async (executable, arguments_, tool, options, environment, launcher) => {
    const runId = `rea-native-command-${randomUUID()}`;
    try {
        const snapshot = await runOwnedCommand({
            command: executable,
            arguments: [...arguments_],
            runId,
            env: {
                LC_ALL: "C",
                LANG: "C",
            },
            hostEnvironment: environment,
            ...(options.signal === undefined ? {} : { signal: options.signal }),
        }, {
            timeoutMs: options.timeoutMs ?? DEFAULT_NATIVE_COMMAND_TIMEOUT_MS,
            diagnosticBytes: NATIVE_COMMAND_OUTPUT_BUDGET_BYTES,
            acceptNonZeroExit: options.acceptNonZero === true,
        }, launcher === undefined ? {} : { launcher });
        return ok(processCaptureFromSnapshot(snapshot));
    }
    catch (cause) {
        if (cause instanceof OwnedCommandFailure) {
            const capture = cause.snapshot === null
                ? null
                : failureCapture(processCaptureFromSnapshot(cause.snapshot), cause.snapshot.diagnosticTruncated === true);
            return err(new NativeCommandFailure(tool, cause.reason === "process"
                ? processFailureReason(capture)
                : cause.reason, capture?.exitCode ?? null, {
                cause,
                ...(cause.cancellation === undefined
                    ? {}
                    : { cancellation: cause.cancellation }),
                ...(cause.cleanupOwner === undefined
                    ? {}
                    : { cleanupOwner: cause.cleanupOwner }),
            }, capture, cause.cleanupFailure, cause.resources));
        }
        return err(new NativeCommandFailure(tool, cause instanceof DarwinProcessOwnershipInspectionError &&
            cause.cancellation !== undefined
            ? "cancelled"
            : "io", null, { cause }));
    }
};
const processFailureReason = (capture) => capture !== null &&
    (capture.signal !== null ||
        (capture.exitCode !== null && capture.exitCode !== 0))
    ? "nonzero-exit"
    : "io";
const processCaptureFromSnapshot = (snapshot) => {
    const captured = capturedProviderOutput(snapshot);
    return {
        stdout: captured.stdout,
        stderr: captured.stderr,
        stdoutBytes: snapshot.stdout.bytes,
        stderrBytes: snapshot.stderr.bytes,
        exitCode: captured.exit_code ?? null,
        signal: captured.signal ?? null,
    };
};
const hashFile = (path, signal) => new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path, signal === undefined ? undefined : { signal });
    stream.on("data", (chunk) => hash.update(chunk));
    stream.once("error", reject);
    stream.once("end", () => resolve(hash.digest("hex")));
});
