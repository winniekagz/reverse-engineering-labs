import { CALL_RELATIONSHIP_TRAVERSALS, cleanupStoppedTraversal, readCallRelationships, } from "./CallRelationshipTraversal.js";
import { projectAnalysisError } from "../domain/analysisErrorProjection.js";
import { isAborted, cancelledBy } from "../domain/analysisErrorCore.js";
import { err, ok } from "../domain/result.js";
import { failedWithPartialResult, } from "./EnhancedToolTypes.js";
import { resolveProcedureAddress } from "./ProcedureAddressResolution.js";
import { combineRelationshipDiscovery, withRequiredLimitedDirections, } from "../domain/relationshipCoverage.js";
/** Trace direct caller/callee relationships until the graph is exhausted or the goal is reached. */
export const traceCallPath = async (call, callRelationship, input, signal) => {
    const start = await resolveProcedureAddress(call, input.start, signal);
    if (!start.ok)
        return start;
    let goal;
    if (input.goal !== undefined) {
        const resolved = await resolveProcedureAddress(call, input.goal, signal);
        if (!resolved.ok)
            return resolved;
        goal = resolved.value;
    }
    const resolvedInput = {
        start: start.value,
        ...(goal === undefined ? {} : { goal }),
        direction: input.direction,
        ...(input.max_depth === undefined ? {} : { max_depth: input.max_depth }),
        ...(input.max_nodes === undefined ? {} : { max_nodes: input.max_nodes }),
    };
    if (isAborted(signal))
        return err(cancelledBy("trace_call_path", signal));
    const state = createTraceState(resolvedInput);
    let expandedNodes = 0;
    let depthLimited = false;
    while (state.queueIndex < state.queue.length &&
        state.traversalPath.length === 0) {
        if (isAborted(signal))
            return err(cancelledBy("trace_call_path", signal));
        const address = state.queue[state.queueIndex];
        if (address === undefined)
            break;
        const current = state.visited.get(address);
        if (current === undefined) {
            state.queueIndex += 1;
            continue;
        }
        if (resolvedInput.max_depth !== undefined &&
            current.depth >= resolvedInput.max_depth) {
            depthLimited = true;
            state.queueIndex += 1;
            continue;
        }
        if (resolvedInput.max_nodes !== undefined &&
            expandedNodes >= resolvedInput.max_nodes) {
            const remaining = state.queue.length - state.queueIndex;
            state.discovery = "partial";
            state.residual.add(`Call path traversal stopped at caller-selected max_nodes ${String(resolvedInput.max_nodes)} with ${String(remaining)} queued procedure(s) unexpanded. Raise or omit max_nodes to search further.`);
            break;
        }
        state.queueIndex += 1;
        expandedNodes += 1;
        const expanded = await expandAddress(callRelationship, {
            input: resolvedInput,
            state,
            address,
            current,
            ...(signal === undefined ? {} : { signal }),
        });
        if (!expanded.ok) {
            if (!expanded.error.cleanupIncomplete)
                return expanded;
            state.residual.add(cleanupStoppedTraversal(address, state.queue.length - state.queueIndex));
            return failedWithPartialResult(expanded.error, projectTrace(resolvedInput, state));
        }
        if (expanded.value)
            break;
    }
    if (depthLimited &&
        state.traversalPath.length === 0 &&
        resolvedInput.max_depth !== undefined) {
        state.discovery = "partial";
        state.residual.add(`Call path traversal stopped at caller-selected max_depth ${String(resolvedInput.max_depth)}; deeper call relationships were not expanded. Raise or omit max_depth to search further.`);
    }
    if (isAborted(signal))
        return err(cancelledBy("trace_call_path", signal));
    return ok(projectTrace(resolvedInput, state));
};
const createTraceState = (input) => ({
    visited: new Map([
        [input.start, { address: input.start, depth: 0, parent: undefined }],
    ]),
    queue: [input.start],
    edges: new Map(),
    failures: [],
    residual: new Set(),
    limitations: new Set(),
    relationshipCoverage: new Map(),
    discovery: "complete",
    queueIndex: 0,
    traversalPath: input.goal === input.start ? [input.start] : [],
});
const expandAddress = async (call, expansion) => {
    const { input, state, address, current, signal } = expansion;
    const { relation } = CALL_RELATIONSHIP_TRAVERSALS[input.direction];
    const read = await readCallRelationships(call, input.direction, address, signal);
    if (read.status !== "observed") {
        state.discovery = combineRelationshipDiscovery(state.discovery, null, relation);
    }
    // A provider failure delivered with cancellation remains the selected outcome.
    if (read.status === "stopped" ||
        (read.status === "unavailable" && isAborted(signal)))
        return err(read.error);
    if (isAborted(signal))
        return err(cancelledBy("trace_call_path", signal));
    if (read.status !== "observed") {
        state.failures.push({
            address,
            error: projectAnalysisError(read.error),
        });
        state.residual.add(`Call relationships were ${read.status} for ${address}.`);
        return ok(false);
    }
    const { execution, related } = read;
    for (const limitation of execution.limitations)
        state.limitations.add(limitation);
    const directionFallback = relation === "callers" ? ["callers"] : ["callees"];
    const coverage = execution.relationshipCoverage === undefined
        ? {
            status: "unknown",
            reason: "Provider did not report relationship coverage.",
            limited_directions: [...directionFallback],
        }
        : withRequiredLimitedDirections(execution.relationshipCoverage, [
            ...directionFallback,
        ]);
    state.relationshipCoverage.set(address, coverage);
    state.discovery = combineRelationshipDiscovery(state.discovery, coverage, relation);
    for (const diagnostic of "diagnostics" in coverage &&
        Array.isArray(coverage.diagnostics)
        ? coverage.diagnostics
        : [])
        state.limitations.add(diagnostic);
    if (coverage.status === "partial")
        for (const limitation of coverage.limitations)
            state.residual.add(`Call relationships for ${address} are limited: ${limitation}`);
    else if (coverage.status === "unknown")
        state.residual.add(`Call relationship coverage is unknown for ${address}: ${coverage.reason}`);
    for (const relatedAddress of sortedUniqueAddresses(related)) {
        recordEdge(input, state, {
            address,
            relatedAddress,
            discoveryDepth: current.depth + 1,
        });
        if (state.visited.has(relatedAddress))
            continue;
        const discovered = {
            address: relatedAddress,
            depth: current.depth + 1,
            parent: current,
        };
        state.visited.set(relatedAddress, discovered);
        if (relatedAddress === input.goal) {
            state.traversalPath = reconstructPath(discovered);
            return ok(true);
        }
        state.queue.push(relatedAddress);
    }
    return ok(false);
};
/** Only the selected goal needs a path; each discovered node owns one parent link. */
const reconstructPath = (goal) => {
    const path = [];
    for (let node = goal; node; node = node.parent)
        path.push(node.address);
    return path.reverse();
};
const recordEdge = (input, state, edge) => {
    const sourceAddress = input.direction === "forward" ? edge.address : edge.relatedAddress;
    const targetAddress = input.direction === "forward" ? edge.relatedAddress : edge.address;
    const edgeKey = `${sourceAddress}\u0000${targetAddress}`;
    if (state.edges.has(edgeKey))
        return;
    state.edges.set(edgeKey, {
        source_address: sourceAddress,
        target_address: targetAddress,
        discovery_depth: edge.discoveryDepth,
    });
};
const projectTrace = (input, state) => {
    const observedGoalStatus = input.goal === undefined
        ? "not_requested"
        : state.traversalPath.length > 0
            ? "reached"
            : state.residual.size > 0
                ? "unknown"
                : "not_reached";
    return {
        start: input.start,
        goal: input.goal ?? null,
        direction: input.direction,
        goal_status: observedGoalStatus === "not_reached" && state.discovery !== "complete"
            ? "unknown"
            : observedGoalStatus,
        search_scope: {
            graph: "provider_observed_graph",
            discovery: state.discovery,
            observed_goal_status: observedGoalStatus,
        },
        nodes: [...state.visited.entries()]
            .map(([address, { depth }]) => ({ address, depth }))
            .sort((left, right) => left.depth - right.depth ||
            compareAddress(left.address, right.address)),
        edges: [...state.edges.values()].sort((left, right) => left.discovery_depth - right.discovery_depth ||
            compareAddress(left.source_address, right.source_address) ||
            compareAddress(left.target_address, right.target_address)),
        traversal_path: state.traversalPath,
        failures: state.failures,
        traversal: {
            nodes_visited: state.visited.size,
        },
        relationship_coverage: Object.fromEntries([...state.relationshipCoverage.entries()].sort(([left], [right]) => compareAddress(left, right))),
        truncated: state.residual.size > 0,
        residual_unknowns: [...state.residual],
        limitations: [
            "Direct provider call relationships may omit unresolved indirect calls.",
            ...state.limitations,
        ],
    };
};
const compareAddress = (left, right) => left < right ? -1 : left > right ? 1 : 0;
const sortedUniqueAddresses = (addresses) => [...new Set(addresses)].sort(compareAddress);
