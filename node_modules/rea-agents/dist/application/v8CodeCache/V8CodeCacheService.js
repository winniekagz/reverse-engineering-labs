import { inspectV8CodeCacheInputSchema, v8CodeCacheSchema, } from "../../domain/v8/v8CodeCache.js";
import { observedFileEvidence } from "../observedFileEvidence.js";
import { executeArtifactInspection } from "../ArtifactInspectionExecution.js";
const OPERATION = "inspect_v8_code_cache";
/** Shared caller validation, output parsing and Evidence provenance for CLI/MCP. */
export class V8CodeCacheService {
    provider;
    constructor(provider) {
        this.provider = provider;
    }
    close() {
        return this.provider.close();
    }
    inspect(rawInput, options) {
        return executeArtifactInspection({
            operation: OPERATION,
            inputSchema: inspectV8CodeCacheInputSchema,
            outputSchema: v8CodeCacheSchema,
            provider: this.provider,
            retainCompletedReport: true,
            invalidOutputMessage: "V8 code cache provider returned malformed output or changed artifact identity.",
            toParameters: (input) => input,
            validateReport: (report, parameters) => report.artifact.path === parameters.path &&
                validReport(report, parameters),
            buildEvidence: (value, identity, parameters) => observedFileEvidence(value, identity, OPERATION, parameters, [
                {
                    kind: "file-offset-range",
                    start: value.payload.offset,
                    end: value.payload.offset + value.payload.bytes,
                },
            ]),
        }, rawInput, options);
    }
}
const validReport = (report, input) => {
    if (report.artifact.bytes > input.max_file_bytes)
        return false;
    if (report.embedded_strings.length > input.max_strings)
        return false;
    return report.embedded_strings.every((observation) => observation.bytes >= input.min_string_bytes);
};
