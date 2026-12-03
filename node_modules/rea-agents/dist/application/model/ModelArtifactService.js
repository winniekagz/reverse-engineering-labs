import { inspectModelArtifactInputSchema } from "../../domain/model/modelArtifactQuery.js";
import { modelArtifactSchema } from "../../domain/model/modelArtifact.js";
import { createModelArtifactEvidence } from "../../domain/model/modelArtifactEvidence.js";
import { executeArtifactInspection } from "../ArtifactInspectionExecution.js";
/** Shared input, Evidence and retained delivery boundary for CLI, MCP and SDK callers. */
export class ModelArtifactService {
    provider;
    constructor(provider) {
        this.provider = provider;
    }
    close() {
        return this.provider.close();
    }
    inspect(raw, options, retention) {
        return executeArtifactInspection({
            operation: "inspect_model_artifact",
            inputSchema: inspectModelArtifactInputSchema,
            outputSchema: modelArtifactSchema,
            provider: this.provider,
            invalidOutputMessage: "Model reader changed the selected input or returned invalid facts",
            toParameters: ({ detail: _detail, view: _view, ...parameters }) => parameters,
            selectRetainedView: ({ detail, view }) => detail === "summary"
                ? view === undefined
                    ? { kind: "summary" }
                    : { kind: "model-artifact", ...view }
                : undefined,
            validateReport: (report, parameters) => report.artifact.path === parameters.path &&
                report.artifact.read_scope ===
                    (parameters.hash === "full" ? "full-file" : "header") &&
                (parameters.hash === "header"
                    ? report.artifact.sha256 === null
                    : report.artifact.sha256 !== null),
            buildEvidence: createModelArtifactEvidence,
        }, raw, options, retention);
    }
}
