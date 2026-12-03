import { unknownTarget } from "../../domain/targetIdentity.js";
import { projectAnalysisErrorWithoutCapturedOutput } from "../../domain/analysisErrorProjection.js";
import { analysisErrorWithCleanupDependencies } from "../../domain/analysisErrorCleanup.js";
import { parseAnalysisInput } from "../AnalysisInput.js";
import { isNativeObservationOperation } from "../../domain/native/nativeObservation.js";
import { dispatchQueuedInterrupts } from "../../process/queuedInterrupts.js";
import { readImmutableEvidenceBundle } from "../EvidenceBundleFiles.js";
import { INSPECT_ANALYSIS_VIEW_OPERATION } from "../../domain/analysisView/analysisViewErrors.js";
import { ANALYSIS_VIEW_PROVIDER } from "../../domain/investigationProviders.js";
import { resolveEvidenceInput } from "../EvidenceInputResolver.js";
import { AnalysisInputError, cancelledBy, } from "../../domain/analysisErrorCore.js";
import { analysisInputErrorFromIssues } from "../../domain/inputIssueProjection.js";
import { validateAnalysisViewSubject } from "../../domain/analysisView/analysisViewParent.js";
import { safeParseEvidence, unsupportedEvidenceFormatError, } from "../../domain/evidenceValidation.js";
import { isUnsupportedEvidenceFormat } from "../../domain/evidenceFormat.js";
import { createEvidence, evidenceLocalTarget, evidenceSubjectDisplay, evidenceSubjectInput, evidenceSubjectTarget, rebindEvidenceToTargetPath, } from "../../domain/evidence.js";
import { inspectAnalysisViewInputSchema, } from "../../domain/analysisView/analysisViewRequest.js";
import { prepareAnalysisViewProjection } from "../../domain/analysisView/analysisView.js";
import { formatRecordPageSource } from "../../domain/analysisView/artifactInventoryView.js";
import { readFormatRecordHeaderPage } from "../../artifacts/formatRecordHeaderPage.js";
import { translateArtifactFailure } from "../../resources/index.js";
import { immutableJsonSnapshotMember, isImmutableJsonSnapshot, } from "../../domain/immutableJson.js";
import { err, ok } from "../../domain/result.js";
import { readEvidenceFileSource, } from "./evidenceFileSource.js";
import { requireAnalysisViewRetention, } from "./AnalysisViewRetention.js";
/** Validate one view request, resolve its selected source, then project completed Evidence. */
export const inspectAnalysisView = async (rawInput, lookup, options = {}) => {
    const parsed = parseAnalysisInput(INSPECT_ANALYSIS_VIEW_OPERATION, rawInput, inspectAnalysisViewInputSchema, options.signal);
    if (!parsed.ok)
        return parsed;
    if (options.evidenceBundlePath !== undefined)
        return inspectBundleView(parsed.value, options.evidenceBundlePath, options);
    const source = parsed.value.source;
    if (source.kind === "evidence-file")
        return inspectFileView({ ...parsed.value, source }, lookup, options);
    if (pagesFormatRecords(parsed.value.view))
        return inspectFormatRecordPage({ ...parsed.value, source }, lookup, options);
    return inspectAnalysisViewValidated({ ...parsed.value, source }, lookup);
};
const pagesFormatRecords = (view) => view.kind === "inventory" && view.collection === "format_record_headers";
/**
 * Project a `format_record_headers` page. Unlike every other view, the page is
 * not in the parent Evidence: the root file is re-read through its format's
 * reader with the window at the page offset, bound to the inventory's digest,
 * so retained state stays one window however many records the file holds.
 */
