import { ARTIFACT_GRAPH_PROVIDER } from "../../domain/investigationProviders.js";
import { executeArtifactInspection } from "../ArtifactInspectionExecution.js";
import { createDesktopApplicationEvidence } from "../../domain/desktopApplicationEvidence.js";
import { desktopApplicationSchema, inspectDesktopApplicationInputSchema, } from "../../domain/desktopApplication.js";
/** One input, interpretation and Evidence boundary shared by CLI, MCP and embedders. */
export class DesktopApplicationService {
    reader;
    constructor(reader) {
        this.reader = reader;
    }
    close() {
        return this.reader.close();
    }
    inspect(rawInput, options) {
        return executeArtifactInspection({
            operation: "inspect_desktop_application",
            inputSchema: inspectDesktopApplicationInputSchema,
            outputSchema: desktopApplicationSchema,
            provider: {
                identity: ARTIFACT_GRAPH_PROVIDER,
                inspect: (input, execOptions) => this.reader.inspect(input, execOptions),
            },
            invalidOutputMessage: "Directory inspection changed the selected root or returned malformed facts.",
            toParameters: (input) => input,
            validateReport: (report, parameters) => report.root.path === parameters.path,
            buildEvidence: (report, identity, parameters) => createDesktopApplicationEvidence(parameters, report, identity),
        }, rawInput, options);
    }
}
