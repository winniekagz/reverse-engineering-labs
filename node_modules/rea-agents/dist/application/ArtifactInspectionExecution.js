import { AnalysisOutputError } from "../domain/analysisErrorCore.js";
import { err } from "../domain/result.js";
import { parseAnalysisInput } from "./AnalysisInput.js";
import { requireAnalysisViewRetention, } from "./analysisView/AnalysisViewRetention.js";
import { completeProviderEvidence, retainCompletedArtifactEvidence, } from "./ProviderOperationExecution.js";
const NO_RETENTION = {
    evidenceById: undefined,
    recordEvidence: undefined,
};
/**
 * Parse caller input, enforce optional retained-view session ownership, run
 * the provider, validate its report shape and invariants, wrap in Evidence,
 * and apply late-abort and optional retained-view projection once.
 */
export const executeArtifactInspection = async (spec, rawInput, options, retention = NO_RETENTION) => {
    const input = parseAnalysisInput(spec.operation, rawInput, spec.inputSchema, options?.signal);
    if (!input.ok)
        return input;
    const retainedView = spec.selectRetainedView?.(input.value);
    if (retainedView !== undefined) {
        const ready = requireAnalysisViewRetention(spec.operation, retention);
        if (!ready.ok)
            return ready;
    }
    const parameters = spec.toParameters(input.value);
    const inspected = await spec.provider.inspect(parameters, options);
    const report = inspected.ok
        ? inspected.value
        : spec.retainCompletedReport === true
            ? inspected.error.partialObservation
            : undefined;
    if (!inspected.ok && report === undefined)
        return inspected;
    const checked = spec.outputSchema.safeParse(report);
    if (!checked.success || !spec.validateReport(checked.data, parameters))
        return inspected.ok
            ? err(new AnalysisOutputError(spec.operation, spec.invalidOutputMessage))
            : inspected;
    const evidence = spec.buildEvidence(checked.data, spec.provider.identity, parameters);
    if (!inspected.ok) {
        retainCompletedArtifactEvidence(inspected.error, evidence);
        return inspected;
    }
    const completed = completeProviderEvidence(evidence, options?.signal);
    if (!completed.ok || retainedView === undefined)
        return completed;
    const service = await import("./analysisView/AnalysisViewService.js");
    // The awaited import is the last finalization step; a late abort must not
    // record or project the summary as success.
    const ready = completeProviderEvidence(completed.value, options?.signal);
    if (!ready.ok)
        return ready;
    return service.projectRetainedAnalysis(ready.value, retention, retainedView);
};
