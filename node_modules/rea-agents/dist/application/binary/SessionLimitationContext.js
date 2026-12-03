import { ok } from "../../domain/result.js";
import { admitInvestigationAuthentication, } from "../investigation/InvestigationRetention.js";
import { withSessionExecutionProvenance, carrySessionExecutionProvenance, sessionExecutionEvidenceMetadata, } from "./SessionEvidenceReuse.js";
import { createEvidence, evidenceEnvelopeForAdmission, } from "../../domain/evidence.js";
import { isRecord } from "../../kernel/isRecord.js";
/** Parameters naming the retained record of a session's shared limitations. */
const SESSION_LIMITATIONS_FACET = { facet: "session-limitations" };
/**
 * The retained record of limitations a provider session shares across calls.
 * Equal facts produce the same record, so its identity names them.
 */
export const sessionLimitationContextEvidence = (execution, sessionLimitations, target, admit) => {
    const observation = {
        operation: "health",
        parameters: SESSION_LIMITATIONS_FACET,
        ...(execution.analysisProfile === undefined
            ? {}
            : { analysisProfile: execution.analysisProfile }),
        result: { limitations: sessionLimitations },
        confidence: "observed",
        limitations: sessionLimitations,
    };
    const envelope = {
        ...evidenceEnvelopeForAdmission(target, execution.provider, observation),
        ...sessionExecutionEvidenceMetadata(execution),
    };
    const admitted = admit === undefined
        ? admitInvestigationAuthentication(envelope, "health", {})
        : admit(envelope, "health", { valueBytes: 0, serializedUtf16Bytes: 0 });
    if (!admitted.ok)
        return admitted;
    return ok(withSessionExecutionProvenance(execution, createEvidence(target, execution.provider, observation, {
        immutable: true,
    })));
};
/** The one limitation that stands in for the session's shared facts. */
export const sessionLimitationReference = (context, count) => `${String(count)} session limitations also apply; they are stated once in linked Evidence ${context.evidence_id}. Read them with get_evidence_bundle detail records.`;
/**
 * Deliver a provider session's shared limitations as the session selects. In
 * `reference` mode the entries are replaced by one reference to a retained
 * record that the result links, so the full text stays reachable and a bundle
 * that follows links stays self-describing. Equal session facts give every
 * result the same record, so a repeated observation keeps its Evidence.
 */
export const deliverSessionLimitations = (execution, target, delivery, admit) => {
    const { sessionLimitations, ...rest } = execution;
    if (sessionLimitations === undefined)
        return ok(execution);
    if (delivery === "inline" || sessionLimitations.length === 0)
        return ok(carrySessionExecutionProvenance(execution, rest));
    const materialized = sessionLimitationContextEvidence(execution, sessionLimitations, target, admit);
    if (!materialized.ok)
        return materialized;
    const context = materialized.value;
    const shared = new Set(sessionLimitations);
    return ok(carrySessionExecutionProvenance(execution, {
        ...rest,
        limitations: [
            ...execution.limitations.filter((entry) => !shared.has(entry)),
            sessionLimitationReference(context, sessionLimitations.length),
        ],
        sourceEvidence: [...(execution.sourceEvidence ?? []), context],
    }));
};
const isSessionLimitationContext = (source) => source.operation === "health" &&
    isRecord(source.parameters) &&
    source.parameters.facet === SESSION_LIMITATIONS_FACET.facet;
/**
 * Restore the full text of session limitations that a result references, from
 * the context record it links. Writers whose output outlives the session, such
 * as a decompile_all directory, use this so their files stay self-describing.
 */
export const inlineLinkedSessionLimitations = (execution) => {
    const contexts = new Map();
    for (const source of execution.sourceEvidence ?? [])
        if (isSessionLimitationContext(source))
            contexts.set(sessionLimitationReference(source, source.limitations.length), source.limitations);
    if (contexts.size === 0)
        return execution;
    return carrySessionExecutionProvenance(execution, {
        ...execution,
        limitations: execution.limitations.flatMap((entry) => contexts.get(entry) ?? [entry]),
    });
};
