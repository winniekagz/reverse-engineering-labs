import { inspectMavenGradleMetadataInputSchema, mavenGradleMetadataSchema, } from "../../domain/java/mavenGradleMetadata.js";
import { callerAnalysisParameters } from "../AnalysisInput.js";
import { observedFileEvidence } from "../observedFileEvidence.js";
import { executeArtifactInspection } from "../ArtifactInspectionExecution.js";
const OPERATION = "inspect_maven_gradle_metadata";
/** Shared caller validation, output parsing and Evidence provenance for CLI/MCP. */
export class MavenGradleMetadataService {
    provider;
    constructor(provider) {
        this.provider = provider;
    }
    close() {
        return this.provider.close();
    }
    inspect(rawInput, options) {
        const selectedParameters = callerAnalysisParameters(rawInput);
        return executeArtifactInspection({
            operation: OPERATION,
            inputSchema: inspectMavenGradleMetadataInputSchema,
            outputSchema: mavenGradleMetadataSchema,
            provider: this.provider,
            invalidOutputMessage: "Maven/Gradle metadata provider returned malformed output or changed artifact identity.",
            toParameters: (input) => input,
            validateReport: (report, parameters) => report.artifact.path === parameters.path &&
                validReport(report, parameters),
            buildEvidence: (value, identity, parameters) => observedFileEvidence(value, identity, OPERATION, selectedParameters(parameters), [
                {
                    kind: "file-offset-range",
                    start: 0,
                    end: value.artifact.bytes,
                },
            ]),
        }, rawInput, options);
    }
}
const validReport = (report, input) => {
    if (report.artifact.bytes > input.max_file_bytes)
        return false;
    if (report.coverage.examined_bytes !== report.artifact.bytes)
        return false;
    return true;
};
