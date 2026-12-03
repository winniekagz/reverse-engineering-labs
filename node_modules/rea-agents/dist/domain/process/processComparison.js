import { serializeCanonicalValue } from "../canonicalDigest.js";
import { z } from "zod";
import { processSourceTruncated } from "./processCaptureCoverage.js";
import { comparableProcessObservationPayload, comparableTerminalFrame, } from "./processObservation.js";
import { AnalysisInputError } from "../analysisErrorCore.js";
import { jsonValueSchema } from "../jsonValue.js";
import { processTraceComparisonResultSchema } from "./processTraceEvaluation.js";
import { dimensionsForTraceSources, traceCoversObservedDimension, } from "./processTraceDimensionProjection.js";
import { evaluateProcessTraceComparison, processTraceOutcomesDiffer, } from "./processTraceComparison.js";
const OPERATION = "compare_process_captures";
/**
 * A divergence report names the fields that differed, not a second copy of the
 * observations, so the list is bounded to keep the report readable.
 */
const DIFFERING_FIELD_LIMIT = 8;
/** Comparison classification that never equates incomplete evidence. */
export const comparisonStatusSchema = z.enum([
    "unchanged",
    "added",
    "removed",
    "changed",
    "truncated",
    "unknown",
    "contradiction",
]);
/** Canonical ordered dimensions that contribute to an overall process status. */
export const PROCESS_COMPARISON_DIMENSIONS = [
    "terminal",
    "interaction",
    "exit",
    "filesystem",
    "process",
];
/** Derive the overall comparison status from every process dimension. */
const deriveProcessComparisonStatus = (dimensions) => {
    if (dimensions.includes("truncated"))
        return "truncated";
    if (dimensions.includes("contradiction"))
        return "contradiction";
    if (dimensions.some((status) => ["changed", "added", "removed"].includes(status)))
        return "changed";
    return dimensions.includes("unknown") ? "unknown" : "unchanged";
};
/** Pure normalized comparison between two captures. */
export const processCaptureComparisonSchema = z
    .object({
    status: comparisonStatusSchema,
    terminal: comparisonStatusSchema,
    interaction: comparisonStatusSchema,
    exit: comparisonStatusSchema,
    filesystem: comparisonStatusSchema,
    process: comparisonStatusSchema,
    first_divergence: z.discriminatedUnion("status", [
        z.object({ status: z.literal("none") }),
        z.object({ status: z.literal("unknown"), reason: z.string() }),
        z.object({
            status: z.literal("found"),
            dimension: z.enum(PROCESS_COMPARISON_DIMENSIONS),
            index: z.int().nonnegative(),
            left_at_ms: z.int().nonnegative().nullable(),
            right_at_ms: z.int().nonnegative().nullable(),
            // Absent on records authenticated before the field list existed; the
            // divergence itself is still fully described by `left` and `right`.
            fields: z
                .array(z.string().min(1))
                .max(DIFFERING_FIELD_LIMIT)
                .optional()
                .describe("Sorted names of the fields the selected projection compared and that differ, with array positions as bracketed indices and `$` for a whole observation. Bounded to eight names; `left` and `right` retain the complete observations."),
            left: jsonValueSchema.nullable(),
            right: jsonValueSchema.nullable(),
        }),
    ]),
    trace: processTraceComparisonResultSchema.optional(),
    limitations: z.array(z.string()),
})
    .superRefine((comparison, context) => {
    const expected = deriveProcessComparisonStatus(PROCESS_COMPARISON_DIMENSIONS.map((dimension) => comparison[dimension]));
    if (comparison.status !== expected)
        context.addIssue({
            code: "custom",
            message: "Process comparison status contradicts its dimensions",
            path: ["status"],
            params: { constraint: "status-matches-dimensions" },
        });
});
const rawTerminalObservations = (capture) => capture.frames.map((frame) => ({
    kind: "raw",
    ...comparableTerminalFrame(frame),
}));
const renderedTerminalObservations = (capture) => capture.rendered_frames.map((frame) => ({
    kind: "rendered",
    ...frame,
}));
const terminalObservations = (capture) => [
    ...rawTerminalObservations(capture),
    ...renderedTerminalObservations(capture),
];
const sameJsonValue = (left, right) => {
    const encodedLeft = serializeCanonicalValue(left);
    return (encodedLeft !== undefined && encodedLeft === serializeCanonicalValue(right));
};
const containerEntries = (value) => Array.isArray(value)
    ? value.map((_entry, index) => String(index))
    : value !== null && typeof value === "object"
        ? Object.keys(value)
        : null;
