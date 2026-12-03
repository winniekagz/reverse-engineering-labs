import { decodeLimit } from "../../domain/parseFailure.js";
import { parseLimitConstraint } from "../../domain/parseFailureAnalysisError.js";
import { artifactFileCeilingConstraint, artifactReadBudgetConstraint, projectStableArtifactFailure, artifactFilePrimaryFacts, } from "../../resources/index.js";
import { BinaryResourceFailure, binaryResourceAllowance, } from "../../domain/binaryContainer.js";
import { classifyProviderFailure } from "../../providers/classifyProviderFailure.js";
import { offlineArtifactFailureDialect } from "../../providers/offlineArtifactFailure.js";
/** Keep one PE error interpretation while preserving the provider's cleanup and partial facts. */
export const projectPeBinaryFailure = (cause, input, options, snapshot) => {
    const { operation, providerId } = options;
    const facts = artifactFilePrimaryFacts(cause);
    const primary = classifyProviderFailure(facts.cause, offlineArtifactFailureDialect(facts, {
        providerId,
        operation,
        path: input.path,
        description: "image",
        recognise: (failure) => {
            const readBudget = artifactReadBudgetConstraint(operation, failure, {
                max_file_bytes: input.max_file_bytes,
            });
            if (readBudget !== undefined)
                return readBudget;
            if (failure instanceof BinaryResourceFailure &&
                options.limits !== undefined &&
                options.limitRecovery !== undefined) {
                const limit = binaryResourceAllowance(failure, options.limits);
                if (limit === null)
                    return undefined;
                return parseLimitConstraint(operation, "capacity", failure, {
                    path: input.path,
                    ...options.limitRecovery(limit, failure),
                });
            }
            return undefined;
        },
        fileSize: (failure) => {
            if (!("parameterLimit" in options.fileCeiling))
                return artifactFileCeilingConstraint(operation, failure, options.fileCeiling, {
                    max_file_bytes: input.max_file_bytes,
                });
            const { parameterLimit } = options.fileCeiling;
            const requiredBytes = failure.observedBytes;
            const limit = requiredBytes === undefined ||
                requiredBytes > BigInt(Number.MAX_SAFE_INTEGER)
                ? parameterLimit
                : { ...parameterLimit, required_value: Number(requiredBytes) };
            return parseLimitConstraint(operation, "file-size", decodeLimit("pe", failure.message, {
                name: parameterLimit.parameter,
                maximum: parameterLimit.effective_value,
                ...(requiredBytes === undefined
                    ? {}
                    : { required: requiredBytes }),
            }, { cause: failure }), {
                retryable: false,
                limit,
            });
        },
    }));
    if (options.completed !== undefined)
        primary.retainPartialObservation(options.completed);
    return projectStableArtifactFailure(cause, primary, input.path, providerId, operation, snapshot);
};
