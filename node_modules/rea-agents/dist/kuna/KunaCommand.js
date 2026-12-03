import { createHash, randomUUID } from "node:crypto";
import { open, stat } from "node:fs/promises";
import { AnalysisError, } from "../domain/analysisErrorBase.js";
import { Deadline } from "../domain/deadline.js";
import { analysisErrorWithCleanupFailure } from "../domain/analysisErrorCleanup.js";
import { AnalysisOutputError, AnalysisResourceConstraintError, AnalysisTimeoutError, cancelledBy, carriedReason, } from "../domain/analysisErrorCore.js";
import { ProviderAdapterError } from "../domain/providerAdapterError.js";
import { ProviderCleanupError } from "../domain/providerCleanupError.js";
import { AnalysisCleanupLease, AnalysisCleanupLeaseGroup, assertArtifactReadActive, artifactFileCompletion, artifactFilePrimaryFacts, bindArtifactFileCleanup, withArtifactFileHandle, ArtifactReaderFailure, } from "../resources/index.js";
import { OwnedCommandFailure, runOwnedCommand, } from "../process/OwnedCommand.js";
import { hashStableFile } from "../filesystem/StableFileHash.js";
import { assertArtifactCommandPath } from "../process/ArtifactCommandPath.js";
import { RegularFileCleanupFailure, regularFileCancellation, } from "../filesystem/OwnedRegularFile.js";
import { kunaChildEnvironment, kunaInstallationFailureDiagnostics, } from "./KunaInstallation.js";
import { kunaDeadlineTimeout } from "./KunaConfiguration.js";
import { KUNA_PROVIDER_ID } from "./KunaRelease.js";
import { comparableKunaExternalSpecs, identifyKunaExternalSpecs, kunaExternalSpecParameter, sameKunaExternalSpecs, } from "./KunaSpecIdentity.js";
import { errorMessage } from "../kernel/errorMessage.js";
/**
 * `kuna functions --json` costs ~210 bytes per function; this admits about
 * 600,000 functions, above the 392,814 of the largest image Kuna documents.
 */
export const KUNA_INVENTORY_OUTPUT_BYTES = 128 * 1024 * 1024;
const bindRetainedFileClose = (failure, error) => {
    if (failure.retainedClose instanceof AnalysisCleanupLease)
        new AnalysisCleanupLeaseGroup(error, [failure.retainedClose]);
};
/** Preserve the operation's typed failure while attaching descriptor cleanup. */
export const kunaFileCleanupError = (failure, operation) => {
    const diagnostics = kunaInstallationFailureDiagnostics(failure);
    const cancellation = regularFileCancellation(failure);
    if (cancellation !== undefined) {
        const error = cancelledBy(operation, carriedReason(cancellation.reason), {
            diagnostics,
            cleanup: {
                reason: errorMessage(failure.cleanupCause),
                resources: [failure.path],
            },
        });
        bindRetainedFileClose(failure, error);
        return error;
    }
    const cleanup = new ProviderCleanupError(KUNA_PROVIDER_ID, [failure.path], { reason: errorMessage(failure.cleanupCause), ...diagnostics }, { cause: failure, operation });
    if (failure.outcome.kind === "completed") {
        bindRetainedFileClose(failure, cleanup);
        return cleanup;
    }
    const primaryCause = failure.outcome.cause;
    const primary = primaryCause instanceof AnalysisError
        ? primaryCause
        : new ProviderAdapterError(KUNA_PROVIDER_ID, operation, {
            cause: primaryCause,
            diagnostics,
            userMessage: `Kuna ${operation} failed: ${errorMessage(primaryCause)}`,
        });
    const composed = analysisErrorWithCleanupFailure(primary, cleanup, operation);
    // The installation facts stay where every other outcome reports them, not
    // only inside the composed primary and cleanup reports.
    const reported = diagnostics === undefined
        ? composed
        : composed.retainDiagnostics(diagnostics);
    bindRetainedFileClose(failure, reported);
    return reported;
};
/** Preserve the exact retryable resources when an inspection admission retries them. */
const kunaRetainedResourceCleanupError = (cause, operation) => {
    if (cause.cleanupLeases === undefined || cause.cleanupLeases.length === 0)
        return undefined;
    const cleanup = new ProviderCleanupError(KUNA_PROVIDER_ID, cause.cleanup?.resources ?? [], { reason: errorMessage(cause) }, { cause, operation });
    bindArtifactFileCleanup(cause, cleanup);
    return cleanup;
};
/**
 * The Kuna installation inspection's failures, read in one order: an
 * admission's retained cleanup, the inspection's cancellation, then a file
 * whose descriptor cleanup failed. What else a cause means belongs to the
 * caller's `unclassified`.
 */
