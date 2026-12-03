import { semanticConsumerMemo } from "./javascriptSemanticConsumer.js";
const matchesByState = semanticConsumerMemo();
/**
 * Queries for one source node, keyed by read site and options. Callers use it
 * only after member-mutation facts are complete; every value-cache or
 * require-delegate invalidation clears it.
 */
export const semanticModuleSourceQueries = (state, node) => {
    let byNode = matchesByState.get(state);
    if (byNode === undefined) {
        byNode = new WeakMap();
        matchesByState.set(state, byNode);
    }
    let queries = byNode.get(node);
    if (queries === undefined) {
        queries = new Map();
        byNode.set(node, queries);
    }
    return queries;
};
/** Forget every retained module-source query of one analysis state. */
export const clearSemanticModuleSourceQueries = (state) => {
    matchesByState.delete(state);
};
