import { z } from "zod";
import { err } from "./result.js";
/**
 * Engine state a successful close released without persisting it. A Ghidra
 * checkpoint session whose save another session superseded keeps its Program
 * edits until the next close, which releases them unsaved.
 */
export const discardedCheckpointEditsSchema = z
    .strictObject({
    status: z.literal("discarded"),
    reason: z
        .literal("superseded")
        .describe("Another session published this target's checkpoint first, so the save was refused."),
    directory: z
        .string()
        .min(1)
        .describe("Checkpoint directory whose current generation is unchanged."),
})
    .describe("This session's Program edits were released unsaved; reopen the target and reapply them to the current checkpoint.");
const isCloseOutcome = (observation) => typeof observation === "object" &&
    observation !== null &&
    !("kind" in observation) &&
    ("saved_snapshot" in observation || "checkpoint" in observation);
const factsOfValue = (value) => {
    if (value === null)
        return {};
    const { checkpoint, ...rest } = value;
    return {
        ...("path" in rest ? { saved_snapshot: rest } : {}),
        ...(checkpoint === undefined ? {} : { checkpoint }),
    };
};
const observationOf = (outcome) => {
    if (outcome.ok)
        return factsOfValue(outcome.value);
    const observation = outcome.error.partialObservation;
    if (observation === undefined)
        return {};
    return isCloseOutcome(observation)
        ? observation
        : { cleanup_observation: observation };
};
/**
 * Attach completed close facts to the failure that ends that close. This is
 * the one composition point for them: every owner that turns a released
 * engine or a published snapshot into a failure calls it on its outermost
 * error, with the outcomes it composed, so composing errors cannot drop
 * them. A failed outcome also contributes its producer's own observation.
 * Facts already attached win.
 */
export const retainCloseOutcome = (error, ...sources) => {
    let { saved_snapshot, checkpoint, cleanup_observation } = observationOf(err(error));
    for (const source of sources) {
        if (source === null)
            continue;
        const facts = "ok" in source ? observationOf(source) : source;
        saved_snapshot ??= facts.saved_snapshot;
        checkpoint ??= facts.checkpoint;
        cleanup_observation ??= facts.cleanup_observation;
    }
    if (saved_snapshot === undefined && checkpoint === undefined)
        return error;
    error.partialObservation = Object.freeze({
        ...(saved_snapshot === undefined
            ? {}
            : { saved_snapshot: Object.freeze({ ...saved_snapshot }) }),
        ...(checkpoint === undefined
            ? {}
            : { checkpoint: Object.freeze({ ...checkpoint }) }),
        ...(cleanup_observation === undefined ? {} : { cleanup_observation }),
    });
    return error;
};
/** The engine report among close outcomes; one close releases at most one engine's edits. */
export const engineCloseReportOf = (...outcomes) => {
    for (const outcome of outcomes) {
        const { checkpoint } = observationOf(outcome);
        if (checkpoint !== undefined)
            return { checkpoint };
    }
    return null;
};
