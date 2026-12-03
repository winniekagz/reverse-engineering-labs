import { z } from "zod";
import { jsonValueSchema } from "../jsonValue.js";
/** Project normalized PTY facts without source text used only for audit. */
export const comparableTerminalFrame = (frame) => ({
    sequence: frame.sequence,
    at_ms: frame.at_ms,
    data: frame.data,
});
/** Process-capture observation families shared by live drivers and trace assertions. */
export const processObservationSourceSchema = z.enum([
    "terminal_raw",
    "terminal_rendered",
    "interaction",
    "lifecycle",
    "process",
    "filesystem",
]);
/** Stable raw-record location within one Process Capture observation journal. */
export const processObservationLocationSchema = z.strictObject({
    collection: z.enum([
        "frames",
        "rendered_frames",
        "interaction_events",
        "lifecycle",
        "process_samples",
        "filesystem_checkpoints",
    ]),
    index: z.int().nonnegative(),
    capture_order: z.int().nonnegative(),
});
/** Remove only explicitly declared top-level volatile fields before matching. */
export const comparableProcessObservationPayload = (value, ignoredFields = []) => {
    if (ignoredFields.length === 0 ||
        typeof value !== "object" ||
        value === null ||
        Array.isArray(value))
        return value;
    return Object.fromEntries(Object.entries(value).filter(([name]) => !ignoredFields.includes(name)));
};
const atMilliseconds = (value) => {
    if (typeof value !== "object" || value === null)
        return null;
    if ("at_ms" in value && isSafeMillisecond(value.at_ms))
        return value.at_ms;
    if ("dispatched_at_ms" in value && isSafeMillisecond(value.dispatched_at_ms))
        return value.dispatched_at_ms;
    return null;
};
const isSafeMillisecond = (value) => typeof value === "number" && Number.isSafeInteger(value);
/** Derive the stable capture-local identity for one normalized observation. */
export const processObservationSubject = (source, value) => {
    if (typeof value !== "object" || value === null || Array.isArray(value))
        return null;
    if (source === "process" && "pid" in value && typeof value.pid === "number")
        return `process:${String(value.pid)}`;
    if (source === "filesystem" &&
        "name" in value &&
        typeof value.name === "string")
        return `checkpoint:${value.name}`;
    return null;
};
const projectedRecord = (capture, location) => {
    const projected = (() => {
        switch (location.collection) {
            case "frames": {
                const frame = capture.frames[location.index];
                return {
                    source: "terminal_raw",
                    value: frame === undefined ? undefined : comparableTerminalFrame(frame),
                };
            }
            case "rendered_frames":
                return {
                    source: "terminal_rendered",
                    value: capture.rendered_frames[location.index],
                };
            case "interaction_events":
                return {
                    source: "interaction",
                    value: capture.interaction_events[location.index],
                };
            case "lifecycle":
                return location.index === 0
                    ? {
                        source: "lifecycle",
                        value: { event: "exit", ...capture.exit },
                    }
                    : location.index === 1
                        ? {
                            source: "lifecycle",
                            value: { event: "settlement", ...capture.settlement },
                        }
                        : null;
            case "process_samples":
                return {
                    source: "process",
                    value: capture.process_samples[location.index],
                };
            case "filesystem_checkpoints":
                return {
                    source: "filesystem",
                    value: capture.filesystem_checkpoints[location.index],
                };
        }
    })();
    if (projected === null || projected.value === undefined)
        return null;
    const payload = jsonValueSchema.parse(projected.value);
    return {
        source: projected.source,
        captured_at_ms: atMilliseconds(payload),
        subject_id: processObservationSubject(projected.source, payload),
        payload,
    };
};
/** Project one validated capture-journal reference into the shared observation shape. */
export const projectProcessObservation = (capture, location) => {
    const projected = projectedRecord(capture, location);
    if (projected === null)
        return null;
    return {
        event_id: `obs.${location.collection}.${String(location.index)}`,
        source: projected.source,
        source_sequence: location.index,
        capture_order: location.capture_order,
        captured_at_ms: projected.captured_at_ms,
        subject_id: projected.subject_id,
        location,
        payload: projected.payload,
    };
};
