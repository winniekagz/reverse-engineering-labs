import { ArtifactReaderFailure, asarHeaderAdmissionRecovery, artifactFileCancellationError, artifactFilePrimaryFacts, projectStableArtifactFailure, readerIntegrityFailure, } from "../../resources/index.js";
import { analysisSettingLimit } from "../../domain/analysisSettingDefinitions.js";
import { AnalysisAccessDeniedError, AnalysisInputError, AnalysisTargetFailureError, AnalysisResourceConstraintError, } from "../../domain/analysisErrorCore.js";
import { AnalysisError } from "../../domain/analysisErrorBase.js";
import { RELEASE_EXPOSURE_PROVIDER } from "../../domain/investigationProviders.js";
import { RELEASE_EXPOSURE_FILE_BYTES, releaseExposureFileBytesLimit, } from "../../domain/releaseExposure.js";
import { ProviderAdapterError } from "../../domain/providerAdapterError.js";
import { isSelectedRegularFileError } from "../../filesystem/RegularFile.js";
import { errorMessage } from "../../kernel/errorMessage.js";
export const RELEASE_EXPOSURE_AUDIT_OPERATION = "audit_release_exposure";
const PROVIDER_ID = RELEASE_EXPOSURE_PROVIDER.id;
const fileSizeRecovery = (maxFileBytes) => ({
    retryable: false,
    limit: releaseExposureFileBytesLimit(maxFileBytes),
    remediationAction: maxFileBytes < RELEASE_EXPOSURE_FILE_BYTES.maximum
        ? `Raise max_file_bytes above ${String(maxFileBytes)} bytes (up to ${String(RELEASE_EXPOSURE_FILE_BYTES.maximum)}) on the next call for the same artifact, or select a smaller artifact. Reads are held in memory.`
        : `max_file_bytes is at its maximum of ${String(maxFileBytes)} bytes; select a smaller artifact.`,
});
/**
 * The header admission is its own bound, not the selected-file ceiling, so
 * max_file_bytes cannot repair it. The recovery names the shared setting the
 * composition threaded into this reader.
 */
const asarHeaderAdmissionFailure = (cause, admission) => new AnalysisResourceConstraintError(RELEASE_EXPOSURE_AUDIT_OPERATION, "capacity", admission.requiredBytes === undefined
    ? `An ASAR header/index exceeds ${String(admission.maximumBytes)} bytes.`
    : `An ASAR header/index of ${String(admission.requiredBytes)} bytes exceeds ${String(admission.maximumBytes)} bytes.`, {
    asar_max_header_bytes: admission.maximumBytes,
    ...(admission.requiredBytes === undefined
        ? {}
        : { required_header_bytes: admission.requiredBytes }),
}, {
    cause,
    retryable: false,
    remediationAction: asarHeaderAdmissionRecovery(admission),
    limit: {
        ...analysisSettingLimit("asar.max_header_bytes", admission.maximumBytes, admission.source),
        ...(admission.requiredBytes === undefined
            ? {}
            : { required_value: admission.requiredBytes }),
    },
});
export const releaseExposureLimitFailure = (cause, maxFileBytes) => cause.admission === undefined
    ? new AnalysisResourceConstraintError(RELEASE_EXPOSURE_AUDIT_OPERATION, "file-size", cause.message, { max_file_bytes: maxFileBytes }, { cause, ...fileSizeRecovery(maxFileBytes) })
    : asarHeaderAdmissionFailure(cause, cause.admission);
const releaseExposureFailurePrimary = (facts, path, maxFileBytes) => {
    const { cause, origin } = facts;
    if (origin === "owned-or-classified" && cause instanceof AnalysisError)
        return cause;
    if (origin === "owned-or-classified" &&
        cause instanceof ArtifactReaderFailure &&
        cause.reason === "integrity")
        return readerIntegrityFailure(RELEASE_EXPOSURE_AUDIT_OPERATION, path, cause);
    if (origin === "owned-or-classified" &&
        cause instanceof ArtifactReaderFailure &&
        cause.reason === "cancelled")
        return artifactFileCancellationError(RELEASE_EXPOSURE_AUDIT_OPERATION, cause);
    if (origin === "owned-or-classified" &&
        cause instanceof ArtifactReaderFailure) {
        if (cause.reason === "limit")
            return releaseExposureLimitFailure(cause, maxFileBytes);
        if (cause.parseFailure !== undefined)
            return new AnalysisTargetFailureError(RELEASE_EXPOSURE_AUDIT_OPERATION, path, cause.parseFailure, { cause });
        if (cause.reason === "path")
            return new AnalysisInputError(RELEASE_EXPOSURE_AUDIT_OPERATION, { cause }, [{ path: ["path"], reason: "invalid_format", message: cause.message }]);
    }
    if (cause instanceof Error && "code" in cause) {
        if (cause.code === "EACCES" || cause.code === "EPERM")
            return new AnalysisAccessDeniedError(RELEASE_EXPOSURE_AUDIT_OPERATION, path, cause.code, {
                cause,
            });
        if (isSelectedRegularFileError(cause))
            return new AnalysisInputError(RELEASE_EXPOSURE_AUDIT_OPERATION, { cause }, [
                {
                    path: ["path"],
                    reason: "invalid_value",
                    message: `Selected artifact could not be read (${String(cause.code)}): ${path}.`,
                },
            ]);
    }
    return new ProviderAdapterError(PROVIDER_ID, RELEASE_EXPOSURE_AUDIT_OPERATION, {
        cause,
        diagnostics: {
            path,
            reason: errorMessage(cause),
        },
    });
};
export const releaseExposureFailure = (cause, path, maxFileBytes) => projectStableArtifactFailure(cause, releaseExposureFailurePrimary(artifactFilePrimaryFacts(cause), path, maxFileBytes), path, PROVIDER_ID, RELEASE_EXPOSURE_AUDIT_OPERATION);
