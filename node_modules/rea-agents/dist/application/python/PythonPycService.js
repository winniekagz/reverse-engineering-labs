import { inspectPythonPycInputSchema, PYTHON_PYC_HEADER_BYTES, pythonPycSchema, } from "../../domain/python/pythonPyc.js";
import { observedFileEvidence } from "../observedFileEvidence.js";
import { executeArtifactInspection } from "../ArtifactInspectionExecution.js";
const OPERATION = "inspect_python_pyc";
/** Shared caller validation, output parsing and Evidence provenance for CLI and MCP. */
export class PythonPycService {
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
            inputSchema: inspectPythonPycInputSchema,
            outputSchema: pythonPycSchema,
            provider: this.provider,
            invalidOutputMessage: "Python pyc provider returned malformed output or changed artifact identity.",
            toParameters: (input) => input,
            validateReport: (report, parameters) => report.artifact.path === parameters.path &&
                report.artifact.bytes <= parameters.max_file_bytes &&
                report.coverage.objects <= parameters.max_objects &&
                report.coverage.marshal_depth <= parameters.max_depth,
            buildEvidence: (value, identity, parameters) => observedFileEvidence(value, identity, OPERATION, parameters, [
                {
                    kind: "file-offset-range",
                    start: 0,
                    end: PYTHON_PYC_HEADER_BYTES,
                },
                {
                    kind: "file-offset-range",
                    start: PYTHON_PYC_HEADER_BYTES,
                    end: value.artifact.bytes,
                },
            ]),
        }, rawInput, options);
    }
}