const differingFieldPaths = (left, right) => {
    const output = [];
    const walk = (leftValue, rightValue, path) => {
        if (output.length >= DIFFERING_FIELD_LIMIT)
            return;
        if (sameJsonValue(leftValue, rightValue))
            return;
        const leftKeys = containerEntries(leftValue);
        const rightKeys = containerEntries(rightValue);
        if (leftKeys === null ||
            rightKeys === null ||
            Array.isArray(leftValue) !== Array.isArray(rightValue)) {
            output.push(path.length === 0 ? "$" : path);
            return;
        }
        for (const key of [...new Set([...leftKeys, ...rightKeys])].sort())
            walk(Reflect.get(leftValue, key), Reflect.get(rightValue, key), Array.isArray(leftValue)
                ? `${path}[${key}]`
                : path.length === 0
                    ? key
                    : `${path}.${key}`);
    };
    walk(left, right, "");
    return output.sort();
};
const exitComparisonObservation = (capture, ignoredFields) => comparableProcessObservationPayload({
    ...capture.exit,
    // A trace matches settlement separately before the diagnostic nests it
    // under exit. Apply ignored fields at each record's own top level.
    settlement: comparableProcessObservationPayload(capture.settlement, ignoredFields),
}, ignoredFields);
/** Retained observations for diagnostics and explicit trace matching. */
export const processDimensionObservations = (capture, dimension) => {
    switch (dimension) {
        case "terminal":
            return terminalObservations(capture);
        case "interaction":
            return capture.interaction_events;
        case "exit":
            return [exitComparisonObservation(capture)];
        case "filesystem":
            return capture.filesystem_checkpoints;
        case "process":
            return capture.process_samples;
    }
};
/**
 * Project semantic comparison facts while retaining capture-local timing in
 * the source Evidence and first-divergence diagnostics. Scheduler and observer
 * latency describe when a fact was collected, not a behavioral difference.
 * Callers that need timing assertions can select them explicitly with a trace.
 */
const comparableProcessDimensionObservations = (capture, dimension) => {
    switch (dimension) {
        case "terminal":
            return [
                ...capture.frames.map(({ sequence, data }) => ({
                    kind: "raw",
                    sequence,
                    data,
                })),
                ...capture.rendered_frames.map(({ at_ms: _atMs, ...frame }) => ({
                    kind: "rendered",
                    ...frame,
                })),
            ];
        case "interaction":
            return capture.interaction_events.map(({ dispatched_at_ms: _dispatchedAtMs, ...event }) => event);
        case "exit": {
            const { finalization, ...exit } = capture.exit;
            const { elapsed_ms: _settlementElapsedMs, ...settlement } = capture.settlement;
            return [
                {
                    ...exit,
                    ...(finalization === undefined
                        ? {}
                        : {
                            finalization: {
                                requested_ms: finalization.requested_ms,
                                exit_code: finalization.exit_code,
                                signals: finalization.signals.map(({ sent_at_ms: _sentAtMs, ...signal }) => signal),
                            },
                        }),
                    settlement,
                },
            ];
        }
        case "filesystem":
            return capture.filesystem_checkpoints.map(({ at_ms: _atMs, ...checkpoint }) => checkpoint);
        case "process":
            return capture.process_samples.map(({ at_ms: _atMs, ...sample }) => sample);
    }
};
const classifyCollection = (left, right) => {
    if (sameJsonValue(left, right))
        return "unchanged";
    if (left.length === 0)
        return "added";
    if (right.length === 0)
        return "removed";
    return "changed";
};
const hasUnknown = (capture, scope) => capture.residual_unknowns.some((item) => item.scope === scope);
const hasUnknownFilesystemEffects = (capture) => capture.filesystem_effects.some(({ status }) => status === "unknown") ||
    capture.filesystem_checkpoints.some(({ effects }) => effects.some(({ status }) => status === "unknown"));
