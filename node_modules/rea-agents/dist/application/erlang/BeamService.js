import { inspectErlangBeamInputSchema, erlangBeamSchema, } from "../../domain/erlang/beam.js";
import { observedFileEvidence } from "../observedFileEvidence.js";
import { executeArtifactInspection } from "../ArtifactInspectionExecution.js";
const OPERATION = "inspect_erlang_beam";
/** Shared caller validation, output parsing and Evidence provenance for CLI/MCP. */
export class BeamService {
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
            inputSchema: inspectErlangBeamInputSchema,
            outputSchema: erlangBeamSchema,
            provider: this.provider,
            retainCompletedReport: true,
            invalidOutputMessage: "BEAM provider returned malformed output or changed artifact identity.",
            toParameters: (input) => input,
            validateReport: (report, parameters) => report.artifact.path === parameters.path &&
                validReport(report, parameters.max_chunks, parameters.max_atoms, parameters.max_file_bytes),
            buildEvidence: (value, identity, parameters) => observedFileEvidence(value, identity, OPERATION, parameters, [
                {
                    kind: "file-offset-range",
                    start: value.form.location.offset,
                    end: value.form.location.offset + value.form.location.bytes,
                },
            ]),
        }, rawInput, options);
    }
}
const validReport = (report, maxChunks, maxAtoms, maxBytes) => {
    const inside = ({ offset, bytes }) => offset <= report.artifact.bytes - bytes;
    if (report.artifact.bytes > maxBytes ||
        report.coverage.examined_chunks > maxChunks ||
        report.chunks.length > maxChunks ||
        report.coverage.atoms > maxAtoms ||
        (report.atoms !== null && report.atoms.length > maxAtoms))
        return false;
    if (!inside(report.form.location))
        return false;
    if (report.code !== null && !inside(report.code.instructions))
        return false;
    return report.chunks.every((chunk) => inside(chunk.location) && inside(chunk.payload.location));
};