export const kunaInstallationDialect = (operation, resources, unclassified) => ({
    providerId: KUNA_PROVIDER_ID,
    operation,
    recognise: (cause) => {
        if (cause instanceof ArtifactReaderFailure) {
            const retained = kunaRetainedResourceCleanupError(cause, operation);
            if (retained !== undefined)
                return retained;
        }
        if (!(cause instanceof RegularFileCleanupFailure))
            return resources.installationCancellationError(cause, operation);
        const error = kunaFileCleanupError(cause, operation);
        resources.bindFailure(cause, error);
        return error;
    },
    unclassified,
});
/** File metadata that, unchanged, lets a verified digest stand without re-hashing. */
const verifiedExecutables = new Map();
/**
 * Confirm the executable still has the digest its analysis profile committed,
 * so no answer names one Kuna build while another produced it.
 */
export const verifyKunaExecutableDigest = async (installation, signal, operation, retainFailedFileClose) => {
    const invocationPath = installation.configuration.command;
    await assertArtifactCommandPath({ invocationPath, resolvedPath: installation.executable }, operation);
    const status = await stat(invocationPath, { bigint: true });
    const identity = [
        status.dev,
        status.ino,
        status.size,
        status.mtimeNs,
        status.ctimeNs,
    ].join(":");
    const known = verifiedExecutables.get(invocationPath);
    let sha256 = known?.identity === identity ? known.sha256 : undefined;
    if (sha256 === undefined) {
        sha256 = (await hashStableFile(invocationPath, {
            signal,
            retainFailedClose: (owner) => retainFailedFileClose(owner, invocationPath),
        })).sha256;
        verifiedExecutables.set(invocationPath, { identity, sha256 });
    }
    return sha256 === installation.sha256 ? undefined : sha256;
};
/** The configured deadline, named for the setting that owns this run. */
const kunaOperationTimeout = (request, details) => kunaDeadlineTimeout(request.operation, request.deadline, ["kuna", ...request.arguments.slice(0, 1)].join(" "), details);
/** A pre-spawn file check failed: keep its cleanup owner and typed cause. */
const preSpawnCheckFailure = (cause, request, userMessage) => {
    if (cause instanceof RegularFileCleanupFailure)
        return {
            kind: "failed",
            error: kunaFileCleanupError(cause, request.operation),
            fileCleanupFailure: cause,
        };
    // A directory whose close failed carries its retained lease; keep it.
    if (cause instanceof ArtifactReaderFailure) {
        const retained = kunaRetainedResourceCleanupError(cause, request.operation);
        if (retained !== undefined)
            return { kind: "failed", error: retained };
    }
    const cancellation = regularFileCancellation(cause);
    return {
        kind: "failed",
        error: cause instanceof AnalysisError
            ? cause
            : cancellation !== undefined
                ? cancelledBy(request.operation, carriedReason(cancellation.reason))
                : new ProviderAdapterError(KUNA_PROVIDER_ID, request.operation, {
                    cause,
                    userMessage: `${userMessage}: ${errorMessage(cause)}`,
                }),
    };
};
/**
 * Re-read each selected specification tree under this spawn's own signal,
 * clock and cleanup owner, and refuse the spawn when it no longer matches the
 * identity the installation committed. A request that spawns nothing never
 * reads the tree.
 */
