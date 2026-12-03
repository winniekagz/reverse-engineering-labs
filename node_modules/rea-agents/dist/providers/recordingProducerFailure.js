import { AnalysisCapabilityUnavailableError, AnalysisOutputError, } from "../domain/analysisErrorCore.js";
import { errorMessage } from "../kernel/errorMessage.js";
import { classifyProviderOutcome } from "../process/classifyProviderOutcome.js";
import { privateWorkspaceFailure } from "../process/privateWorkspaceFailure.js";
import { ArtifactReaderFailure } from "../resources/index.js";
import { artifactResourceDialect } from "./artifactResourceFailure.js";
/** Describe recording failures in terms of the command and workspace that produced them. */
export const recordingProducerFailureDialect = (resources, context) => {
    const { workspacePath, operation, phase, path, observedOutput } = context;
    const command = resources.commandContext(context.limits, context.effectiveLimits, operation);
    if (phase === "integrity")
        return artifactResourceDialect(resources, {
            kind: "integrity",
            operation,
            path,
            capturedOutput: observedOutput,
        });
    const captured = observedOutput === undefined ? {} : { capturedOutput: observedOutput };
    return {
        providerId: resources.providerId,
        operation,
        command: () => command,
        // The retained workspace reports unresolved cleanup when the run finishes.
        commandCleanup: (_failure, _primary, outcome) => classifyProviderOutcome(outcome, command),
        readCleanup: (read, primary) => resources.readCleanupFailure(read, primary, observedOutput, operation),
        observedOutput,
        unclassified: (failure) => {
            const reason = errorMessage(failure);
            if (phase === "workspace")
                return privateWorkspaceFailure(resources.providerId, operation, failure, workspacePath);
            if (phase === "configuration") {
                const diagnostics = context.configurationDiagnostics?.(failure);
                return new AnalysisCapabilityUnavailableError(resources.providerId, operation, reason, {
                    cause: failure,
                    ...captured,
                    ...(diagnostics === undefined ? {} : { diagnostics }),
                    userMessage: `${reason} ${context.configurationHelp}`,
                });
            }
            if (failure instanceof ArtifactReaderFailure &&
                failure.reason === "integrity")
                return context.readerIntegrity(failure);
            return new AnalysisOutputError(operation, reason, {
                cause: failure,
                ...captured,
            });
        },
    };
};
