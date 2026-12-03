import { unknownTarget } from "../../domain/targetIdentity.js";
import { createEvidence, } from "../../domain/evidence.js";
import { JAVASCRIPT_APPLICATION_WORKFLOW_PROVIDER } from "../../domain/investigationProviders.js";
const workflowEvidence = (predicateType, operation, parameters, result, subject) => createEvidence(subject ?? unknownTarget("derived-from-linked-evidence"), JAVASCRIPT_APPLICATION_WORKFLOW_PROVIDER, {
    predicateType,
    operation,
    parameters,
    result,
    rawResult: null,
    confidence: "inferred",
    authority: "analyst-inference",
    environment: null,
    limitations: result.limitations,
    evidenceLinks: result.evidence_links,
});
/** Create derived Evidence for one bounded application-graph feature trace. */
export const createApplicationFeatureTraceEvidence = (subject, parameters, result) => workflowEvidence("rea.application-feature-trace", "trace_application_feature", parameters, result, subject);
/** Create derived Evidence for one bounded JavaScript semantic trace. */
export const createJavaScriptSemanticTraceEvidence = (subject, parameters, result) => workflowEvidence("rea.javascript-semantic-trace", "trace_javascript_semantics", parameters, result, subject);
/** Create derived Evidence for one tiered application version comparison. */
export const createApplicationVersionComparisonEvidence = (parameters, result) => workflowEvidence("rea.application-version-comparison", "compare_application_versions", parameters, result);
/** Create derived Evidence for one historical-source to bundle comparison. */
export const createSourceToBundleComparisonEvidence = (parameters, result) => workflowEvidence("rea.source-to-bundle-comparison", "compare_source_to_bundle", parameters, result);
/** Create derived Evidence for one bounded static export-shape comparison. */
export const createJavaScriptExportShapeComparisonEvidence = (parameters, result) => workflowEvidence("rea.javascript-export-shape-comparison", "compare_javascript_export_shapes", parameters, result);
