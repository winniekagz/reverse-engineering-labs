import { AnalysisCapabilityUnavailableError } from "../../domain/analysisErrorCore.js";
import { ANALYSIS_VIEW_PROVIDER } from "../../domain/investigationProviders.js";
import { err, ok } from "../../domain/result.js";
/** Fail before analysis when selected delivery cannot keep its complete source. */
export const requireAnalysisViewRetention = (operation, retention) => {
    if (retention.recordEvidence === undefined ||
        retention.evidenceById === undefined)
        return err(new AnalysisCapabilityUnavailableError(ANALYSIS_VIEW_PROVIDER.id, operation, "summary detail requires a server session that retains Evidence for later views", {
            userMessage: "This server does not retain Evidence. Select detail complete to receive the complete analysis inline.",
        }));
    return ok({
        evidenceById: retention.evidenceById,
        recordEvidence: retention.recordEvidence,
    });
};
