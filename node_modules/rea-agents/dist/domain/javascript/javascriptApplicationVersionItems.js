import { countValues } from "../valueCounts.js";
import { appendToMapList } from "../appendToMapList.js";
import { absenceClaimable, canonicalJson } from "../comparisonSemantics.js";
import { digestCanonicalValue } from "../canonicalDigest.js";
import { compareUnicodeCodePoints } from "../unicodeCodePointOrder.js";
import { evidenceFileTarget } from "../evidence.js";
import { IPC_COVERAGE_LIMITED_PAIRING_BASIS } from "./javascriptApplicationGraphSchemas.js";
import { javaScriptFileOccurrenceSchema } from "./javascriptArtifactFiles.js";
import { applicationEndpointCorrespondence } from "./javascriptApplicationEndpointCorrespondence.js";
/** Classify matched, unmatched, and ambiguous nodes without inventing absence. */
export const classifyJavaScriptApplicationVersions = (matching, context) => {
    const pairByLeft = new Map(matching.pairs.map(({ left, right }) => [
        left.node_id,
        `pair:${left.node_id}:${right.node_id}`,
    ]));
    const pairByRight = new Map(matching.pairs.map(({ left, right }) => [
        right.node_id,
        `pair:${left.node_id}:${right.node_id}`,
    ]));
    const fullContext = {
        leftGraph: context.leftGraph,
        rightGraph: context.rightGraph,
        leftEvidenceId: context.leftEvidenceId,
        rightEvidenceId: context.rightEvidenceId,
        leftNativeEvidenceByDigest: indexNativeEvidence(context.leftNativeEvidence),
        rightNativeEvidenceByDigest: indexNativeEvidence(context.rightNativeEvidence),
        pairByLeft,
        pairByRight,
        leftRelationships: indexRelationships(context.leftGraph),
        rightRelationships: indexRelationships(context.rightGraph),
        leftUnresolvedEndpointKinds: unresolvedEndpointKinds(context.leftGraph),
        rightUnresolvedEndpointKinds: unresolvedEndpointKinds(context.rightGraph),
    };
    const leftItems = matching.unmatchedLeft.map((node) => {
        const candidates = matching.candidatesForLeft.get(node.node_id) ?? [];
        return unmatchedItem({
            left: node,
            candidateRightNodeIds: candidates,
        }, fullContext);
    });
    const rightItems = matching.unmatchedRight.map((node) => {
        const candidates = matching.candidatesForRight.get(node.node_id) ?? [];
        return unmatchedItem({
            right: node,
            candidateLeftNodeIds: candidates,
        }, fullContext);
    });
    return {
        items: [
            ...matching.pairs.map((pair) => matchedItem(pair, fullContext)),
            ...leftItems,
            ...rightItems,
        ].sort((left, right) => compareUnicodeCodePoints(left.item_id, right.item_id)),
    };
};
const matchedItem = (pair, context) => {
    const relationships = compareRelationships(pair, context);
    const sourceAnalysisUncertain = hasUnexaminedSourceFile(pair.left) || hasUnexaminedSourceFile(pair.right);
    const dimensions = changedDimensions(pair, relationships, sourceAnalysisUncertain);
    const complete = graphsComplete(context);
    const ownEvidenceUncertain = ownPresenceUncertain(pair.left) || ownPresenceUncertain(pair.right);
    const endpointTargetUncertain = unresolvedEndpointTarget(pair.left) || unresolvedEndpointTarget(pair.right);
    const observedChange = !ownEvidenceUncertain &&
        (dimensions.includes("content") || dimensions.includes("properties"));
    // Coordinates remain comparison evidence; relocation alone is not a
    // content, property, or relationship change.
    const completeChange = !ownEvidenceUncertain &&
        !sourceAnalysisUncertain &&
        complete &&
        dimensions.some((dimension) => dimension !== "location");
    const status = ownEvidenceUncertain
        ? "unknown"
        : observedChange || completeChange
            ? "changed"
            : complete &&
                !relationships.unresolved &&
                !relationships.coverageLimited &&
                !endpointTargetUncertain &&
                !sourceAnalysisUncertain
                ? "unchanged"
                : "unknown";
    const finalDimensions = ownEvidenceUncertain
        ? []
        : status === "unknown" && (!complete || sourceAnalysisUncertain)
            ? [...dimensions, "coverage"]
            : dimensions;
    const semantic = {
        status,
        node_kind: pair.left.kind,
        left_node_id: pair.left.node_id,
        right_node_id: pair.right.node_id,
        match: matchedMatch(pair),
        dimensions: finalDimensions,
        evidence_links: itemEvidenceLinks(pair.left, pair.right, context),
        limitations: [
            ...new Set([
                ...ownComparisonLimitations(pair.left),
                ...ownComparisonLimitations(pair.right),
            ]),
            ...matchLimitations(pair),
            ...(sourceAnalysisUncertain
                ? [
                    "Source file analysis was not complete on both sides; retained file identity does not establish equality of unexamined facts.",
                ]
                : []),
            ...(status === "unknown" && !complete
                ? [
                    "Incomplete graph coverage prevents a complete node-level conclusion.",
                ]
                : []),
            ...(relationships.unresolved
                ? [
                    "Relationship target identity remains unresolved; equal node kinds do not establish cross-version alignment.",
                ]
                : []),
            ...(relationships.coverageLimited
                ? [
                    "Incomplete source coverage leaves some candidate relationships unconfirmed.",
                ]
                : []),
        ],
    };
    return itemWithId(semantic);
};
const unmatchedItem = (member, context) => {
    const onLeft = member.left !== undefined;
    const node = onLeft ? member.left : member.right;
    const [first, ...rest] = onLeft
        ? member.candidateRightNodeIds
        : member.candidateLeftNodeIds;
    const common = {
        node_kind: node.kind,
        evidence_links: itemEvidenceLinks(member.left, member.right, context),
    };
    if (first !== undefined) {
        const candidates = [first, ...rest];
        const empty = [];
        const ambiguous = {
            status: "ambiguous",
            basis: "none",
            confidence: "unknown",
        };
        return itemWithId({
            ...common,
            status: "unknown",
            ...(onLeft
                ? {
                    left_node_id: node.node_id,
                    right_node_id: null,
                    match: {
                        ...ambiguous,
                        candidate_left_node_ids: empty,
                        candidate_right_node_ids: candidates,
                    },
                }
                : {
                    left_node_id: null,
                    right_node_id: node.node_id,
                    match: {
                        ...ambiguous,
                        candidate_left_node_ids: candidates,
                        candidate_right_node_ids: empty,
                    },
                }),
            dimensions: ["availability"],
            limitations: [
                ...ownComparisonLimitations(node),
                AMBIGUOUS_MATCH_LIMITATION,
            ],
        });
    }
    const dimensions = [
        "availability",
    ];
    let absenceObserved = false;
    let limitation;
    if (!ownPresenceUncertain(node) && !unresolvedEndpointTarget(node)) {
        const endpointGap = oppositeEndpointUncertain(node, onLeft
            ? context.rightUnresolvedEndpointKinds
            : context.leftUnresolvedEndpointKinds);
        if (endpointGap)
            limitation = ENDPOINT_ABSENCE_LIMITATION;
        else if (absenceClaimable((onLeft ? context.rightGraph : context.leftGraph).coverage))
            absenceObserved = true;
        else {
            dimensions.push("coverage");
            limitation = INCOMPLETE_GRAPH_LIMITATION;
        }
    }
    const limitations = ownComparisonLimitations(node);
    if (limitation !== undefined)
        limitations.push(limitation);
    return itemWithId({
        ...common,
        ...(onLeft
            ? {
                status: absenceObserved ? "removed" : "unknown",
                left_node_id: node.node_id,
                right_node_id: null,
            }
            : {
                status: absenceObserved ? "added" : "unknown",
                left_node_id: null,
                right_node_id: node.node_id,
            }),
        match: unmatchedMatch(),
        dimensions,
        limitations,
    });
};
const matchedMatch = (pair) => {
    const candidates = {
        candidate_left_node_ids: [],
        candidate_right_node_ids: [],
    };
    switch (pair.basis) {
        case "exact-node-identity":
        case "exact-content-digest":
        case "exact-module-source-digest":
            return {
                status: "matched",
                basis: pair.basis,
                confidence: "exact",
                ...candidates,
            };
        case "source-map-identity":
            return {
                status: "matched",
                basis: pair.basis,
                confidence: "high",
                ...candidates,
            };
        case "structural-fingerprint":
        case "semantic-key":
            return {
                status: "matched",
                basis: pair.basis,
                confidence: "medium",
                ...candidates,
            };
    }
};
const unmatchedMatch = () => ({
    status: "unmatched",
    basis: "none",
    confidence: "unknown",
    candidate_left_node_ids: [],
    candidate_right_node_ids: [],
});
const AMBIGUOUS_MATCH_LIMITATION = "Multiple nodes share the same permitted match key; no cross-version pair was selected.";
const INCOMPLETE_GRAPH_LIMITATION = "The opposite graph is incomplete, so an unmatched node cannot be classified as added or removed.";
const ENDPOINT_TARGET_LIMITATION = "Endpoint target identity remains unresolved; any matched source site aligns retained syntax, not an established runtime destination.";
const ENDPOINT_ABSENCE_LIMITATION = "An unresolved endpoint of the same kind on the opposite side prevents proving this endpoint target absent.";
const unresolvedEndpointTarget = (node) => node.kind === "endpoint" &&
    applicationEndpointCorrespondence(node).targetResolution !== "exact";
