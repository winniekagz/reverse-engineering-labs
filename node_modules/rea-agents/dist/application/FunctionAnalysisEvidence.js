import { completedOperationEvidence, carrySessionExecutionProvenance, } from "./binary/SessionEvidenceReuse.js";
import { parseAnalysisInput } from "./AnalysisInput.js";
import { nativeProcedureInputSchema } from "../domain/native/nativeProcedureInput.js";
import { parseFunctionDossier } from "../domain/native/functionDossier.js";
import { completeProviderEvidence } from "./ProviderOperationExecution.js";
import { EvidenceLedger } from "./investigation/EvidenceLedger.js";
import { recordEvidenceSources, withEvidenceSources, } from "./investigation/recordEvidenceSources.js";
/**
 * Preserve the provider's observations when presenting a validated function
 * dossier. Parameters are the provider input only: adapters separate delivery
 * options such as MCP detail before calling.
 */
export const executeFunctionAnalysisEvidence = async (analysis, parameters, target, options, materialization = {}) => {
    const input = parseAnalysisInput("analyze_function", parameters, nativeProcedureInputSchema, options?.signal);
    if (!input.ok)
        return input;
    const arguments_ = input.value;
    const execution = await analysis.execute("analyze_function", arguments_, options);
    if (!execution.ok)
        return execution;
    const sourceLedger = new EvidenceLedger();
    const recorded = recordEvidenceSources((source) => sourceLedger.record(source), execution.value.sourceEvidence ?? []);
    const sources = sourceLedger.recordsForAnalysis();
    if (!recorded.ok)
        return withEvidenceSources(recorded, sources);
    const observation = {
        ...execution.value,
        sourceEvidence: sources,
        ...(execution.value.subject === undefined && target !== undefined
            ? { subject: target }
            : {}),
    };
    const dossier = parseFunctionDossier(execution.value.result);
    const materialized = completedOperationEvidence("analyze_function", arguments_, carrySessionExecutionProvenance(execution.value, dossier.ok ? { ...observation, result: dossier.value } : observation), { target: target ?? null, ...materialization });
    if (!materialized.ok)
        return withEvidenceSources(materialized, sources);
    const evidence = materialized.value;
    if (!dossier.ok) {
        dossier.error.retainPartialObservation(evidence);
        return withEvidenceSources(dossier, sources);
    }
    return withEvidenceSources(completeProviderEvidence(evidence, options?.signal), sources);
};
