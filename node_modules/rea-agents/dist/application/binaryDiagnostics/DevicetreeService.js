import { inspectDevicetreeInputSchema, devicetreeSchema, } from "../../domain/firmware/devicetree.js";
import { observedFileEvidence } from "../observedFileEvidence.js";
import { executeArtifactInspection } from "../ArtifactInspectionExecution.js";
const OPERATION = "inspect_devicetree";
/** Shared caller validation, output parsing and Evidence provenance for CLI/MCP. */
export class DevicetreeService {
    provider;
    constructor(provider) {
        this.provider = provider;
    }
    close() {
        return this.provider.close?.() ?? Promise.resolve();
    }
    inspect(rawInput, options) {
        return executeArtifactInspection({
            operation: OPERATION,
            inputSchema: inspectDevicetreeInputSchema,
            outputSchema: devicetreeSchema,
            provider: this.provider,
            invalidOutputMessage: "devicetree provider returned malformed output or changed artifact identity.",
            toParameters: (input) => input,
            validateReport: (report, input) => report.artifact.path === input.path &&
                report.artifact.bytes <= input.max_file_bytes &&
                report.nodes.length <= input.max_nodes &&
                report.coverage.examined_properties <= input.max_properties,
            buildEvidence: (value, identity, parameters) => observedFileEvidence(value, identity, OPERATION, parameters),
        }, rawInput, options);
    }
}