const inspectFormatRecordPage = async (input, lookup, { signal, resources }) => {
    const projection = prepareAnalysisViewProjection(input.view);
    if (input.source.kind === "inline") {
        const admitted = projection.admitInlineEvidence(input.source.evidence);
        if (!admitted.ok)
            return admitted;
    }
    const resolved = resolveAnalysisViewSource(input.source, lookup);
    if (!resolved.ok)
        return resolved;
    const parent = resolved.value;
    const target = formatRecordPageSource(analysisViewParentOf(parent));
    if (!target.ok)
        return target;
    const view = input.view;
    if (view.kind !== "inventory" || view.collection !== "format_record_headers")
        return projectResolvedAnalysisView(input, projection, parent);
    // The caller names the file; Evidence's subject path is display metadata
    // and never selects what is opened. The digest binds the two.
    const project = (items) => projectResolvedAnalysisView(input, projection, parent, undefined, {
        items,
        total: target.value.total,
    });
    let projected;
    try {
        const items = await readFormatRecordHeaderPage({
            path: view.artifact_path,
            format: target.value.format,
            sha256: target.value.sha256,
            start: view.offset,
            limit: view.limit,
            signal,
            resources,
        }, (completed) => {
            projected = project(completed);
            return projected.ok ? projected.value : undefined;
        });
        projected = project(items);
    }
    catch (cause) {
        return err(translateArtifactFailure(INSPECT_ANALYSIS_VIEW_OPERATION, view.artifact_path, cause));
    }
    if (!projected.ok || !signal?.aborted)
        return projected;
    // Cancellation after the page completed keeps that page.
    return err(cancelledBy(INSPECT_ANALYSIS_VIEW_OPERATION, signal, {
        partialObservation: projected.value,
    }));
};
/**
 * Read and authenticate an Evidence-file source, then project it as retained
 * Evidence: its strings are bounded by the file reader rather than charged as
 * inline input.
 */
const inspectFileView = async (input, lookup, options = {}) => {
    const loaded = await readEvidenceFileSource(input.source.path, options, input.source.evidence_id);
    // Authentication and projection are synchronous; dispatch queued callbacks and
    // the signal notifications they enqueue before accepting either result.
    await dispatchQueuedInterrupts();
    // A request cancelled during authentication reports cancellation, even when authentication failed.
    const admitted = cancelledFileViewResult(loaded, options.signal, loaded.ok ? loaded.value : undefined);
    if (!admitted.ok)
        return admitted;
    const id = admitted.value.evidence_id;
    const retained = {
        ...input,
        source: { kind: "retained-evidence", evidence_id: id },
    };
    const fileLookup = (evidenceId) => evidenceId === id ? admitted.value : lookup?.(evidenceId);
    const projected = pagesFormatRecords(input.view)
        ? await inspectFormatRecordPage(retained, fileLookup, options)
        : inspectAnalysisViewValidated(retained, fileLookup);
    await dispatchQueuedInterrupts();
    if (!projected.ok)
        return projected;
    return cancelledFileViewResult(projected, options.signal, projected.value);
};
/** Resolve the caller's exact retained parent from an authenticated portable bundle. */
const inspectBundleView = async (input, bundlePath, { resources, signal }) => {
    if (input.source.kind !== "retained-evidence")
        return err(new AnalysisInputError("inspect_analysis_view", undefined, [
            {
                path: ["source", "kind"],
                reason: "invalid_value",
                message: "An Evidence bundle needs a retained-evidence source with the exact parent evidence_id; inline Evidence already supplies its source",
            },
        ]));
    const loaded = await readImmutableEvidenceBundle(bundlePath, signal, resources, "inspect_analysis_view");
    // Authentication and projection are synchronous; dispatch queued interrupts before accepting either result.
    await dispatchQueuedInterrupts();
    // Preserve an already-produced bundle failure before considering a later abort.
    if (!loaded.ok)
        return loaded;
    const parentId = input.source.evidence_id;
    const admitted = cancelledFileViewResult(loaded, signal, signal?.aborted
        ? loaded.value.records.find((record) => record.evidence_id === parentId)
        : undefined);
    if (!admitted.ok)
        return admitted;
    const projected = inspectAnalysisViewValidated({ source: input.source, view: input.view }, (id) => admitted.value.records.find((record) => record.evidence_id === id));
    await dispatchQueuedInterrupts();
    if (!projected.ok)
        return projected;
    return cancelledFileViewResult(projected, signal, projected.value);
};
/** Retain completed work and pending cleanup when this stage accepts cancellation.
 * File-source admission explicitly gives queued cancellation precedence over
 * authentication errors; callers preserve other already-produced failures.
 */
