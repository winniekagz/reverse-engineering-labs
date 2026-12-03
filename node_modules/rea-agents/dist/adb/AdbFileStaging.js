import { systemCodeFromError } from "../kernel/reportedSystemCode.js";
import { constants as fsConstants } from "node:fs";
import { access, copyFile, lstat, mkdir, open, rm, rmdir, } from "node:fs/promises";
import { basename, extname } from "node:path";
import { ADB_PROVIDER_IDENTITY } from "./AdbProviderIdentity.js";
import { displayDevicePath } from "./AdbDeviceOutput.js";
import { absoluteCallerPath, appendCallerPath, } from "../filesystem/callerPath.js";
import { hashStableFile } from "../filesystem/StableFileHash.js";
import { regularFileCancellation, RegularFileCancelled, RegularFileCleanupFailure, } from "../filesystem/OwnedRegularFile.js";
import { RegularFileOperationCancelled } from "../filesystem/RegularFile.js";
import { OwnedFileHandle } from "../filesystem/OwnedFileHandle.js";
import { ArtifactResourceScope, AnalysisCleanupLease, } from "../resources/index.js";
import { AnalysisError } from "../domain/analysisErrorBase.js";
import { AnalysisInputError, AnalysisOutputError, cancelledBy, carriedReason, } from "../domain/analysisErrorCore.js";
import { analysisErrorWithCleanupFailure } from "../domain/analysisErrorCleanup.js";
import { ProviderCleanupError } from "../domain/providerCleanupError.js";
import { err, ok } from "../domain/result.js";
import { errorMessage } from "../kernel/errorMessage.js";
/** Carry the exact digest owner through caller-specific partial-result mapping. */
export class AdbDigestFailure extends Error {
    fileFailure;
    bindCleanupError;
    constructor(fileFailure, bindCleanupError) {
        super(fileFailure.message, { cause: fileFailure });
        this.fileFailure = fileFailure;
        this.bindCleanupError = bindCleanupError;
    }
}
export const hashAdbFile = async (path, operation, signal, resources) => {
    let closeLease;
    try {
        return await hashStableFile(path, {
            ...(signal === undefined ? {} : { signal }),
            retainFailedClose: (handle) => {
                closeLease = new AnalysisCleanupLease(() => handle.close(), [path]);
                resources.retain({
                    kind: "lease",
                    resource: `${path} (ADB digest handle)`,
                    lease: closeLease,
                });
            },
        });
    }
    catch (cause) {
        if (cause instanceof RegularFileCleanupFailure ||
            cause instanceof RegularFileCancelled)
            throw new AdbDigestFailure(cause, (error) => {
                closeLease?.bindCleanupError(error);
            });
        if (cause instanceof RegularFileOperationCancelled)
            throw cancelledBy(operation, carriedReason(cause.reason));
        throw cause;
    }
};
/** Report a pulled file's digest that was cancelled or whose handle stayed open. */
export const adbDigestError = (cause, operation, partialObservation) => {
    const digestFailure = cause.fileFailure;
    const digestOutcome = digestFailure.outcome;
    if (digestOutcome.kind === "completed")
        partialObservation = partialObservationWithDigest(partialObservation, digestOutcome.value);
    if (digestFailure instanceof RegularFileCancelled)
        return cancelledBy(operation, carriedReason(digestFailure.reason), {
            partialObservation,
        });
    const resource = `${digestFailure.path} (ADB digest handle)`;
    const reason = errorMessage(digestFailure.cleanupCause);
    const cleanup = new ProviderCleanupError(ADB_PROVIDER_IDENTITY.id, [resource], { reason }, {
        operation,
        cause: digestFailure,
        partialObservation,
    });
    const primaryCause = digestOutcome.kind === "failed" ? digestOutcome.cause : undefined;
    const cancellation = regularFileCancellation(digestFailure);
    if (cancellation !== undefined) {
        const error = cancelledBy(operation, carriedReason(cancellation.reason), {
            cleanup: { reason, resources: [resource] },
            partialObservation,
        });
        cause.bindCleanupError(error);
        return error;
    }
    const primary = primaryCause instanceof AnalysisError
        ? primaryCause
        : new AnalysisOutputError(operation, `The pulled file could not be fully digested or its handle could not be closed: ${digestFailure.path}`, {
            cause: digestOutcome.kind === "failed" ? primaryCause : digestFailure,
            partialObservation,
        });
    primary.retainPartialObservation(partialObservation);
    const error = analysisErrorWithCleanupFailure(primary, cleanup, operation);
    cause.bindCleanupError(error);
    return error;
};
const partialObservationWithDigest = (observation, digest) => {
    if (observation.operation === "pull_adb_file") {
        const { result } = observation;
        if (!("digest_status" in result))
            return observation;
        return {
            ...observation,
            result: {
                client: result.client,
                serial: result.serial,
                local_path: result.local_path,
                device_path: result.device_path,
                bytes: digest.bytes,
                sha256: digest.sha256,
            },
        };
    }
    if (observation.operation === "collect_adb_bugreport") {
        const { result } = observation;
        if (!("digest_status" in result))
            return observation;
        return {
            ...observation,
            result: {
                client: result.client,
                serial: result.serial,
                local_path: result.local_path,
                adb_reported_path: result.adb_reported_path,
                bytes: digest.bytes,
                sha256: digest.sha256,
            },
        };
    }
    return observation;
};
export const syncStagedAdbFile = async (path, resources, operation) => {
    let owner;
    let primary;
    try {
        owner = new OwnedFileHandle(await open(path, "r+"));
        await owner.handle.sync();
    }
    catch (cause) {
        primary = cause;
    }
    if (owner === undefined) {
        if (primary !== undefined)
            throw primary;
        return;
    }
    const resource = `${path} (ADB staged-output handle)`;
    const stagedOwner = owner;
    const closeLease = new AnalysisCleanupLease(() => stagedOwner.close(), [resource]);
    const released = await resources.release({
        kind: "lease",
        resource,
        lease: closeLease,
    });
    if (released.kind === "failed") {
        const cleanup = new ProviderCleanupError(ADB_PROVIDER_IDENTITY.id, [resource], {
            reason: errorMessage(released.cause),
        }, { operation, cause: released.cause });
        let reported;
        if (primary !== undefined) {
            const failure = new AnalysisOutputError(operation, `The staged ADB output could not be synchronized: ${path}`, { cause: primary });
            reported = analysisErrorWithCleanupFailure(failure, cleanup, operation);
        }
        else {
            reported = cleanup;
        }
        closeLease.bindCleanupError(reported);
        throw reported;
    }
    if (primary !== undefined)
        throw primary;
};
/** Materialize the caller's output directory, refusing existing files inside. */
export const prepareOutputDirectory = async (operation, directory) => {
    const root = absoluteCallerPath(directory);
    try {
        await mkdir(root, { recursive: true });
        await access(root, fsConstants.W_OK);
    }
    catch (cause) {
        const code = systemCodeFromError(cause);
        if (code === "EEXIST" || code === "ENOTDIR")
            return err(new AnalysisInputError(operation, { cause }, [
                {
                    path: ["output_directory"],
                    reason: "invalid_value",
                    message: "The selected output path or a parent is not a directory.",
                    observed: { path: directory, code },
                },
            ]));
        return err(new AnalysisOutputError(operation, `The output directory is not writable or could not be created: ${root}`, { cause }));
    }
    return ok(root);
};
export const refuseExistingTarget = async (operation, path) => {
    if (await lstat(path).then(() => true, () => false))
        return new AnalysisOutputError(operation, `The output file already exists: ${path}`);
    return undefined;
};
export const hardLinksUnsupported = (cause) => cause instanceof Error &&
    "code" in cause &&
    ["EPERM", "EOPNOTSUPP", "ENOTSUP", "ENOSYS", "EXDEV"].includes(String(cause.code));