const verifyKunaSpecTrees = async (request, budget) => {
    const { installation } = request;
    const selected = installation.configuration.externalSpecs;
    if (selected.length === 0)
        return undefined;
    const committed = installation.externalSpecIdentities;
    const scan = () => identifyKunaExternalSpecs(selected, {
        operation: request.operation,
        deadline: request.deadline,
        budget,
        platform: installation.configuration.platform,
        signal: request.signal,
        committed,
        retainFailedClose: request.retainFailedFileClose,
    });
    let observed;
    try {
        observed = await (request.trackSpecScan?.(scan) ?? scan());
    }
    catch (cause) {
        return preSpawnCheckFailure(cause, request, "Cannot read the Kuna specification tree");
    }
    if (sameKunaExternalSpecs(kunaExternalSpecParameter(committed), observed))
        return undefined;
    return {
        kind: "failed",
        error: new ProviderAdapterError(KUNA_PROVIDER_ID, request.operation, {
            userMessage: "The Kuna specification tree no longer matches the analysis profile committed for this session; reopen the target to analyze it with the current specifications.",
            diagnostics: {
                reason: "spec_identity_diverged",
                committed_external_specs: comparableKunaExternalSpecs(committed),
                observed_external_specs: comparableKunaExternalSpecs(observed),
            },
        }),
    };
};
/** Run Kuna under an owned process group with REA's environment and limits. */
export const runKunaCommand = async (request) => {
    const { installation } = request;
    try {
        const changed = await verifyKunaExecutableDigest(installation, request.signal, request.operation, request.retainFailedFileClose);
        if (changed !== undefined)
            return {
                kind: "failed",
                error: new ProviderAdapterError(KUNA_PROVIDER_ID, request.operation, {
                    userMessage: `${installation.executable} changed after this target was opened; reopen the target so REA probes the current Kuna executable.`,
                    diagnostics: {
                        expected_sha256: installation.sha256,
                        observed_sha256: changed,
                    },
                }),
            };
    }
    catch (cause) {
        return preSpawnCheckFailure(cause, request, `Cannot verify ${installation.executable}`);
    }
    // The specification read and the child share one clock.
    const budget = Deadline.after(request.timeoutMs);
    if (budget.remainingMs() === 0)
        return { kind: "failed", error: kunaOperationTimeout(request) };
    const specs = await verifyKunaSpecTrees(request, budget);
    if (specs !== undefined)
        return specs;
    if (budget.remainingMs() === 0)
        return { kind: "failed", error: kunaOperationTimeout(request) };
    try {
        const snapshot = await runOwnedCommand({
            command: installation.configuration.command,
            arguments: request.arguments,
            runId: `rea-kuna-${randomUUID()}`,
            // A script's process reports its interpreter, not the configured path.
            ...(installation.script ? { expectedCommand: null } : {}),
            cwd: request.workspace,
            hostEnvironment: kunaChildEnvironment(installation.configuration),
            env: { TMPDIR: request.workspace },
        }, {
            timeoutMs: Math.max(1, budget.remainingMs()),
            diagnosticBytes: request.outputBytes,
            ...(request.stdout === undefined ? {} : { stdout: request.stdout }),
        }, {
            signal: request.signal,
            ...(request.launcher === undefined
                ? {}
                : { launcher: request.launcher }),
        });
        // Buffered text is the source for inventories, xrefs and pseudocode.
        // Replacement decoding cannot establish the provider's original text.
        if (request.stdout === undefined && snapshot.stdout.invalidUtf8 === true)
            return {
                kind: "failed",
                error: new AnalysisOutputError(request.operation, "Kuna stdout is not valid UTF-8", {
                    diagnostics: { stdout_invalid_utf8: true },
                    capturedOutput: capturedKunaOutput(snapshot),
                }),
            };
        return { kind: "ok", snapshot };
    }
    catch (cause) {
        return commandFailure(cause, request);
    }
};
/**
 * Both descriptor scopes perform the same copy and return its value unchanged.
 * A source-close failure may therefore wrap a destination-close failure whose
 * completed value still describes this copy, rather than a separate operation.
 */
