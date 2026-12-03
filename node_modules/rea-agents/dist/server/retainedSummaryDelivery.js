import { summarizeRetainedAnalysis } from "../application/analysisView/AnalysisViewService.js";
import { requireAnalysisViewRetention } from "../application/analysisView/AnalysisViewRetention.js";
import { ok } from "../domain/result.js";
/** The view tool that pages a retained summary. */
export const RETAINED_SUMMARY_VIEW_TOOL = "inspect_analysis_view";
/**
 * Requested summary delivery for one named operation: refuse it before
 * analysis when this server retains no Evidence, then return the retained
 * summary view. An omitted detail is left to the agent result budget, which
 * tool-result delivery applies to every budgeted operation.
 */
export const retainedSummaryDelivery = (operation, options) => {
    const retention = {
        recordEvidence: options.recordEvidence,
        evidenceById: options.evidenceById,
    };
    return {
        preflight: (parameters) => parameters.detail === "summary"
            ? requireAnalysisViewRetention(operation, retention)
            : ok(null),
        projectEvidence: (parameters, evidence) => parameters.detail === "summary"
            ? summarizeRetainedAnalysis(evidence, retention)
            : ok(evidence),
    };
};
/** Delivery detail selects a response shape; it never reaches analysis. */
export const withoutDeliveryDetail = (parameters) => {
    const { detail: _detail, ...selected } = parameters;
    return selected;
};