const unresolvedEndpointKinds = (graph) => {
    const kinds = new Set();
    for (const node of graph.nodes) {
        if (node.kind !== "endpoint")
            continue;
        const identity = applicationEndpointCorrespondence(node);
        if (identity.targetResolution !== "exact")
            kinds.add(identity.endpointKind);
    }
    return kinds;
};
const oppositeEndpointUncertain = (node, kinds) => {
    if (node.kind !== "endpoint" || kinds.size === 0)
        return false;
    const { endpointKind } = applicationEndpointCorrespondence(node);
    return endpointKind === null || kinds.has(null) || kinds.has(endpointKind);
};
const ownPresenceUncertain = (node) => node.observations.every(({ evidence }) => evidence.state === "unknown" || evidence.state === "unavailable");
const ownComparisonLimitations = (node) => {
    const limitations = new Set();
    const endpointTargetUncertain = unresolvedEndpointTarget(node);
    if (endpointTargetUncertain)
        limitations.add(ENDPOINT_TARGET_LIMITATION);
    for (const { evidence } of node.observations)
        if (endpointTargetUncertain ||
            evidence.state === "unknown" ||
            evidence.state === "unavailable")
            for (const limitation of evidence.limitations)
                limitations.add(limitation);
    return [...limitations].sort(compareUnicodeCodePoints);
};
const changedDimensions = (pair, relationships, sourceAnalysisUncertain) => {
    const dimensions = [];
    const leftContent = contentIdentity(pair.left);
    const rightContent = contentIdentity(pair.right);
    if (leftContent !== null &&
        rightContent !== null &&
        leftContent !== rightContent)
        dimensions.push("content");
    if (!sameStringList(locationKeys(pair.left), locationKeys(pair.right)))
        dimensions.push("location");
    if (!sameStringList(propertyKeys(pair.left, sourceAnalysisUncertain), propertyKeys(pair.right, sourceAnalysisUncertain)))
        dimensions.push("properties");
    if (relationships.different)
        dimensions.push("relationships");
    return dimensions;
};
const contentIdentity = (node) => {
    if (node.identity.strategy === "content-digest")
        return `content:${node.identity.sha256}`;
    if (node.kind === "javascript-module")
        return stringProperty(node, "source_sha256");
    if (node.kind === "source-module" &&
        node.identity.strategy === "source-map-original")
        return node.identity.source_sha256;
    return null;
};
const sameStringList = (left, right) => {
    if (left.length !== right.length)
        return false;
    for (let index = 0; index < left.length; index += 1)
        if (left[index] !== right[index])
            return false;
    return true;
};
const locationKeys = (node) => node.observations
    .map(({ evidence }) => canonicalJson(evidence.location.available
    ? evidence.location.value
    : evidence.location))
    .sort(compareUnicodeCodePoints);
