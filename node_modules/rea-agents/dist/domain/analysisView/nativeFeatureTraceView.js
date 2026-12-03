import { analysisViewPageFields } from "./analysisViewPageFields.js";
import { z } from "zod";
import { literalFeatureMatchSchema } from "../native/literalFeatureMatch.js";
import { literalFeatureReferenceSchema, literalFeatureTraceSchema, } from "../native/literalFeatureTrace.js";
import { jsonValueSchema } from "../jsonValue.js";
import { ok } from "../result.js";
import { invalidAnalysisView } from "./analysisViewErrors.js";
import { selectViewRows } from "./selectViewRows.js";
import { createAnalysisViewResultReader, } from "./analysisViewParent.js";
import { assertOwnedView, } from "./analysisViewShape.js";
import { boundedViewLimitations, completeWithinViewCoverage, pageViewCoverage, } from "./analysisViewCoverage.js";
const page = analysisViewPageFields("native-feature-trace");
export const nativeFeatureTraceRequests = {
    matches: z.strictObject({
        ...page,
        collection: z.literal("matches"),
        address: z
            .string()
            .min(1)
            .optional()
            .describe("Select rows with this exact retained address."),
    }),
    references: z.strictObject({
        ...page,
        collection: z.literal("references"),
        source_address: z
            .string()
            .min(1)
            .optional()
            .describe("Select this exact retained source address."),
        target_address: z
            .string()
            .min(1)
            .optional()
            .describe("Select this exact retained target address."),
    }),
    unknowns: z.strictObject({ ...page, collection: z.literal("unknowns") }),
};
export const nativeFeatureTraceViewRequestSchema = z.discriminatedUnion("collection", [
    nativeFeatureTraceRequests.matches,
    nativeFeatureTraceRequests.references,
    nativeFeatureTraceRequests.unknowns,
]);
const row = (value) => z.strictObject({ source_index: z.int().nonnegative(), value });
export const nativeFeatureTraceViewItems = {
    matches: z.strictObject({
        collection: z.literal("matches"),
        rows: z.array(row(literalFeatureMatchSchema)),
    }),
    references: z.strictObject({
        collection: z.literal("references"),
        rows: z.array(row(literalFeatureReferenceSchema)),
    }),
    unknowns: z.strictObject({
        collection: z.literal("unknowns"),
        rows: z.array(row(z.string())),
    }),
};
export const nativeFeatureTraceSummarySchema = z.strictObject({
    query: z.string(),
    search_mode: z.literal("literal"),
    matches: z.int().nonnegative(),
    references: z.int().nonnegative(),
    unknowns: z.int().nonnegative(),
    truncated: z.boolean(),
});
const readTrace = createAnalysisViewResultReader(literalFeatureTraceSchema);
/** Page retained trace rows without collapsing independently resolvable unknowns. */
export const projectNativeFeatureTraceView = (parent, view) => {
    if (view.kind !== "summary" && view.kind !== "native-feature-trace")
        return invalidAnalysisView("Native feature traces support summary and native-feature-trace views.");
    assertOwnedView(view, "summary", "native-feature-trace");
    const parsed = readTrace(parent);
    if (!parsed.ok)
        return parsed;
    const trace = parsed.value;
    const shared = {
        parent_evidence_id: parent.evidenceId,
        parent_operation: "trace_feature",
        parent_digest: parent.evidenceId.slice(3),
        artifact: parent.artifact ?? null,
        source_provider: parent.provider ?? null,
        source_analysis_profile_digest: parent.analysisProfile?.digest ?? null,
        source_parameters: jsonValueSchema.parse(parent.parameters ?? null),
        limitations: boundedViewLimitations(parent),
        unknowns: [
            "Page coverage describes retained trace rows, not completeness of provider discovery. See the retained unknowns and source Evidence for limitations.",
        ],
        summary: {
            query: trace.query,
            search_mode: trace.search_mode,
            matches: trace.matches.length,
            references: trace.references.length,
            unknowns: trace.residual_unknowns.length,
            truncated: trace.truncated,
        },
    };
    if (view.kind === "summary")
        return ok({
            ...shared,
            kind: "summary",
            view,
            coverage: completeWithinViewCoverage(trace.matches.length +
                trace.references.length +
                trace.residual_unknowns.length),
        });
    const select = (values, matches) => {
        if (matches === undefined) {
            const rows = values
                .slice(view.offset, view.offset + view.limit)
                .map((value, index) => ({ source_index: view.offset + index, value }));
            return {
                rows,
                coverage: pageViewCoverage(view.offset, rows.length, values.length),
            };
        }
        const { rows, total } = selectViewRows(values, view, matches, (value, source_index) => ({ source_index, value }));
        return {
            rows,
            coverage: pageViewCoverage(view.offset, rows.length, total),
        };
    };
    switch (view.collection) {
        case "matches": {
            const { rows, coverage } = select(trace.matches, view.address === undefined
                ? undefined
                : (row) => row.address === view.address);
            return ok({
                ...shared,
                kind: "native-feature-trace",
                view: { ...view, collection: "matches" },
                items: { collection: "matches", rows },
                coverage,
            });
        }
        case "references": {
            const { rows, coverage } = select(trace.references, view.source_address === undefined && view.target_address === undefined
                ? undefined
                : (row) => (view.source_address === undefined ||
                    row.source_address === view.source_address) &&
                    (view.target_address === undefined ||
                        row.target_address === view.target_address));
            return ok({
                ...shared,
                kind: "native-feature-trace",
                view: { ...view, collection: "references" },
                items: { collection: "references", rows },
                coverage,
            });
        }
        case "unknowns": {
            const { rows, coverage } = select(trace.residual_unknowns);
            return ok({
                ...shared,
                kind: "native-feature-trace",
                view: { ...view, collection: "unknowns" },
                items: { collection: "unknowns", rows },
                coverage,
            });
        }
    }
};