/** A repeated path has no single retained state that can prove a difference. */
const indexCheckpointFiles = (files) => {
    const index = new Map();
    for (const file of files)
        index.set(file.path, index.has(file.path) ? null : file);
    return index;
};
/** A missing descendant is evidence only under an observed, fully enumerated root. */
const checkpointProvesAbsence = (capture, checkpoint, path, files) => {
    const colon = path.indexOf(":");
    if (colon < 1)
        return false;
    const root = `${path.slice(0, colon)}:.`;
    const coverage = checkpoint.name === "before"
        ? capture.truncation_details.filesystem_before
        : checkpoint.name === "after_settlement"
            ? capture.truncation_details.filesystem_after
            : undefined;
    if (coverage === undefined ||
        coverage.enumeration_truncated ||
        coverage.unobserved_subtrees === undefined ||
        files.get(root)?.type !== "directory")
        return false;
    return !coverage.unobserved_subtrees.some(({ path: subtree, reason }) => subtree === root
        ? path !== root
        : path.startsWith(`${subtree}/`) ||
            path.startsWith(`${subtree}\\`) ||
            (reason === "observer_owned" && path === subtree));
};
/** Compare observed facts independently of unrelated unknown effects. */
const hasKnownFilesystemDifference = (left, right) => left.filesystem_checkpoints.some((checkpoint) => {
    const peer = right.filesystem_checkpoints.find(({ name }) => name === checkpoint.name);
    if (peer === undefined)
        return false;
    const files = indexCheckpointFiles(checkpoint.files);
    const peers = indexCheckpointFiles(peer.files);
    for (const [path, file] of files) {
        if (file === null)
            continue;
        const other = peers.get(path);
        if (other === undefined) {
            if (checkpointProvesAbsence(right, peer, path, peers))
                return true;
            continue;
        }
        if (other === null)
            continue;
        if (file.type !== other.type ||
            file.mode !== other.mode ||
            file.size !== other.size)
            return true;
        if (file.type === "file" &&
            other.type === "file" &&
            file.sha256 !== null &&
            other.sha256 !== null &&
            file.sha256 !== other.sha256)
            return true;
        if (file.type === "symlink" &&
            other.type === "symlink" &&
            file.symlink_target_hex !== other.symlink_target_hex)
            return true;
    }
    for (const [path, file] of peers)
        if (file !== null &&
            !files.has(path) &&
            checkpointProvesAbsence(left, checkpoint, path, files))
            return true;
    return false;
});
// Interactions record when their outcome was observed as the dispatch time;
// every other timed observation uses at_ms.
const EVENT_TIME_FIELD = {
    terminal: "at_ms",
    interaction: "dispatched_at_ms",
    exit: "at_ms",
    filesystem: "at_ms",
    process: "at_ms",
};
const eventTime = (dimension, value) => {
    if (typeof value !== "object" || value === null)
        return null;
    const time = Reflect.get(value, EVENT_TIME_FIELD[dimension]);
    return typeof time === "number" && Number.isSafeInteger(time) && time >= 0
        ? time
        : null;
};
const firstCollectionDivergence = (dimension, leftComparable, rightComparable, leftObserved, rightObserved) => {
    const length = Math.max(leftComparable.length, rightComparable.length);
    for (let index = 0; index < length; index += 1) {
        const leftComparisonValue = leftComparable[index] ?? null;
        const rightComparisonValue = rightComparable[index] ?? null;
        if (sameJsonValue(leftComparisonValue, rightComparisonValue))
            continue;
        const leftValue = leftObserved[index] ?? null;
        const rightValue = rightObserved[index] ?? null;
        return {
            status: "found",
            dimension,
            index,
            left_at_ms: eventTime(dimension, leftValue),
            right_at_ms: eventTime(dimension, rightValue),
            fields: [
                ...differingFieldPaths(leftComparisonValue, rightComparisonValue),
            ],
            left: jsonValueSchema.parse(leftValue),
            right: jsonValueSchema.parse(rightValue),
        };
    }
    return null;
};
const firstTerminalDivergence = (left, right, timedSources) => {
    const leftRaw = rawTerminalObservations(left);
    const rightRaw = rawTerminalObservations(right);
    const leftRendered = renderedTerminalObservations(left);
    const rightRendered = renderedTerminalObservations(right);
    const semanticRaw = (capture) => capture.frames.map(({ sequence, data }) => ({
        kind: "raw",
        sequence,
        data,
    }));
    const semanticRendered = (capture) => capture.rendered_frames.map(({ at_ms: _atMs, ...frame }) => ({
        kind: "rendered",
        ...frame,
    }));
    const candidate = chooseFirstDivergence([
        firstCollectionDivergence("terminal", timedSources?.has("terminal_raw") === true ? leftRaw : semanticRaw(left), timedSources?.has("terminal_raw") === true
            ? rightRaw
            : semanticRaw(right), leftRaw, rightRaw),
        firstCollectionDivergence("terminal", timedSources?.has("terminal_rendered") === true
            ? leftRendered
            : semanticRendered(left), timedSources?.has("terminal_rendered") === true
            ? rightRendered
            : semanticRendered(right), leftRendered, rightRendered),
    ]);
    return candidate.status === "found" ? candidate : null;
};
const chooseFirstDivergence = (candidates) => {
    const found = candidates.filter((candidate) => candidate !== null);
    return (found.sort((left, right) => {
        const leftTime = Math.min(left.left_at_ms ?? Number.MAX_SAFE_INTEGER, left.right_at_ms ?? Number.MAX_SAFE_INTEGER);
        const rightTime = Math.min(right.left_at_ms ?? Number.MAX_SAFE_INTEGER, right.right_at_ms ?? Number.MAX_SAFE_INTEGER);
        return leftTime - rightTime;
    })[0] ?? { status: "none" });
};
const CAPTURE_LOCAL_TIMING_FIELDS = new Set([
    "at_ms",
    "dispatched_at_ms",
    "elapsed_ms",
    "sent_at_ms",
]);
const includesCaptureLocalTiming = (value) => {
    if (typeof value !== "object" || value === null)
        return false;
    if (Array.isArray(value))
        return value.some(includesCaptureLocalTiming);
    return Object.entries(value).some(([field, nested]) => CAPTURE_LOCAL_TIMING_FIELDS.has(field) ||
        includesCaptureLocalTiming(nested));
};
// Trace validation requires every event from one source to use the same
// ignored fields, regardless of declaration order.
const explicitlyTimedSources = (specification) => new Map(specification?.events.flatMap((event) => {
    const exact = comparableProcessObservationPayload(event.exact, event.ignore_fields);
    return includesCaptureLocalTiming(exact)
        ? [[event.source, event.ignore_fields]]
        : [];
}));
const timedProcessDimensionObservations = (capture, dimension, observed, timedSources) => {
    if (dimension === "exit")
        return [exitComparisonObservation(capture, timedSources.get("lifecycle"))];
    if (dimension !== "interaction")
        return observed;
    const ignoredFields = timedSources.get("interaction");
    return ignoredFields === undefined
        ? observed
        : observed.map((value) => comparableProcessObservationPayload(value, ignoredFields));
};
const assertComparable = (left, right, options) => {
    if (left.manifest.comparison_contract_sha256 !==
        right.manifest.comparison_contract_sha256) {
        const fields = differingContractFields(left.manifest.comparison_contract, right.manifest.comparison_contract);
        throw new AnalysisInputError(OPERATION, undefined, [
            {
                path: ["right"],
                reason: "invalid_value",
                message: `Process captures have incompatible comparison contracts${fields.length === 0 ? "" : `; these scenario fields differ: ${fields.join(", ")}`}. Capture both scenarios with the same values for these fields, then compare them.`,
                expected: fields,
            },
        ]);
    }
    if (options.maxCaptureAgeMs === undefined)
        return;
    const maxCaptureAgeMs = options.maxCaptureAgeMs;
    const now = Date.now();
    const stale = [
        ["left", left],
        ["right", right],
    ].flatMap(([side, { manifest }]) => {
        const age = now - Date.parse(manifest.completed_at);
        return age > maxCaptureAgeMs
            ? [
                `${side} completed at ${manifest.completed_at} (${String(age)} ms ago)`,
            ]
            : [];
    });
    if (stale.length > 0)
        throw new AnalysisInputError(OPERATION, undefined, [
            {
                path: ["max_capture_age_ms"],
                reason: "out_of_range",
                message: `Process capture exceeds max_capture_age_ms ${String(maxCaptureAgeMs)}: ${stale.join("; ")}. Recapture the stale scenario or raise max_capture_age_ms.`,
            },
        ]);
};
/** Name top-level contract fields whose canonical values differ. */
const differingContractFields = (left, right) => [...new Set([...Object.keys(left), ...Object.keys(right)])]
    .filter((field) => !Object.hasOwn(left, field) ||
    !Object.hasOwn(right, field) ||
    serializeCanonicalValue(left[field]) !==
        serializeCanonicalValue(right[field]))
    .sort();