const cancelledFileViewResult = (result, signal, completedEvidence) => {
    if (!signal?.aborted)
        return result;
    const cancellation = cancelledBy(INSPECT_ANALYSIS_VIEW_OPERATION, signal, completedEvidence !== undefined
        ? { partialObservation: completedEvidence }
        : {});
    if (!result.ok)
        cancellation.retainSecondaryFailure(result.error, {
            source_error: projectAnalysisErrorWithoutCapturedOutput(result.error),
        });
    return err(!result.ok && result.error.cleanupIncomplete
        ? analysisErrorWithCleanupDependencies(cancellation, result.error, INSPECT_ANALYSIS_VIEW_OPERATION)
        : cancellation);
};
/** Project a parsed request whose selected source is inline or retained. */
export const inspectAnalysisViewValidated = (input, lookup) => {
    const projection = prepareAnalysisViewProjection(input.view);
    if (input.source.kind === "inline") {
        const admitted = projection.admitInlineEvidence(input.source.evidence);
        if (!admitted.ok)
            return admitted;
    }
    const resolved = resolveAnalysisViewSource(input.source, lookup);
    if (!resolved.ok)
        return resolved;
    return projectResolvedAnalysisView(input, projection, resolved.value);
};
/** Keep payload ownership separate from this delivery's display-only subject. */
const projectResolvedAnalysisView = (input, projection, parent, selectedTarget, formatRecordPage) => {
    const presentation = selectedTarget === undefined
        ? parent
        : rebindEvidenceToTargetPath(parent, selectedTarget);
    const projected = projection.project({
        ...analysisViewParentOf(parent, presentation),
        ...(formatRecordPage === undefined ? {} : { formatRecordPage }),
    });
    if (!projected.ok)
        return projected;
    const identity = validateAnalysisViewSubject(parent.subject, projected.value.artifact?.sha256);
    if (!identity.ok)
        return identity;
    return ok(createAnalysisViewEvidence(input, presentation, projected.value));
};
/** The projection's view of one parent Evidence, with this delivery's subject. */
const analysisViewParentOf = (parent, presentation = parent) => ({
    evidenceId: parent.evidence_id,
    operation: parent.operation,
    predicateType: parent.predicate_type,
    provider: parent.provider,
    analysisProfile: parent.analysis_profile,
    authority: parent.authority,
    environment: parent.environment,
    rawResult: parent.raw_result,
    normalizedResult: immutableJsonSnapshotMember(parent, "normalized_result") ??
        parent.normalized_result,
    // Sealing an Evidence root deep-freezes it; only the root is registered.
    sealedResult: isImmutableJsonSnapshot(parent),
    subject: presentation.subject,
    limitations: parent.limitations,
    parameters: parent.parameters,
    artifact: viewArtifact(presentation),
    evidence: parent,
});
/**
 * The summary an over-budget delivery returns in place of complete Evidence
 * the caller can already reach. It is the same record `detail: "summary"`
 * delivers, so its identity holds wherever a summary is accepted. An
 * operation without a summary view fails here, and the caller keeps
 * delivering its complete Evidence.
 */
export const summarizeOverBudgetEvidence = (evidence) => {
    const view = { kind: "summary" };
    const source = {
        kind: "retained-evidence",
        evidence_id: evidence.evidence_id,
    };
    return projectResolvedAnalysisView({ source, view }, prepareAnalysisViewProjection(view), evidence, evidenceSubjectTarget(evidence.subject));
};
/**
 * Retain complete analysis Evidence in the session, then project its summary
 * with this observation's subject path. Callers page or select the rest through
 * inspect_analysis_view with the view's parent Evidence ID.
 */
export const summarizeRetainedAnalysis = (evidence, retention) => projectRetainedAnalysis(evidence, retention, { kind: "summary" });
/**
 * Parse a retained-delivery operation request, enforce session retention when
 * `detail: "summary"` is selected, run the underlying provider operation, and
 * project the requested view (or summary).
 */