/** Exclusive-create fallback for filesystems that cannot hard-link staged files. */
export const publishScreenExclusively = async (outputPath, bytes, resources, operation, signal) => {
    if (signal?.aborted === true)
        throw cancelledBy(operation, signal);
    const output = await open(outputPath, "wx", 0o600);
    // Successful exclusive creation is this fallback's cutoff. Finish and sync
    // the visible file despite later cancellation so its receipt remains known.
    const ownedOutput = new OwnedFileHandle(output);
    const handleResource = `${outputPath} (ADB publication handle)`;
    const closeOnly = new AnalysisCleanupLease(() => ownedOutput.close(), [handleResource]);
    const removeOutput = async (expected) => {
        let current;
        try {
            current = await lstat(outputPath);
        }
        catch (cause) {
            if (cause instanceof Error && Reflect.get(cause, "code") === "ENOENT")
                return;
            throw cause;
        }
        if (current.dev !== expected.dev ||
            current.ino !== expected.ino ||
            current.mode !== expected.mode)
            throw new Error(`The screen output changed before cleanup: ${outputPath}`);
        await rm(outputPath);
    };
    let rollbackIdentity;
    const inspectCloseAndRollback = new AnalysisCleanupLease(async () => {
        rollbackIdentity ??= await output.stat();
        await ownedOutput.close();
        await removeOutput(rollbackIdentity);
    });
    let identity;
    try {
        identity = await output.stat();
    }
    catch (cause) {
        resources.retain({
            kind: "lease",
            resource: `${outputPath} (screen output and descriptor)`,
            lease: inspectCloseAndRollback,
        });
        const error = new ProviderCleanupError(ADB_PROVIDER_IDENTITY.id, [handleResource, outputPath], {
            reason: "The newly created screen output identity could not be established; its descriptor remains owned for cleanup retry",
        }, { operation, cause });
        inspectCloseAndRollback.bindCleanupError(error);
        throw error;
    }
    let writeFailure;
    try {
        await output.writeFile(bytes);
        await output.sync();
    }
    catch (cause) {
        writeFailure = { cause };
    }
    if (writeFailure === undefined) {
        try {
            await ownedOutput.close();
            return undefined;
        }
        catch (cause) {
            resources.retain({
                kind: "lease",
                resource: handleResource,
                lease: closeOnly,
            });
            return {
                cause,
                resource: handleResource,
                bindCleanupError(error) {
                    closeOnly.bindCleanupError(error);
                },
            };
        }
    }
    const rollback = new AnalysisCleanupLease(async () => {
        await ownedOutput.close();
        await removeOutput(identity);
    });
    try {
        await ownedOutput.close();
    }
    catch (closeCause) {
        resources.retain({ kind: "lease", resource: outputPath, lease: rollback });
        const error = new ProviderCleanupError(ADB_PROVIDER_IDENTITY.id, [outputPath], { reason: errorMessage(closeCause) }, {
            operation,
            cause: new AggregateError([writeFailure.cause, closeCause], "Screen output write and descriptor cleanup failed", { cause: writeFailure.cause }),
        });
        rollback.bindCleanupError(error);
        throw error;
    }
    const removed = await resources.release({
        kind: "lease",
        resource: outputPath,
        lease: rollback,
    });
    if (removed.kind === "failed") {
        const error = new ProviderCleanupError(ADB_PROVIDER_IDENTITY.id, [outputPath], { reason: errorMessage(removed.cause) }, {
            operation,
            cause: new AggregateError([writeFailure.cause, removed.cause], "Screen output write and rollback failed", { cause: writeFailure.cause }),
        });
        rollback.bindCleanupError(error);
        throw error;
    }
    throw writeFailure.cause;
};
/** Publish an ADB-produced archive without replacing an existing caller file. */
export const publishBugreport = async (source, directory) => {
    const fileName = basename(source);
    const extension = extname(fileName);
    const stem = extension === "" ? fileName : fileName.slice(0, -extension.length);
    for (let suffix = 0;; suffix += 1) {
        const destination = appendCallerPath(directory, suffix === 0 ? fileName : `${stem} (${String(suffix)})${extension}`);
        try {
            await copyFile(source, destination, fsConstants.COPYFILE_EXCL);
            return destination;
        }
        catch (cause) {
            if (cause instanceof Error && "code" in cause && cause.code === "EEXIST")
                continue;
            throw cause;
        }
    }
};
/** A root lease releases its children before removing their containing root. */
export const runtimeRootLease = (root, children) => new AnalysisCleanupLease(async () => {
    await children.close();
    await root.close();
}, {
    get cleanupResources() {
        return [root.path, ...children.cleanupResources];
    },
});
export const removeOwnedOutputDirectory = async (path, identity) => {
    if (identity === undefined)
        throw new Error(`Cannot verify the created output directory identity; refusing to remove ${path}`);
    let current;
    try {
        current = await lstat(path);
    }
    catch (cause) {
        if (cause instanceof Error && Reflect.get(cause, "code") === "ENOENT")
            return;
        throw cause;
    }
    if (!current.isDirectory() ||
        current.isSymbolicLink() ||
        current.dev !== identity.dev ||
        current.ino !== identity.ino ||
        current.mode !== identity.mode)
        throw new Error(`The created output directory was replaced or changed; refusing to remove ${path}`);
    await rm(path, { recursive: true, force: true });
};
export const reservePackageDestinations = async (operation, packageName, packageDirectory, entries, capturedOutput) => {
    const reservations = [];
    for (const entry of entries) {
        const path = appendCallerPath(packageDirectory, entry.file_name);
        try {
            await mkdir(path);
            const created = await lstat(path);
            if (!created.isDirectory() || created.isSymbolicLink())
                throw new Error(`Could not reserve local filename ${entry.file_name}`);
            reservations.push({
                path,
                file_name: entry.file_name,
                device_path: entry.device_path,
                identity: {
                    dev: created.dev,
                    ino: created.ino,
                    mode: created.mode,
                },
            });
        }
        catch (cause) {
            const errorCode = systemCodeFromError(cause) ?? null;
            return new AnalysisOutputError(operation, "local_destination_unavailable", {
                cause,
                capturedOutput,
                userMessage: `pm path for ${packageName} reported ${displayDevicePath(entry.device_path)}, whose file name ${displayDevicePath(entry.file_name)} cannot be written to a unique local destination (${errorCode ?? "unknown error"}). No APK was pulled.`,
                remediationAction: "Review details.diagnostics and details.captured_output for the refused destination. Correct the output filesystem conflict before retrying; REA does not rename APKs.",
                diagnostics: {
                    package_name: packageName,
                    device_path: entry.device_path,
                    file_name: entry.file_name,
                    error_code: errorCode,
                },
            });
        }
    }
    for (const reservation of reservations) {
        try {
            const current = await lstat(reservation.path);
            if (!current.isDirectory() ||
                current.isSymbolicLink() ||
                current.dev !== reservation.identity.dev ||
                current.ino !== reservation.identity.ino ||
                current.mode !== reservation.identity.mode)
                throw new Error(`The local filename reservation changed before release: ${reservation.path}`);
            await rmdir(reservation.path);
        }
        catch (cause) {
            const errorCode = systemCodeFromError(cause) ?? null;
            return new AnalysisOutputError(operation, "local_destination_unavailable", {
                cause,
                capturedOutput,
                userMessage: `Could not release the local filename reservation for ${displayDevicePath(reservation.device_path)} (${errorCode ?? "unknown error"}); no APK was pulled.`,
                remediationAction: "Review details.diagnostics and details.captured_output for the refused destination. Correct the output filesystem conflict before retrying; REA does not rename APKs.",
                diagnostics: {
                    package_name: packageName,
                    device_path: reservation.device_path,
                    file_name: reservation.file_name,
                    error_code: errorCode,
                },
            });
        }
    }
    return undefined;
};
