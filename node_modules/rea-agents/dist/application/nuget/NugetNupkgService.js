import { inspectNugetNupkgInputSchema, nugetNupkgSchema, } from "../../domain/nuget/nupkg.js";
import { callerAnalysisParameters } from "../AnalysisInput.js";
import { observedFileEvidence } from "../observedFileEvidence.js";
import { executeArtifactInspection } from "../ArtifactInspectionExecution.js";
const OPERATION = "inspect_nuget_nupkg";
/** Shared caller validation, output parsing and Evidence provenance for CLI/MCP. */
export class NugetNupkgService {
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
            inputSchema: inspectNugetNupkgInputSchema,
            outputSchema: nugetNupkgSchema,
            provider: this.provider,
            invalidOutputMessage: "NuGet nupkg provider returned malformed output or changed artifact identity.",
            toParameters: (input) => input,
            validateReport: (report, parameters) => report.artifact.path === parameters.path &&
                validReport(report, parameters),
            buildEvidence: (value, identity, parameters) => observedFileEvidence(value, identity, OPERATION, selectedParameters(parameters)),
        }, rawInput, options);
    }
}
const validReport = (report, input) => {
    if (report.artifact.bytes > input.max_file_bytes ||
        report.coverage.entries > input.max_entries ||
        report.contents.length > input.max_entries ||
        report.coverage.examined_nuspec_bytes > input.max_nuspec_bytes)
        return false;
    if (report.nuspec?.bytes !== null &&
        report.nuspec !== null &&
        report.nuspec.bytes > input.max_nuspec_bytes)
        return false;
    return report.coverage.entries === report.contents.length;
};