export const executeRetainedSummaryOperation = async (service, operation, schema, rawInput, retention, options) => {
    const parsed = parseAnalysisInput(operation, rawInput, schema, options?.signal);
    if (!parsed.ok)
        return parsed;
    const { detail, view, ...providerInput } = parsed.value;
    if (detail === "summary") {
        const ready = requireAnalysisViewRetention(operation, retention);
        if (!ready.ok)
            return ready;
    }
    const executed = await service.execute(operation, providerInput, options);
    return !executed.ok || detail !== "summary"
        ? executed
        : projectRetainedAnalysis(executed.value, retention, view ?? { kind: "summary" });
};
/** Retain the complete owner observation and deliver one explicitly selected view. */
export const projectRetainedAnalysis = (evidence, retention, view) => {
    const ready = requireAnalysisViewRetention(evidence.operation, retention);
    if (!ready.ok)
        return ready;
    const recorded = ready.value.recordEvidence(evidence);
    if (!recorded.ok)
        return recorded;
    const source = {
        kind: "retained-evidence",
        evidence_id: evidence.evidence_id,
    };
    const retained = resolveEvidenceInput(source, ready.value.evidenceById);
    if (!retained.ok)
        return retained;
    // Duplicate semantic records retain their original ledger metadata. Detail
    // selection changes presentation, not the historical lookup or payload owner.
    const projected = projectResolvedAnalysisView({ source, view }, prepareAnalysisViewProjection(view), retained.value, evidenceSubjectTarget(evidence.subject));
    if (!projected.ok)
        projected.error.retainPartialObservation(source);
    return projected;
};
const resolveAnalysisViewSource = (source, lookup) => {
    if (source.kind === "retained-evidence")
        return resolveEvidenceInput(source, lookup);
    return authenticateEvidence(source.evidence, ["source", "evidence"], {
        source,
    });
};
/** Parse complete Evidence, reporting schema issues under the given request path. */
const authenticateEvidence = (value, path, input) => {
    const parsed = safeParseEvidence(value);
    if (parsed.ok)
        return parsed;
    const cause = parsed.error;
    if (isUnsupportedEvidenceFormat(cause))
        return err(unsupportedEvidenceFormatError(cause));
    return err(analysisInputErrorFromIssues(INSPECT_ANALYSIS_VIEW_OPERATION, cause.issues.map((issue) => ({
        ...issue,
        path: [...path, ...issue.path],
    })), input, { cause }));
};
const createAnalysisViewEvidence = (input, parent, result) => {
    // A view names the target its parent observed (a file or a page URL); a
    // parent that names no target is committed through the view's link.
    const subject = parent.subject.identity.kind === "unknown"
        ? unknownTarget("derived-from-linked-evidence")
        : evidenceSubjectInput(parent.subject);
    const nativeFunctionView = result.kind === "native" ||
        (result.kind === "summary" &&
            result.parent_operation === "analyze_function")
        ? result
        : undefined;
    const nativeObservationView = result.kind === "native-observation" ||
        result.kind === "native-context" ||
        result.kind === "native-instruction-references" ||
        (result.kind === "summary" &&
            isNativeObservationOperation(result.parent_operation));
    return createEvidence(subject, ANALYSIS_VIEW_PROVIDER, {
        predicateType: "rea.analysis-view",
        operation: INSPECT_ANALYSIS_VIEW_OPERATION,
        parameters: {
            parent_evidence_id: parent.evidence_id,
            view: input.view,
        },
        result,
        rawResult: null,
        confidence: 
        // A projection never strengthens its parent: inferred facts stay inferred.
        // Grouping is whole-capture, so any templated group or parameter makes the result inferred;
        // entity types and identity in an extracted state, and the coverage summarizing it, always are.
        parent.confidence === "inferred" ||
            result.kind === "environment-state" ||
            result.kind === "environment-coverage" ||
            ((result.kind === "api-surface" ||
                result.kind === "environment-manifest") &&
                result.templated_groups > 0)
            ? "inferred"
            : "derived",
        authority: parent.authority,
        environment: parent.environment,
        limitations: result.limitations,
        ...((nativeFunctionView !== undefined || nativeObservationView) &&
            parent.relationship_coverage !== null
            ? { relationshipCoverage: parent.relationship_coverage }
            : {}),
        locations: [
            ...(result.artifact != null && result.artifact.path.length > 0
                ? [{ kind: "artifact-path", path: result.artifact.path }]
                : []),
            // Scalar text has no structured function entry; retain the producer's
            // authenticated positions without interpreting the caller's selector.
            ...(parent.operation === "procedure_pseudo_code"
                ? parent.locations.filter((location) => location.kind !== "artifact-path" ||
                    location.path !== result.artifact?.path)
                : []),
            ...(nativeFunctionView !== undefined &&
                nativeFunctionView.procedure_address !== null &&
                nativeFunctionView.procedure_address.length > 0
                ? [
                    {
                        kind: "address",
                        address: nativeFunctionView.procedure_address,
                    },
                ]
                : []),
        ],
        evidenceLinks: [parent.evidence_id],
    }, { immutable: true });
};
/** The artifact a view names: the presented file target and its display path. */
const viewArtifact = (evidence) => {
    const target = evidenceLocalTarget(evidence);
    const display = evidenceSubjectDisplay(evidence);
    return target === undefined || display === undefined
        ? null
        : { path: display.local_path, sha256: target.sha256 };
};
