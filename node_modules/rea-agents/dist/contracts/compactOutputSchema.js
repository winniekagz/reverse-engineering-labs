import { COMPACT_SCHEMA_MAX_DEPTH, inlineWithinBudget, isSchemaObject, jsonValueSchema, pruneSchemaBeyondDepth, reduceToShallowProperties, schemaDepth, serializedBytes, } from "./compactJsonSchema.js";
import { JsonSchemaReferences } from "./jsonSchemaReferences.js";
const OUTPUT_REDUCED_ANNOTATION = "Advertised in reduced form by the compact output schema profile; the server still validates complete canonical results.";
const COMPOSITION_KEYWORDS = ["oneOf", "anyOf", "allOf"];
/** A root union or intersection whose members are schemas, when it has one. */
const compositionKeyword = (schema) => COMPOSITION_KEYWORDS.find((keyword) => {
    const members = schema[keyword];
    return (Array.isArray(members) &&
        members.length > 0 &&
        members.every((member) => isSchemaObject(member)));
});
/**
 * Follow one local `$ref`, the same hop SDK 2.4.0 uses when it decides a
 * typeless union is an object. An unresolved reference stays unknown so the
 * caller can keep a widening fallback.
 */
const resolvedCompositionMember = (member, references) => {
    if (typeof member.$ref !== "string")
        return member;
    const target = references.resolve(references.rootScope, member.$ref);
    return target.kind === "target" && isSchemaObject(target.value)
        ? target.value
        : undefined;
};
/**
 * Shallow-reduce one alternative. Its own root guidance stays; the composition
 * root carries the reduced-form notice once.
 */
const shallowCompositionMember = (member, references) => {
    const resolved = resolvedCompositionMember(member, references);
    if (resolved === undefined)
        return undefined;
    if (resolved.type !== "object" && !isSchemaObject(resolved.properties))
        return jsonValueSchema();
    const reduced = reduceToShallowProperties(resolved, OUTPUT_REDUCED_ANNOTATION, references);
    const own = typeof resolved.description === "string" ? resolved.description : undefined;
    const { description: _description, ...shape } = reduced;
    return own === undefined ? shape : { ...shape, description: own };
};
/**
 * SDK 2.4.0 stamps `type: "object"` on a root that is only a `$ref` union of
 * objects. Reducing that root as a property bag drops the union and advertises
 * an empty object. Keep each alternative's root shape instead. Widened
 * `oneOf` branches can overlap, so they are advertised as `anyOf`; an exact
 * `oneOf` would reject a canonical result that matches more than one widened
 * branch.
 */
const reduceObjectComposition = (schema, keyword, references) => {
    const members = schema[keyword];
    if (!Array.isArray(members))
        return undefined;
    const reduced = [];
    for (const member of members) {
        if (!isSchemaObject(member))
            return undefined;
        const shape = shallowCompositionMember(member, references);
        if (shape === undefined)
            return undefined;
        reduced.push(shape);
    }
    const description = [
        typeof schema.description === "string" ? schema.description : undefined,
        OUTPUT_REDUCED_ANNOTATION,
    ]
        .filter((text) => text !== undefined)
        .join(" ");
    return {
        ...(typeof schema.$schema === "string" ? { $schema: schema.$schema } : {}),
        ...(schema.type === "object" ? { type: "object" } : {}),
        ...(description === "" ? {} : { description }),
        [keyword === "allOf" ? "allOf" : "anyOf"]: reduced,
    };
};
/**
 * Drop the canonical contract's content-bound `$id` and anchors. The compact
 * bytes differ from the canonical schema the identity was derived from, so
 * retaining that identity would misstate what the advertised document is.
 * References are already inlined, so no identity is needed to resolve them.
 */
const withoutContentBoundIdentity = (schema) => {
    const { $id: _id, $anchor: _anchor, ...advertised } = schema;
    return advertised;
};
/**
 * Render an advertised output schema within a per-schema byte budget. The
 * complete validation structure is kept when it fits; otherwise the root
 * property shape and first-level types remain and nested detail is elided.
 * The registered canonical schema still validates every delivered result.
 */
export const compactAdvertisedOutputSchema = (schema, budgetBytes) => {
    const references = new JsonSchemaReferences(schema);
    const inline = inlineWithinBudget(schema, budgetBytes, {
        stripAnnotations: true,
        references,
    });
    if (inline !== undefined && schemaDepth(inline) <= COMPACT_SCHEMA_MAX_DEPTH)
        return {
            schema: withoutContentBoundIdentity(inline),
            presentation: "inline",
        };
    // An inlined schema that only exceeds the depth limit keeps every fitting
    // branch. Pruning returns nothing when widening a child under oneOf or not
    // could reject a valid result.
    if (inline !== undefined) {
        const pruned = pruneSchemaBeyondDepth(inline);
        if (pruned !== undefined &&
            schemaDepth(pruned) <= COMPACT_SCHEMA_MAX_DEPTH &&
            serializedBytes(pruned) <= budgetBytes)
            return {
                schema: withoutContentBoundIdentity(pruned),
                presentation: "inline",
            };
    }
    // SDK 2.4.0 stamps `type: "object"` on a `$ref` union before this projection
    // sees it. That union has no root `properties`; keep each alternative's
    // shape instead of the empty property bag. guided_workflows already
    // declared the same object root.
    const keyword = schema.type === "object" && !isSchemaObject(schema.properties)
        ? compositionKeyword(schema)
        : undefined;
    const composed = keyword === undefined
        ? undefined
        : reduceObjectComposition(schema, keyword, references);
    const composedSchema = composed === undefined ? undefined : withoutContentBoundIdentity(composed);
    if (composedSchema !== undefined &&
        serializedBytes(composedSchema) <= budgetBytes &&
        schemaDepth(composedSchema) <= COMPACT_SCHEMA_MAX_DEPTH)
        return { schema: composedSchema, presentation: "reduced" };
    // Every REA output contract is an object at the root. A non-object root still
    // advertises an accepting shape rather than a projection that could reject
    // valid canonical output.
    const reduced = schema.type === "object" || isSchemaObject(schema.properties)
        ? reduceToShallowProperties(schema, OUTPUT_REDUCED_ANNOTATION, references)
        : jsonValueSchema();
    if (serializedBytes(reduced) <= budgetBytes)
        return {
            schema: withoutContentBoundIdentity(reduced),
            presentation: "reduced",
        };
    // A root description can itself be large; keep the advertisement inside the
    // budget instead of carrying it into a shape with no nested detail left.
    const minimal = reduceToShallowProperties({ type: "object" }, OUTPUT_REDUCED_ANNOTATION);
    return {
        schema: serializedBytes(minimal) <= budgetBytes ? minimal : jsonValueSchema(),
        presentation: "reduced",
    };
};
/** Return the JSON schema clients receive for the selected output presentation. */
export const presentAdvertisedOutputSchema = (schema, compactPresentation) => compactPresentation === undefined
    ? schema
    : compactAdvertisedOutputSchema(schema, compactPresentation.budgetBytes)
        .schema;
