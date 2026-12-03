import { ADVERTISED_INPUT_SCHEMA_MAX_BYTES, hasAdvertisedInputDialectViolation, } from "./advertisedDialect.js";
import { projectToAdvertisedDialect } from "./advertisedDialectProjection.js";
import { COMPACT_SCHEMA_MAX_DEPTH, inlineWithinBudget, isSchemaObject, pruneSchemaBeyondDepth, reduceToShallowProperties, schemaDepth, serializedBytes, } from "./compactJsonSchema.js";
import { JsonSchemaReferences } from "./jsonSchemaReferences.js";
const INPUT_REDUCED_ANNOTATION = "Advertised in reduced form by the compact input schema profile; the server still validates complete canonical inputs.";
// `detail` selects between complete Evidence and a bounded summary. Without
// its guidance, callers default to complete replies that can exceed context.
const retainedRootPropertyDescriptions = ["detail"];
/** Restore the description of root properties whose choice bounds the reply. */
const retainRootPropertyGuidance = (schema, stripped) => {
    if (!isSchemaObject(schema.properties) ||
        !isSchemaObject(stripped.properties))
        return stripped;
    let properties;
    for (const name of retainedRootPropertyDescriptions) {
        const source = schema.properties[name];
        const kept = (properties ?? stripped.properties)[name];
        if (isSchemaObject(source) &&
            isSchemaObject(kept) &&
            typeof source.description === "string") {
            properties ??= { ...stripped.properties };
            properties[name] = { ...kept, description: source.description };
        }
    }
    return properties === undefined ? stripped : { ...stripped, properties };
};
/**
 * Render an advertised input schema within a per-schema byte budget for
 * providers that validate the literal serialized schema size. The complete
 * validation structure is projected into the portable dialect when it fits;
 * otherwise only root properties and their types remain.
 */
export const compactAdvertisedInputSchema = (schema, budgetBytes) => {
    const references = new JsonSchemaReferences(schema);
    const expanded = inlineWithinBudget(schema, budgetBytes, {
        stripAnnotations: true,
        references,
    });
    const inline = expanded === undefined
        ? undefined
        : projectToAdvertisedDialect(retainRootPropertyGuidance(schema, expanded));
    if (inline !== undefined &&
        serializedBytes(inline.schema) <= budgetBytes &&
        schemaDepth(inline.schema) <= COMPACT_SCHEMA_MAX_DEPTH &&
        !hasAdvertisedInputDialectViolation(inline.schema, {
            skipRootBounds: budgetBytes <= ADVERTISED_INPUT_SCHEMA_MAX_BYTES,
        }))
        return { ...inline, presentation: "inline" };
    if (inline !== undefined && serializedBytes(inline.schema) <= budgetBytes) {
        // Only the branches past the depth limit are elided; the rest of the
        // validation structure stays advertised instead of a whole reduction.
        const pruned = pruneSchemaBeyondDepth(inline.schema);
        if (pruned !== undefined &&
            serializedBytes(pruned) <= budgetBytes &&
            schemaDepth(pruned) <= COMPACT_SCHEMA_MAX_DEPTH &&
            !hasAdvertisedInputDialectViolation(pruned, {
                skipRootBounds: budgetBytes <= ADVERTISED_INPUT_SCHEMA_MAX_BYTES,
            }))
            return {
                schema: pruned,
                guidance: inline.guidance,
                presentation: "inline",
            };
    }
    const reduced = projectToAdvertisedDialect(reduceToShallowProperties(schema, INPUT_REDUCED_ANNOTATION, references));
    if (serializedBytes(reduced.schema) <= budgetBytes)
        return { ...reduced, presentation: "reduced" };
    // A future contract with an extreme root-property count still advertises
    // an honest, budget-fitting shape instead of an oversized one.
    return {
        ...projectToAdvertisedDialect(reduceToShallowProperties({ type: "object" }, INPUT_REDUCED_ANNOTATION)),
        presentation: "reduced",
    };
};
// Registration needs the guidance and the SDK later needs the schema; both
// read one projection of the same memoized canonical schema object.
const compacted = new WeakMap();
/** The compact advertised input with its guidance; `advertisedTool.ts` composes the tool. */
export const presentAdvertisedInput = (schema, compactPresentation) => {
    const { budgetBytes } = compactPresentation;
    let byBudget = compacted.get(schema);
    if (byBudget === undefined)
        compacted.set(schema, (byBudget = new Map()));
    let presented = byBudget.get(budgetBytes);
    if (presented === undefined)
        byBudget.set(budgetBytes, (presented = compactAdvertisedInputSchema(schema, budgetBytes)));
    return presented;
};