const SOURCE_FILE_KINDS = new Set([
    "javascript",
    "html",
    "json",
    "package-json",
    "source-map",
]);
const hasUnexaminedSourceFile = (node) => node.observations.some(({ properties: values }) => typeof values.file_kind === "string" &&
    SOURCE_FILE_KINDS.has(values.file_kind) &&
    (values.text_status === "outside-analysis-scope" ||
        values.text_status === "invalid-utf8" ||
        (values.file_kind === "json" &&
            "json_parse_status" in values &&
            values.json_parse_status !== "included") ||
        (values.file_kind === "package-json" &&
            values.package_parse_status !== "included") ||
        (values.file_kind === "javascript" &&
            (("parse_status" in values && values.parse_status === null) ||
                values.parse_status === "failed" ||
                values.parse_status === "skipped" ||
                values.parse_status === "partial"))));
const UNCERTAIN_SOURCE_OMITTED_KEYS = new Set([
    "text_status",
    "parse_status",
    "analysis_coverage",
    "vendor_markers",
    "json_parse_status",
    "package_parse_status",
    "json_top_level_keys",
    "omitted_json_top_level_keys",
]);
const propertyKeys = (node, sourceAnalysisUncertain) => node.observations
    .map(({ label, properties: values, source_map_reference }) => canonicalJson({
    label,
    properties: comparisonPropertyValues(values, sourceAnalysisUncertain),
    source_map_reference,
}))
    .sort(compareUnicodeCodePoints);
