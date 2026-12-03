import { analysisErrorWithCleanupFailure } from "../domain/analysisErrorCleanup.js";
import { ProviderCleanupError } from "../domain/providerCleanupError.js";
import { ArtifactOperationError, integrityCheckMeansChanged, } from "../domain/artifactOperationError.js";
import { ArtifactReaderFailure } from "./ArtifactReader.js";
import { artifactFileCancellationCause, bindArtifactFileCleanup, } from "./ArtifactFileOperation.js";
import { completedStableArtifactObservation, } from "./StableArtifactObservation.js";
import { isSelectedRegularFileError } from "../filesystem/RegularFile.js";
import { AnalysisAccessDeniedError, AnalysisArtifactChangedError, AnalysisInputError, AnalysisTargetFailureError, cancelledBy, carriedReason, } from "../domain/analysisErrorCore.js";
/**
 * A reader's integrity failure, keeping the check it named. Only a check whose
 * failure means the target changed during the read is a selected-artifact
 * change, which an unchanged retry can clear. Any other check, such as a
 * session target that no longer matches its admitted identity, fails the same
 * way on every unchanged retry and keeps the reader's own recovery. `options`
 * replaces the default cause (the failure itself), for example with a cleanup
 * wrapper around it.
 */
export const readerIntegrityFailure = (operation, path, failure, options = {}) => integrityCheckMeansChanged(failure.integrityCheck)
    ? new AnalysisArtifactChangedError(operation, path, failure.message, {
        cause: failure,
        ...options,
        integrityCheck: failure.integrityCheck,
    })
    : new ArtifactOperationError(operation, "integrity", failure.details, failure.message, {
        cause: failure,
        ...options,
        ...(failure.userMessage === undefined
            ? {}
            : { userMessage: failure.userMessage }),
        ...(failure.integrityCheck === undefined
            ? {}
            : { integrityCheck: failure.integrityCheck }),
    });
/** Carry the artifact reader's observed abort reason into the analysis error. */
export const artifactFileCancellationError = (operation, failure, options) => cancelledBy(operation, carriedReason(artifactFileCancellationCause(failure)), options);
/** Preserve ownership classification for stable-file identity and cancellation. */
export const projectOwnedArtifactIdentityFailure = (facts, operation, path) => {
    const { cause, origin } = facts;
    if (origin !== "owned-or-classified" ||
        !(cause instanceof ArtifactReaderFailure))
        return undefined;
    if (cause.reason === "integrity")
        return readerIntegrityFailure(operation, path, cause);
    if (cause.reason === "cancelled")
        return artifactFileCancellationError(operation, cause);
    return undefined;
};
/** Keep a selected parser refusal's established path and structured input projection. */
export const projectOwnedArtifactInputFailure = ({ cause, origin }, operation, path, field = "path") => {
    if (origin !== "owned-or-classified" ||
        !(cause instanceof ArtifactReaderFailure))
        return undefined;
    // A format owner's malformed, truncated or unsupported bytes keep its facts
    // and are a target refusal; the request that selected the file is not at
    // fault. The reader records those facts only for its own target reason, so
    // a cancelled read whose opaque abort reason happens to be a parser failure
    // stays a cancellation.
    if (cause.parseFailure !== undefined)
        return new AnalysisTargetFailureError(operation, path, cause.parseFailure, {
            cause,
        });
    // Only a path-kind refusal (a symlink, directory or other non-regular file)
    // is the caller's selection. Byte faults without parsed facts are left to
    // the reader's own artifact-operation classification.
    if (cause.reason === "path")
        return stableArtifactInputFailure(cause, operation, field);
    return undefined;
};
const requestFieldPath = (field) => typeof field === "string" ? [field] : [...field];
/** Project filesystem errors that identify a refused or unreadable selected file. */
export const projectSelectedArtifactFileFailure = (cause, operation, path, description, field = "path", options = {}) => {
    if (!(cause instanceof Error) || !("code" in cause))
        return undefined;
    if (cause.code === "EACCES" || cause.code === "EPERM")
        return new AnalysisAccessDeniedError(operation, path, cause.code, {
            ...options,
            cause,
        });
    if (isSelectedRegularFileError(cause))
        return new AnalysisInputError(operation, { ...options, cause }, [
            {
                path: requestFieldPath(field),
                reason: "invalid_value",
                message: `Selected ${description} could not be read (${String(cause.code)}): ${path}.`,
            },
        ]);
    return undefined;
};
/** Explain the selected image read budget and its fixed upper bound. */
export const imageFileSizeRemediation = (selectedBytes, maximumBytes) => selectedBytes >= maximumBytes
    ? `The image exceeds the ${String(maximumBytes)}-byte input ceiling this operation accepts. This release has no runtime override. Select a smaller artifact.`
    : `Raise max_file_bytes above ${String(selectedBytes)} bytes or select a smaller artifact; the limit is the caller-selected input read budget.`;