const LOCATION_SOURCES = {
    frames: "terminal_raw",
    rendered_frames: "terminal_rendered",
    interaction_events: "interaction",
    lifecycle: "lifecycle",
    process_samples: "process",
    filesystem_checkpoints: "filesystem",
};
const applyTraceVerdict = (dimensions, specification, evaluation, captures) => {
    const { result: trace, diagnostics } = evaluation;
    const traceShowsDifference = processTraceOutcomesDiffer(trace);
    const traceStatus = trace.verdict === "unknown"
        ? "unknown"
        : trace.verdict === "equivalent" || !traceShowsDifference
            ? "unchanged"
            : "changed";
    const sources = new Set(specification.events.map(({ source }) => source));
    const covered = dimensionsForTraceSources(sources);
    // A different verdict names the failing events and observations; attribute
    // it only to their dimensions; unrelated comparisons keep their own status,
    // including unknown coverage and independently observed additions/removals.
    const diagnosticSources = new Set(diagnostics.flatMap((diagnostic) => [
        ...specification.events
            .filter(({ id }) => diagnostic.event_ids.includes(id))
            .map(({ source }) => source),
        ...diagnostic.locations.map(({ collection }) => LOCATION_SOURCES[collection]),
    ]));
    const attributed = diagnosticSources.size > 0
        ? dimensionsForTraceSources(diagnosticSources)
        : covered;
    const statusFor = (dimension) => {
        const exact = dimensions[dimension];
        if (!covered.has(dimension))
            return exact;
        if (trace.verdict === "nonconforming")
            return exact;
        if (trace.verdict === "different")
            return traceShowsDifference && attributed.has(dimension)
                ? "changed"
                : exact;
        if (dimension === "filesystem" &&
            captures.some(hasUnknownFilesystemEffects))
            return exact;
        if (trace.verdict === "unknown" &&
            ["changed", "added", "removed"].includes(exact))
            return exact;
        return traceCoversObservedDimension(dimension, sources, captures[0], captures[1])
            ? traceStatus
            : exact;
    };
    return {
        terminal: statusFor("terminal"),
        interaction: statusFor("interaction"),
        exit: statusFor("exit"),
        filesystem: statusFor("filesystem"),
        process: statusFor("process"),
    };
};
const compareDimensions = (left, right, sameNormalization) => {
    const classify = (dimension, source) => {
        if (!sameNormalization)
            return "unknown";
        const truncated = processSourceTruncated(left, source) ||
            processSourceTruncated(right, source);
        if (dimension === "filesystem" &&
            (truncated ||
                hasUnknownFilesystemEffects(left) ||
                hasUnknownFilesystemEffects(right))) {
            return hasKnownFilesystemDifference(left, right) ? "changed" : "unknown";
        }
        if (truncated ||
            hasUnknown(left, dimension) ||
            hasUnknown(right, dimension))
            return "unknown";
        return classifyCollection(comparableProcessDimensionObservations(left, dimension), comparableProcessDimensionObservations(right, dimension));
    };
    return {
        terminal: classify("terminal", "terminal_rendered"),
        interaction: classify("interaction", "interaction"),
        exit: hasUnknown(left, "exit") || hasUnknown(right, "exit")
            ? "unknown"
            : sameJsonValue(comparableProcessDimensionObservations(left, "exit"), comparableProcessDimensionObservations(right, "exit"))
                ? "unchanged"
                : "changed",
        filesystem: classify("filesystem", "filesystem"),
        process: classify("process", "process"),
    };
};
/**
 * Compare two process capture observations without treating absence as proof.
 *
 * Observed differences outrank residual unknowns. A capture may therefore be
 * definitively changed in one dimension while completeness remains unknown.
 */
