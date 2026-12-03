import { managedModuleRow } from "./managedModuleIdentity.js";
import { z } from "zod";
import { evidenceInputSchema } from "../evidenceReference.js";
import { getEvidenceInputContract } from "../evidenceInputContract.js";
import { createJavaScriptApplicationGraph, javascriptApplicationGraphSchema, } from "../javascript/javascriptApplicationGraph.js";
import { managedArtifactInspectionSchema, managedMemberInspectionSchema, managedNativeBoundaryInspectionSchema, } from "./managedArtifact.js";
import { digestCanonicalValue } from "../canonicalDigest.js";
import { assessManagedGraphOmissions, managedGraphEvidenceCoverage, managedGraphResultCoverage, } from "./managedApplicationGraphCoverage.js";
import { addArtifactNode, addArtifactIdentityNodes, addBoundaryNodes, addMemberNodes, } from "./managedApplicationGraphNodes.js";
import { addMemberRelations, relationOmissionLimitations, } from "./managedApplicationGraphRelations.js";
import { digestSchema, prefixedDigestSchema } from "../digests.js";
import { readManagedInspectionEvidence } from "./managedInspectionEvidence.js";
import { AnalysisInputError } from "../analysisErrorCore.js";
import { analysisInputErrorFromIssues } from "../inputIssueProjection.js";
import { err, ok } from "../result.js";
import { nonEmptyTextSchema } from "../textSchemas.js";
const evidenceIdSchema = prefixedDigestSchema("ev");
const managedApplicationGraphReferenceShape = z.strictObject({
    managed_artifact: evidenceInputSchema.optional(),
    managed_members: evidenceInputSchema.optional(),
    managed_native_boundaries: evidenceInputSchema.optional(),
});
/** Inline or exact retained Evidence sources for managed application graph projection. */
export const managedApplicationGraphReferenceInputSchema = z
    .union([
    managedApplicationGraphReferenceShape.extend({
        managed_artifact: evidenceInputSchema,
    }),
    managedApplicationGraphReferenceShape.extend({
        managed_members: evidenceInputSchema,
    }),
    managedApplicationGraphReferenceShape.extend({
        managed_native_boundaries: evidenceInputSchema,
    }),
])
    .superRefine((input, context) => {
    const sources = [
        input.managed_artifact,
        input.managed_members,
        input.managed_native_boundaries,
    ].filter((source) => source !== undefined);
    if (sources.length === 0)
        context.addIssue({
            code: "custom",
            message: "Provide at least one managed Evidence source",
        });
    // The derived frame borrows unadmitted payloads. Their owner reports a
    // malformed carrier rather than mistaking its missing ID for duplication.
    if (sources.some((source) => typeof source?.evidence_id !== "string"))
        return;
    const ids = sources.map((source) => source.evidence_id);
    if (new Set(ids).size !== ids.length)
        context.addIssue({
            code: "custom",
            message: "Managed application graph Evidence IDs must be unique",
        });
});
/** Borrow source payloads until the managed owner authenticates each role. */
const managedGraphRequestSchema = getEvidenceInputContract(managedApplicationGraphReferenceInputSchema).frameSchema;
/** Managed-code projection result containing a validated application graph. */
export const managedApplicationGraphResultSchema = z
    .strictObject({
    projection_id: prefixedDigestSchema("magp"),
    root_artifact_sha256: digestSchema,
    source_evidence: z.strictObject({
        managed_artifact_evidence_id: evidenceIdSchema.nullable(),
        managed_members_evidence_id: evidenceIdSchema.nullable(),
        managed_native_boundaries_evidence_id: evidenceIdSchema.nullable(),
    }),
    summary: z.strictObject({
        graph_nodes: z.int().min(0),
        graph_edges: z.int().min(0),
        assemblies: z.int().min(0),
        modules: z.int().min(0),
        types: z.int().min(0),
        methods: z.int().min(0),
        fields: z.int().min(0),
        pinvoke_imports: z.int().min(0),
        native_implementations: z.int().min(0),
        calls: z.int().min(0).describe("calls edges"),
        field_accesses: z.int().min(0).describe("accesses edges"),
    }),
    graph: javascriptApplicationGraphSchema,
    coverage: z.strictObject({
        status: z
            .enum(["complete-within-inputs", "partial", "unknown"])
            .describe("complete-within-inputs when every supplied managed Evidence record is complete and nothing was omitted; unknown when a supplied record is unavailable."),
    }),
    evidence_links: z.array(evidenceIdSchema).min(1).max(3),
    limitations: z.array(nonEmptyTextSchema),
})
    .superRefine((result, context) => {
    const [rootId] = result.graph.root_node_ids;
    const root = result.graph.nodes.find(({ node_id }) => node_id === rootId);
    if (result.graph.root_node_ids.length !== 1 ||
        root?.kind !== "artifact" ||
        root.identity.strategy !== "content-digest" ||
        root.identity.sha256 !== result.root_artifact_sha256)
        context.addIssue({
            code: "custom",
            path: ["root_artifact_sha256"],
            message: "Managed graph root must identify the declared root artifact SHA-256.",
        });
});
/** Build from authenticated sources whose shared identity has been established. */
export const projectManagedGraph = (request) => {
    const { sources: parsed, artifact: artifactIdentity } = request;
    const evidenceLinks = [
        parsed.artifact?.evidence.evidence_id,
        parsed.members?.evidence.evidence_id,
        parsed.boundaries?.evidence.evidence_id,
    ].filter((id) => id !== undefined);
    const state = {
        nodes: [],
        edges: [],
        artifactSha256: artifactIdentity.sha256,
        artifactPath: artifactIdentity.path,
        evidenceLinks,
        typeNodes: new Map(),
        methodNodes: new Map(),
        fieldNodes: new Map(),
    };
    const artifactNode = addArtifactNode(state);
    addArtifactIdentityNodes(state, artifactNode, parsed);
    addMemberNodes(state, artifactNode, parsed);
    addBoundaryNodes(state, artifactNode, parsed);
    const relations = addMemberRelations(state, parsed);
    const omissions = assessManagedGraphOmissions({
        artifact: parsed.artifact?.result ?? null,
        members: parsed.members?.result ?? null,
        boundaries: parsed.boundaries?.result ?? null,
    }, relations);
    const limitations = projectionLimitations(parsed, omissions);
    const graph = createJavaScriptApplicationGraph({
        schema: "JavaScriptApplicationGraph",
        root_node_ids: [artifactNode.node_id],
        nodes: state.nodes,
        edges: state.edges,
        coverage: managedGraphEvidenceCoverage(omissions),
        limitations,
    });
    const withoutId = {
        root_artifact_sha256: state.artifactSha256,
        source_evidence: {
            managed_artifact_evidence_id: parsed.artifact?.evidence.evidence_id ?? null,
            managed_members_evidence_id: parsed.members?.evidence.evidence_id ?? null,
            managed_native_boundaries_evidence_id: parsed.boundaries?.evidence.evidence_id ?? null,
        },
        summary: summarizeManagedGraph(graph),
        graph,
        coverage: managedGraphResultCoverage(omissions),
        evidence_links: evidenceLinks,
        limitations,
    };
    return managedApplicationGraphResultSchema.parse({
        ...withoutId,
        projection_id: `magp_${digestCanonicalValue(withoutId, "Managed application graph")}`,
    });
};
const summarizeManagedGraph = (graph) => {
    let assemblies = 0;
    let modules = 0;
    let types = 0;
    let methods = 0;
    let fields = 0;
    let pinvoke_imports = 0;
    let native_implementations = 0;
    for (const node of graph.nodes) {
        switch (node.kind) {
            case "managed-assembly":
                assemblies += 1;
                break;
            case "managed-module":
                modules += 1;
                break;
            case "managed-type":
                types += 1;
                break;
            case "managed-method":
                methods += 1;
                break;
            case "managed-field":
                fields += 1;
                break;
            case "managed-pinvoke-import":
                pinvoke_imports += 1;
                break;
            case "managed-native-implementation":
                native_implementations += 1;
                break;
            default:
                // The application graph also carries non-managed nodes; they have no managed count.
                break;
        }
    }
    let calls = 0;
    let field_accesses = 0;
    for (const edge of graph.edges) {
        if (edge.relation === "calls")
            calls += 1;
        else if (edge.relation === "accesses")
            field_accesses += 1;
    }
    return {
        graph_nodes: graph.nodes.length,
        graph_edges: graph.edges.length,
        assemblies,
        modules,
        types,
        methods,
        fields,
        pinvoke_imports,
        native_implementations,
        calls,
        field_accesses,
    };
};
/** Authenticate each source once, then establish the shared projection identity. */
export const readManagedGraphProjection = (input) => {
    const frame = managedGraphRequestSchema.safeParse(input);
    if (!frame.success)
        return err(analysisInputErrorFromIssues(OPERATION, frame.error.issues, input, {
            cause: frame.error,
        }));
    const { managed_artifact, managed_members, managed_native_boundaries } = frame.data;
    const artifact = managed_artifact === undefined
        ? ok(null)
        : readManagedInspectionEvidence(managed_artifact, "inspect_managed_artifact", managedArtifactInspectionSchema, { operation: OPERATION, path: ["managed_artifact"] });
    if (!artifact.ok)
        return artifact;
    const members = managed_members === undefined
        ? ok(null)
        : readManagedInspectionEvidence(managed_members, "inspect_managed_members", managedMemberInspectionSchema, { operation: OPERATION, path: ["managed_members"] });
    if (!members.ok)
        return members;
    const boundaries = managed_native_boundaries === undefined
        ? ok(null)
        : readManagedInspectionEvidence(managed_native_boundaries, "inspect_managed_native_boundaries", managedNativeBoundaryInspectionSchema, { operation: OPERATION, path: ["managed_native_boundaries"] });
    if (!boundaries.ok)
        return boundaries;
    const sources = {
        artifact: artifact.value,
        members: members.value,
        boundaries: boundaries.value,
    };
    const identity = chooseArtifact(sources);
    if (identity === undefined) {
        const missing = "Provide at least one managed inspection result.";
        return err(new AnalysisInputError(OPERATION, { userMessage: missing }, [
            { path: [], reason: "invalid_value", message: missing },
        ]));
    }
    const mismatch = artifactMismatch(sources, identity.sha256) ??
        moduleIdentityMismatch(sources);
    if (mismatch !== null)
        return err(new AnalysisInputError(OPERATION, { userMessage: mismatch }, [
            { path: [], reason: "invalid_value", message: mismatch },
        ]));
    return ok({ sources, artifact: identity });
};
const OPERATION = "project_managed_application_graph";
/** The first supplied source's artifact, or `undefined` when none was supplied. */
const chooseArtifact = (parsed) => {
    const result = parsed.artifact?.result ??
        parsed.members?.result ??
        parsed.boundaries?.result;
    return result === undefined
        ? undefined
        : { sha256: result.artifact.sha256, path: result.artifact.path };
};
const artifactMismatch = (parsed, sha256Value) => {
    for (const result of [
        parsed.artifact?.result,
        parsed.members?.result,
        parsed.boundaries?.result,
    ])
        if (result !== undefined && result.artifact.sha256 !== sha256Value)
            return "Managed graph projection inputs must describe the same artifact SHA-256";
    return null;
};
/** Reject contradictory known module identities while leaving null fields unknown. */
const moduleIdentityMismatch = (parsed) => {
    const modules = [parsed.artifact, parsed.members, parsed.boundaries].flatMap((source) => {
        const row = source === null ? null : managedModuleRow(source.result);
        return row === null ? [] : [row];
    });
    const mvidClaims = [
        ...modules.map(({ mvid }) => mvid),
        parsed.members?.result.identity_scope.requires_mvid,
        parsed.boundaries?.result.identity_scope.requires_mvid,
    ]
        .filter((mvid) => mvid !== undefined && mvid !== null)
        .map((mvid) => mvid.toLowerCase());
    if (new Set(mvidClaims).size > 1)
        return "Managed graph inputs report conflicting known module MVIDs or token scopes";
    for (const field of ["name", "generation", "token", "row_offset"]) {
        const values = new Set(modules.map((module) => module[field]).filter((value) => value !== null));
        if (values.size > 1)
            return `Managed graph inputs report conflicting module ${field} values`;
    }
    for (const field of ["enc_id", "enc_base_id"]) {
        const values = new Set(modules
            .map((module) => module[field]?.toLowerCase())
            .filter((value) => value !== undefined));
        if (values.size > 1)
            return `Managed graph inputs report conflicting module ${field} values`;
    }
    return null;
};
const projectionLimitations = (parsed, omissions) => [
    "Managed graph projection preserves static metadata observations only; it does not execute managed code, load assemblies, or map managed tokens to native addresses.",
    ...(parsed.members === null
        ? [
            "Managed member Evidence was not supplied; type, method, and field nodes are absent.",
        ]
        : []),
    ...(parsed.artifact === null
        ? [
            "Managed artifact Evidence was not supplied; assembly identity observations are absent.",
        ]
        : []),
    ...(parsed.boundaries === null
        ? [
            "Managed native-boundary Evidence was not supplied; P/Invoke and native-implementation nodes are absent.",
        ]
        : []),
    ...(omissions.inputStates.includes("partial")
        ? ["At least one supplied managed Evidence record has partial coverage."]
        : []),
    ...(omissions.inputStates.includes("unavailable")
        ? [
            "At least one supplied managed Evidence record is unavailable; what the graph omits is unknown.",
        ]
        : []),
    ...(omissions.selectedTypes === null
        ? []
        : [
            `Managed member Evidence selected only these declaring types: ${omissions.selectedTypes.join(", ")}; type, method, and field nodes of other types are omitted, not absent.`,
        ]),
    ...(omissions.methodRows === undefined
        ? []
        : omissions.methodRows === null
            ? [
                "Managed member Evidence did not record its MethodDef row scope; coverage of methods and their relations outside the supplied observations is unknown.",
            ]
            : [
                `Managed member Evidence examined MethodDef rows at offset ${omissions.methodRows.offset} with count ${omissions.methodRows.count} of ${omissions.methodRows.total} total rows; methods outside that interval and their relations are omitted, not absent.`,
            ]),
    ...(omissions.unscopedTokenRelationships
        ? [
            "Managed boundary tokens were not linked to member nodes because matching module MVID scope was not established.",
        ]
        : []),
    ...relationOmissionLimitations(omissions.relations),
];
