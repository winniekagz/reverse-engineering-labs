import { ArtifactReaderFailure, projectOwnedArtifactInputFailure, artifactOperationReason, } from "../resources/index.js";
import { ProviderAdapterError } from "../domain/providerAdapterError.js";
import { errorMessage } from "../kernel/errorMessage.js";
import { ArtifactOperationError } from "../domain/artifactOperationError.js";
import { parseFailureAnalysisError } from "../domain/parseFailureAnalysisError.js";
/**
 * Shared `ProviderFailureDialect` for offline single-file artifact providers:
 * classifies provider-specific refusals, `ParseFailureError`, owned artifact
 * input errors, and selected-file errors through `classifyProviderFailure`.
 */
export const offlineArtifactFailureDialect = (facts, options) => {
    const { operation, providerId, path, description, field } = options;
    const { origin } = facts;
    return {
        providerId,
        operation,
        recognise: (failure) => options.recognise?.(failure, origin) ??
            (options.fileSize !== undefined &&
                origin === "owned-or-classified" &&
                failure instanceof ArtifactReaderFailure &&
                failure.reason === "limit" &&
                (failure.boundary === "file-size" || failure.boundary === undefined)
                ? options.fileSize(failure)
                : undefined) ??
            parseFailureAnalysisError(operation, path, failure) ??
            projectOwnedArtifactInputFailure(facts, operation, path, field),
        file: {
            path,
            description,
            ...(field === undefined ? {} : { field }),
            ...(options.fileSize === undefined ? {} : { fileSize: options.fileSize }),
        },
        unclassified: (failure) => {
            if (options.unclassified !== undefined)
                return options.unclassified(failure, origin);
            if (options.fallbackMessage !== undefined)
                return new ArtifactOperationError(options.operation, origin === "owned-or-classified" &&
                    failure instanceof ArtifactReaderFailure
                    ? artifactOperationReason(failure)
                    : "io", undefined, failure instanceof Error ? failure.message : options.fallbackMessage, { cause: failure });
            return new ProviderAdapterError(providerId, operation, {
                cause: failure,
                diagnostics: { path, reason: errorMessage(failure) },
            });
        },
    };
};