/** Name an observed regular-file retry that admission will validate again. */
export const regularFileSymlinkRecovery = (resolvedPath) => `Retry with the resolved regular file path ${resolvedPath}. The selected symlink is not admitted; the retry will validate the target again.`;
/** Offer the verified regular-file target after a selected symlink is rejected. */
export const stableArtifactInputRecovery = (cause) => cause.reason === "path" && cause.resolvedPath !== undefined
    ? {
        remediationAction: regularFileSymlinkRecovery(cause.resolvedPath),
        conformsToInputContract: true,
    }
    : {};
/** Report a rejected artifact path with its source-provided recovery. */
export const stableArtifactInputFailure = (cause, operation, field = "path", options = {}) => new AnalysisInputError(operation, { ...options, cause, ...stableArtifactInputRecovery(cause) }, [
    {
        path: requestFieldPath(field),
        reason: "invalid_format",
        message: cause.message,
    },
]);
const artifactCleanupFailure = (cause, providerId, operation) => {
    if (cause.cleanup === undefined)
        return undefined;
    return new ProviderCleanupError(providerId, cause.cleanup.resources, { reason: cause.cleanup.reason }, { cause, operation });
};
/** Build the provider cleanup error and bind it to the reader's exact leases. */
export const artifactFileCleanupError = (cause, providerId, operation) => {
    if (!(cause instanceof ArtifactReaderFailure))
        return undefined;
    const error = artifactCleanupFailure(cause, providerId, operation);
    if (error !== undefined)
        bindArtifactFileCleanup(cause, error);
    return error;
};
/** Preserve the original close failure when the reader has no cleanup evidence. */
export const projectArtifactCloseFailure = (cause, providerId, operation) => artifactFileCleanupError(cause, providerId, operation) ?? cause;
/** Close a provider's descriptor scope and preserve its cleanup leases on failure. */
export const closeArtifactResources = async (close, provider, operation) => {
    try {
        await close();
    }
    catch (cause) {
        throw projectArtifactCloseFailure(cause, provider.id, operation);
    }
};
/** Keep the primary failure and bind any descriptor cleanup to its returned error. */
export const withArtifactCleanupFailure = (cause, primary, providerId, operation) => {
    const cleanup = artifactCleanupFailure(cause, providerId, operation);
    if (cleanup === undefined)
        return primary;
    const error = analysisErrorWithCleanupFailure(primary, cleanup, operation);
    bindArtifactFileCleanup(cause, error);
    return error;
};
/** Preserve completed physical identity and exact cleanup ownership around a provider's primary failure. */
export const projectStableArtifactFailure = (cause, primary, path, providerId, operation, snapshot) => {
    const observation = completedStableArtifactObservation(cause, path, snapshot);
    if (observation !== undefined)
        primary.retainPartialObservation(observation);
    if (!(cause instanceof ArtifactReaderFailure))
        return primary;
    return withArtifactCleanupFailure(cause, primary, providerId, operation);
};