export const kunaCopyFailureFacts = (cause) => {
    const primary = artifactFilePrimaryFacts(cause);
    return {
        ...primary,
        completion: primary.origin === "owned-or-classified"
            ? artifactFileCompletion(primary.cause)
            : undefined,
    };
};
/** Keep physical I/O failures distinct from caller cancellation checkpoints. */
const copyIO = async (operation) => {
    try {
        return await operation();
    }
    catch (cause) {
        throw new ArtifactReaderFailure("io", errorMessage(cause), { cause });
    }
};
/** Copy exact bytes with typed cancellation and caller-owned descriptor cleanup. */
export const copyAndHash = async (source, destination, options) => options.resources.run(async () => {
    const { signal, resources, keep } = options;
    assertArtifactReadActive(signal);
    const input = await copyIO(() => open(source, "r"));
    return withArtifactFileHandle(source, input, resources, signal, async (input) => {
        assertArtifactReadActive(signal);
        const output = await copyIO(() => open(destination, "wx", 0o600));
        return withArtifactFileHandle(destination, output, resources, signal, async (output) => {
            const hash = createHash("sha256");
            let bytes = 0;
            const kept = [];
            let keptBytes = 0;
            let wanted = keep === undefined ? 0 : undefined;
            const decide = (prefix) => {
                wanted = Math.max(0, prefix.length(Buffer.concat(kept, keptBytes)));
            };
            // Match the former read stream's chunk size, without a whole-file buffer.
            const scratch = Buffer.allocUnsafe(64 * 1024);
            while (true) {
                assertArtifactReadActive(signal);
                const { bytesRead } = await copyIO(() => input.read(scratch, 0, scratch.length, null));
                assertArtifactReadActive(signal);
                if (bytesRead === 0)
                    break;
                const chunk = scratch.subarray(0, bytesRead);
                let written = 0;
                while (written < bytesRead) {
                    assertArtifactReadActive(signal);
                    const { bytesWritten } = await copyIO(() => output.write(chunk, written, bytesRead - written, null));
                    if (bytesWritten === 0)
                        throw new ArtifactReaderFailure("io", "File copy made no write progress");
                    written += bytesWritten;
                    assertArtifactReadActive(signal);
                }
                hash.update(chunk);
                bytes += bytesRead;
                if (keep !== undefined &&
                    (wanted === undefined || keptBytes < wanted)) {
                    const take = wanted === undefined
                        ? bytesRead
                        : Math.min(bytesRead, wanted - keptBytes);
                    // The next read reuses scratch; retained source facts own their bytes.
                    kept.push(Buffer.from(chunk.subarray(0, take)));
                    keptBytes += take;
                    if (wanted === undefined && keptBytes >= keep.probeBytes)
                        decide(keep);
                }
            }
            if (keep !== undefined && wanted === undefined)
                decide(keep);
            assertArtifactReadActive(signal);
            return {
                sha256: hash.digest("hex"),
                bytes,
                prefix: Buffer.concat(kept, Math.min(wanted ?? 0, keptBytes)),
            };
        });
    });
});
/** Project a command's observed output without promoting diagnostic tails to complete text. */
const capturedKunaOutput = (snapshot, failureReason) => {
    if (snapshot === null)
        return undefined;
    const text = snapshot.stdout.text;
    let start = Math.max(0, text.length - 4096);
    // Drop the whole leading character when the cap falls inside its pair.
    if (start > 0 && (text.codePointAt(start - 1) ?? 0) > 0xffff)
        start += 1;
    return {
        // An overflowing document is cut off; its tail explains nothing.
        // Other evidence-sized output keeps only a bounded diagnostic tail.
        stdout: failureReason === "output-limit" ? "" : text.slice(start),
        stderr: snapshot.stderr.text,
        truncated: snapshot.diagnosticTruncated === true ||
            snapshot.outputIncomplete === true ||
            start > 0,
        stdout_bytes: snapshot.stdout.observedBytes,
        stderr_bytes: snapshot.stderr.observedBytes,
        exit_code: snapshot.exitCode ?? null,
        signal: snapshot.signal ?? null,
    };
};
/** Map an owned-command failure to its typed error, keeping unproven cleanup owned. */
const commandFailure = (cause, request) => {
    const { operation } = request;
    const subcommand = request.arguments[0] ?? "";
    if (!(cause instanceof OwnedCommandFailure))
        return {
            kind: "failed",
            error: new ProviderAdapterError(KUNA_PROVIDER_ID, operation, {
                cause,
                userMessage: `Cannot run ${request.installation.executable}: ${errorMessage(cause)}`,
            }),
        };
    const capturedOutput = capturedKunaOutput(cause.snapshot, cause.reason);
    const details = {
        cause,
        ...(capturedOutput === undefined ? {} : { capturedOutput }),
    };
    let primary;
    if (cause.reason === "cancelled")
        primary = cancelledBy(operation, carriedReason(cause.cancellation?.reason), capturedOutput === undefined ? undefined : { capturedOutput });
    else if (cause.reason === "timeout")
        primary = kunaOperationTimeout(request, details);
    // The same input overflows the same fixed buffer; waiting cannot help.
    else if (cause.reason === "output-limit")
        primary = new AnalysisResourceConstraintError(operation, "memory", `kuna ${subcommand} wrote more than ${String(request.outputBytes)} bytes of output.`, { output_limit_bytes: request.outputBytes }, {
            ...details,
            remediationAction: `REA buffers at most ${String(request.outputBytes)} bytes of kuna ${subcommand} output, so repeating this request for this target fails the same way. Use another provider for it.`,
        });
    else {
        const exitCode = capturedOutput?.exit_code;
        primary = new ProviderAdapterError(KUNA_PROVIDER_ID, operation, {
            ...details,
            userMessage: `kuna ${subcommand} failed${exitCode === undefined || exitCode === null ? "" : ` with exit code ${String(exitCode)}`}: ${capturedOutput?.stderr.trim().split("\n").at(-1) || cause.message}`,
        });
    }
    if (cause.cleanupFailure !== null)
        return {
            kind: "retained",
            processResources: cause.resources,
            error: new ProviderCleanupError(KUNA_PROVIDER_ID, [...cause.resources, request.workspace], { reason: cause.cleanupFailure }, { ...details, operation, cleanupPrimary: primary }),
            owner: cause.cleanupOwner,
        };
    return { kind: "failed", error: primary };
};