const comparisonPropertyValues = (values, sourceAnalysisUncertain) => {
    const comparable = sourceAnalysisUncertain &&
        typeof values.file_kind === "string" &&
        SOURCE_FILE_KINDS.has(values.file_kind)
        ? Object.fromEntries(Object.entries(values).filter(([key]) => !UNCERTAIN_SOURCE_OMITTED_KEYS.has(key)))
        : values;
    const occurrence = javaScriptFileOccurrenceSchema.safeParse(comparable.file_occurrence);
    if (!occurrence.success)
        return comparable;
    // A containing artifact's digest locates this occurrence in one version;
    // sibling changes do not establish a change to this file's own facts.
    // Keep the occurrence's path and content digest comparable, and retain the
    // complete provenance record on the original observation.
    return {
        ...comparable,
        file_occurrence: {
            path: occurrence.data.path,
            sha256: occurrence.data.sha256,
        },
    };
};
const indexRelationships = (graph) => {
    const adjacency = new Map();
    for (const edge of graph.edges) {
        const coverageLimited = edge.properties.pairing_basis === IPC_COVERAGE_LIMITED_PAIRING_BASIS;
        appendToMapList(adjacency, edge.source_node_id, {
            direction: "out",
            relation: edge.relation,
            neighborId: edge.target_node_id,
            coverageLimited,
        });
        if (edge.target_node_id !== edge.source_node_id)
            appendToMapList(adjacency, edge.target_node_id, {
                direction: "in",
                relation: edge.relation,
                neighborId: edge.source_node_id,
                coverageLimited,
            });
    }
    return {
        nodeById: new Map(graph.nodes.map((value) => [value.node_id, value])),
        adjacency,
    };
};
const compareRelationships = (pair, context) => {
    const left = relationshipFacts(pair.left, "left", context);
    const right = relationshipFacts(pair.right, "right", context);
    return {
        different: unexplainedRelationshipDifference(left.paired, right.paired, left.possiblePaired, right.possiblePaired) ||
            unexplainedRelationshipDifference(left.unpairedShape, right.unpairedShape, left.possibleUnpairedShape, right.possibleUnpairedShape),
        unresolved: left.unresolved || right.unresolved,
        coverageLimited: left.coverageLimited || right.coverageLimited,
    };
};
/** A candidate can explain a missing counterpart but cannot prove a change. */
const unexplainedRelationshipDifference = (left, right, leftPossible, rightPossible) => {
    const leftCounts = countValues(left);
    const rightCounts = countValues(right);
    const leftCandidateCounts = countValues(leftPossible);
    const rightCandidateCounts = countValues(rightPossible);
    for (const key of new Set([...leftCounts.keys(), ...rightCounts.keys()])) {
        const difference = (leftCounts.get(key) ?? 0) - (rightCounts.get(key) ?? 0);
        if (difference > (rightCandidateCounts.get(key) ?? 0) ||
            -difference > (leftCandidateCounts.get(key) ?? 0))
            return true;
    }
    return false;
};
const relationshipFacts = (node, side, context) => {
    const { nodeById, adjacency } = side === "left" ? context.leftRelationships : context.rightRelationships;
    const paired = side === "left" ? context.pairByLeft : context.pairByRight;
    const matched = [];
    const unpaired = [];
    const possibleMatched = [];
    const possibleUnpaired = [];
    let coverageLimited = false;
    for (const { direction, relation, neighborId, coverageLimited: candidate, } of adjacency.get(node.node_id) ?? []) {
        const mapped = paired.get(neighborId);
        if (candidate)
            coverageLimited = true;
        if (mapped !== undefined) {
            (candidate ? possibleMatched : matched).push(`${direction}\0${relation}\0${mapped}`);
        }
        else {
            (candidate ? possibleUnpaired : unpaired).push(`${direction}\0${relation}\0${nodeById.get(neighborId)?.kind ?? "unknown"}`);
        }
    }
    return {
        paired: matched,
        unpairedShape: unpaired,
        possiblePaired: possibleMatched,
        possibleUnpairedShape: possibleUnpaired,
        unresolved: unpaired.length > 0 || possibleUnpaired.length > 0,
        coverageLimited,
    };
};
const itemEvidenceLinks = (left, right, context) => [
    ...new Set([
        context.leftEvidenceId,
        context.rightEvidenceId,
        ...nativeLinks(left, context.leftNativeEvidenceByDigest),
        ...nativeLinks(right, context.rightNativeEvidenceByDigest),
    ]),
].sort(compareUnicodeCodePoints);
const nativeLinks = (node, evidenceByDigest) => {
    const identity = node === undefined ? null : contentIdentity(node);
    if (identity === null)
        return [];
    const digest = identity.replace(/^content:/u, "");
    return evidenceByDigest.get(digest) ?? [];
};
const indexNativeEvidence = (evidence) => {
    const evidenceByDigest = new Map();
    for (const record of evidence) {
        const id = record.evidence_id;
        const digest = evidenceFileTarget(record)?.sha256;
        if (digest === undefined)
            continue;
        appendToMapList(evidenceByDigest, digest, id);
    }
    return evidenceByDigest;
};
const matchLimitations = (pair) => [
    ...(pair.basis === "structural-fingerprint"
        ? [
            "Structural fingerprint equality is rename-resistant inference; it is not byte identity or proof of semantic equivalence.",
        ]
        : []),
    ...(pair.basis === "source-map-identity"
        ? [
            "Source-map original names identify a candidate source lineage; changed or unavailable source content remains explicit.",
        ]
        : []),
    ...(pair.basis === "semantic-key"
        ? [
            "Semantic-key pairing is a deterministic inference and is never promoted to exact identity.",
        ]
        : []),
];
const itemWithId = (semantic) => ({
    ...semantic,
    item_id: `javc_item_${digestCanonicalValue(semantic, "Application version item")}`,
});
const stringProperty = (node, key) => {
    const values = [
        ...new Set(node.observations
            .map(({ properties: values }) => values[key])
            .filter((value) => typeof value === "string")),
    ];
    return values.length === 1 ? (values[0] ?? null) : null;
};
const graphsComplete = (context) => absenceClaimable(context.leftGraph.coverage) &&
    absenceClaimable(context.rightGraph.coverage);
