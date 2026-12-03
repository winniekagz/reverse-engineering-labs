import { appendToMapList } from "../appendToMapList.js";
import { isImmutableJsonSnapshot } from "../immutableJson.js";
import { compareUnicodeCodePoints } from "../unicodeCodePointOrder.js";
const featureGraphIndexes = new WeakMap();
/** Return a cached structural index when `graph` is an authenticated immutable snapshot. */
export const getFeatureGraphIndex = (graph) => {
    if (!isImmutableJsonSnapshot(graph))
        return undefined;
    let index = featureGraphIndexes.get(graph);
    if (index === undefined) {
        index = buildFeatureGraphIndex(graph);
        featureGraphIndexes.set(graph, index);
    }
    return index;
};
const buildFeatureGraphIndex = (graph) => {
    const nodesById = new Map();
    const nodesByKind = new Map();
    for (const node of graph.nodes) {
        nodesById.set(node.node_id, node);
        appendToMapList(nodesByKind, node.kind, node);
    }
    const adjacencyCache = {};
    return {
        nodesById,
        nodesByKind,
        adjacency(direction) {
            let cached = adjacencyCache[direction];
            if (cached === undefined) {
                cached = buildFeatureAdjacency(graph.edges, direction);
                adjacencyCache[direction] = cached;
            }
            return cached;
        },
    };
};
/** Build deterministic sorted adjacency lists for one traversal direction. */
export const buildFeatureAdjacency = (edges, direction) => {
    const adjacency = new Map();
    for (const edge of edges) {
        if (direction !== "incoming")
            appendToMapList(adjacency, edge.source_node_id, {
                edge,
                nextNodeId: edge.target_node_id,
                ascends: false,
            });
        if (direction !== "outgoing")
            appendToMapList(adjacency, edge.target_node_id, {
                edge,
                nextNodeId: edge.source_node_id,
                ascends: direction === "both" && edge.relation === "contains",
            });
    }
    for (const entries of adjacency.values())
        if (entries.length > 1)
            entries.sort((left, right) => compareUnicodeCodePoints(left.edge.edge_id, right.edge.edge_id) ||
                compareUnicodeCodePoints(left.nextNodeId, right.nextNodeId));
    return adjacency;
};
