import { z } from "zod";
import { graphqlContractSchema, graphqlTypeSchema, graphqlFieldSchema, graphqlDefinitionSchema, graphqlReferenceSchema, graphqlSpreadSchema, graphqlDiagnosticSchema, } from "../apiContract/graphqlContract.js";
import { graphqlContractViewRequestSchema } from "../apiContract/graphqlContractQuery.js";
import { ok } from "../result.js";
import { ownedView, } from "./analysisViewShape.js";
import { boundedViewLimitations, completeWithinViewCoverage, selectedViewPage, } from "./analysisViewCoverage.js";
import { invalidAnalysisView } from "./analysisViewErrors.js";
import { pickFields, selectViewRows, filterSet } from "./selectViewRows.js";
export const graphqlContractViewContextSchema = graphqlContractSchema.omit({
    types: true,
    fields: true,
    definitions: true,
    references: true,
    fragment_spreads: true,
    diagnostics: true,
    limitations: true,
});
export const graphqlContractViewItemsSchema = z.union([
    z.array(graphqlTypeSchema.partial().required({ type_id: true, source: true })),
    z.array(graphqlFieldSchema
        .partial()
        .required({ field_id: true, owner_type_id: true, source: true })),
    z.array(graphqlDefinitionSchema
        .partial()
        .required({ definition_id: true, source: true })),
    z.array(graphqlReferenceSchema.partial().required({
        reference_id: true,
        definition_id: true,
        source: true,
        state: true,
        reason: true,
    })),
    z.array(graphqlSpreadSchema.partial().required({
        spread_id: true,
        definition_id: true,
        source: true,
        state: true,
    })),
    z.array(graphqlDiagnosticSchema.partial().required({
        diagnostic_id: true,
        source: true,
        source_role: true,
        code: true,
    })),
]);
/** Scan retained facts once; allocate projections only for the selected page. */
const select = (rows, view, filters, columns) => {
    const keys = [
        ...new Set([
            ...(view.fields ?? columns.defaults),
            ...columns.required,
        ]),
    ];
    const activeFilters = Object.entries(filters).filter((entry) => entry[1] !== undefined);
    const matches = activeFilters.length === 0
        ? undefined
        : (row) => {
            for (let i = 0; i < activeFilters.length; i += 1) {
                const [key, selected] = activeFilters[i];
                const value = row[key];
                if (typeof value !== "string" || !selected.has(value))
                    return false;
            }
            return true;
        };
    return selectViewRows(rows, view, matches, (row) => pickFields(row, keys));
};
const referenceColumns = {
    defaults: [
        "field_name",
        "response_key",
        "parent_type_name",
        "schema_field_id",
        "result_type",
        "parent_reference_id",
    ],
    required: ["reference_id", "definition_id", "source", "state", "reason"],
};
const selectRows = (report, view) => {
    switch (view.collection) {
        case "types":
            return select(report.types, view, {
                type_id: filterSet(view.type_ids),
                name: filterSet(view.names),
            }, {
                defaults: ["name", "kind", "extension"],
                required: ["type_id", "source"],
            });
        case "fields":
            return select(report.fields, view, {
                field_id: filterSet(view.field_ids),
                field_key: filterSet(view.field_keys),
                owner_type_name: filterSet(view.owner_type_names),
            }, {
                defaults: ["field_key", "kind", "type_ref"],
                required: ["field_id", "owner_type_id", "source"],
            });
        case "definitions":
            return select(report.definitions, view, {
                definition_id: filterSet(view.definition_ids),
                name: filterSet(view.names),
                kind: filterSet(view.kinds),
            }, {
                defaults: ["name", "kind", "type_condition"],
                required: ["definition_id", "source"],
            });
        case "references":
            return select(report.references, view, {
                reference_id: filterSet(view.reference_ids),
                definition_id: filterSet(view.definition_ids),
                schema_field_id: filterSet(view.schema_field_ids),
                state: filterSet(view.states),
            }, referenceColumns);
        case "fragment-spreads":
            return select(report.fragment_spreads, view, {
                definition_id: filterSet(view.definition_ids),
                name: filterSet(view.names),
                state: filterSet(view.states),
            }, {
                defaults: [
                    "name",
                    "target_definition_id",
                    "matching_definitions",
                    "parent_reference_id",
                ],
                required: ["spread_id", "definition_id", "source", "state"],
            });
        case "diagnostics":
            return select(report.diagnostics, view, {
                code: filterSet(view.codes),
            }, {
                defaults: ["message"],
                required: ["diagnostic_id", "source", "source_role", "code"],
            });
    }
};
/** Source coverage and unknown bindings remain independent of page exhaustion. */
export const projectGraphqlContractView = (parent, admitted, report) => {
    const view = ownedView(admitted, "summary", "graphql-contract");
    if (view === undefined)
        return invalidAnalysisView("GraphQL inventories support summary and graphql-contract pages.");
    const { types: _types, fields: _fields, definitions: _definitions, references: _references, fragment_spreads: _spreads, diagnostics: _diagnostics, limitations, ...context } = report;
    const shared = {
        parent_evidence_id: parent.evidenceId,
        parent_operation: "inspect_api_contract",
        parent_digest: parent.evidenceId.slice(3),
        limitations: boundedViewLimitations(parent, limitations),
        unknowns: context.source_coverage.status === "partial"
            ? [
                "Unresolved bindings, fragment edges or unavailable parsing/model stages limit this inventory; inspect references, fragment-spreads and diagnostics.",
            ]
            : [],
    };
    if (view.kind === "summary")
        return ok({
            ...shared,
            kind: "summary",
            view,
            artifact: {
                path: context.artifact.path,
                sha256: context.artifact.sha256,
            },
            summary: context,
            coverage: completeWithinViewCoverage(1),
        });
    const selected = selectRows(report, view);
    return ok({
        ...shared,
        ...context,
        view,
        ...selectedViewPage(view.offset, selected),
    });
};