export const compareProcessCaptures = (left, right, options = {}) => {
    assertComparable(left, right, options);
    const sameNormalization = sameJsonValue(left.normalization, right.normalization);
    const exactDimensions = compareDimensions(left, right, sameNormalization);
    const traceEvaluation = options.traceSpecification === undefined
        ? undefined
        : evaluateProcessTraceComparison(left, right, options.traceSpecification);
    const trace = traceEvaluation?.result;
    const dimensions = traceEvaluation === undefined || options.traceSpecification === undefined
        ? exactDimensions
        : applyTraceVerdict(exactDimensions, options.traceSpecification, traceEvaluation, [left, right]);
    const timedSources = explicitlyTimedSources(options.traceSpecification);
    const timedDimensions = dimensionsForTraceSources(new Set(timedSources.keys()));
    const ignoredInteractionFields = timedSources.get("interaction");
    const capturesTruncated = left.truncated || right.truncated;
    const unresolvedFilesystemEffects = !capturesTruncated &&
        (hasUnknownFilesystemEffects(left) || hasUnknownFilesystemEffects(right));
    const divergenceCandidates = PROCESS_COMPARISON_DIMENSIONS.map((dimension) => {
        if (capturesTruncated ||
            unresolvedFilesystemEffects ||
            dimensions[dimension] === "unknown")
            return null;
        const observedLeft = processDimensionObservations(left, dimension);
        const observedRight = processDimensionObservations(right, dimension);
        // A trace may explicitly make retained observer timing part of the
        // question even though the default semantic projection omits it. Keep
        // that candidate alongside semantic changes so an earlier selected
        // timing mismatch is not hidden by a later behavioral difference.
        const timedCandidate = dimensions[dimension] === "changed" && timedDimensions.has(dimension)
            ? dimension === "terminal"
                ? firstTerminalDivergence(left, right, timedSources)
                : firstCollectionDivergence(dimension, timedProcessDimensionObservations(left, dimension, observedLeft, timedSources), timedProcessDimensionObservations(right, dimension, observedRight, timedSources), observedLeft, observedRight)
            : null;
        // The timed interaction projection already includes every semantic
        // field selected by the trace. Use it when the trace ignores fields
        // that a default semantic candidate could otherwise report.
        if (dimension === "interaction" &&
            timedCandidate !== null &&
            trace?.verdict === "different" &&
            ignoredInteractionFields !== undefined &&
            ignoredInteractionFields.length > 0)
            return timedCandidate;
        const semanticCandidate = dimension === "terminal"
            ? firstTerminalDivergence(left, right, null)
            : firstCollectionDivergence(dimension, comparableProcessDimensionObservations(left, dimension), comparableProcessDimensionObservations(right, dimension), observedLeft, observedRight);
        const firstCandidate = chooseFirstDivergence([
            semanticCandidate,
            timedCandidate,
        ]);
        return firstCandidate.status === "found" ? firstCandidate : null;
    });
    const observedFirstDivergence = chooseFirstDivergence(divergenceCandidates.map((candidate) => candidate !== null &&
        trace?.verdict === "equivalent" &&
        dimensions[candidate.dimension] === "unchanged"
        ? null
        : candidate));
    const firstDivergence = capturesTruncated
        ? {
            status: "unknown",
            reason: "Incomplete observations prevent locating the first divergence; unaffected dimensions retain their comparisons.",
        }
        : unresolvedFilesystemEffects
            ? {
                status: "unknown",
                reason: "Unresolved filesystem effects prevent locating the first divergence, even when another change is observed.",
            }
            : trace?.verdict === "equivalent" &&
                deriveProcessComparisonStatus(PROCESS_COMPARISON_DIMENSIONS.map((dimension) => dimensions[dimension])) === "unchanged"
                ? { status: "none" }
                : observedFirstDivergence.status === "found"
                    ? observedFirstDivergence
                    : trace?.verdict === "different" || trace?.verdict === "unknown"
                        ? {
                            status: "unknown",
                            reason: "The declared trace differs or has insufficient journal evidence; per-source observations cannot locate its first cross-source divergence.",
                        }
                        : !sameNormalization ||
                            left.residual_unknowns.length > 0 ||
                            right.residual_unknowns.length > 0
                            ? {
                                status: "unknown",
                                reason: "Residual unknowns prevent proving that no divergence occurred.",
                            }
                            : observedFirstDivergence;
    const observedStatus = deriveProcessComparisonStatus(PROCESS_COMPARISON_DIMENSIONS.map((dimension) => dimensions[dimension]));
    return {
        status: observedStatus,
        ...dimensions,
        first_divergence: firstDivergence,
        ...(trace === undefined ? {} : { trace }),
        limitations: [
            ...left.limitations,
            ...right.limitations,
            ...left.residual_unknowns.map(({ reason }) => reason),
            ...right.residual_unknowns.map(({ reason }) => reason),
            ...(sameNormalization ? [] : ["Capture normalization rules differ."]),
        ],
    };
};
