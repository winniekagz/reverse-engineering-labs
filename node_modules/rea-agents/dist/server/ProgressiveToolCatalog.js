import { AnalysisInputError, AnalysisResourceConstraintError, } from "../domain/analysisErrorCore.js";
import { ownedJsonObjectSchema } from "../domain/jsonValue.js";
import { encodeToolResult } from "./toolResultEncoding.js";
import { DISCOVER_TOOLS, DISCOVERY_REFRESH_GUIDANCE, HOT_TOOL_NAMES, progressiveCatalogIdentity, } from "../contracts/catalog/catalogDiscovery.js";
import { createSearchableCatalogTool, rankCatalogToolMatches, } from "./toolCatalogSearch.js";
const catalogListing = (registered) => {
    const fullDescription = registered.description ?? "";
    return {
        registered,
        description: fullDescription.slice(0, 240),
        fullDescription,
    };
};
/** Per-connection visibility; canonical SDK handles retain validation and authority. */
export class ProgressiveToolCatalog {
    batchChanges;
    delivery;
    identity;
    /** In-scope domain tools; the adapter is never a search result or reset. */
    tools;
    /** Exact names and counts also cover the always-advertised adapter. */
    inventory;
    inputSchemas = new WeakMap();
    constructor(registrations, adapter, identity, batchChanges, delivery) {
        this.batchChanges = batchChanges;
        this.delivery = delivery;
        this.identity = progressiveCatalogIdentity(identity);
        // Disabled family registrations are outside the discoverable scope. Never
        // let discovery re-enable a tool the caller excluded from this server.
        this.tools = new Map([...registrations]
            .filter(([, tool]) => tool.enabled)
            .map(([name, registered]) => [
            name,
            {
                ...catalogListing(registered),
                ...createSearchableCatalogTool(name, registered.description),
            },
        ]));
        this.inventory = new Map([
            ...this.tools,
            [DISCOVER_TOOLS.name, catalogListing(adapter)],
        ]);
        this.reset();
    }
    /** A reused HTTP server starts each new transport with the hot inventory. */
    reset() {
        this.batchChanges(() => {
            for (const [name, { registered }] of this.tools) {
                if (registered.enabled && !HOT_TOOL_NAMES.has(name))
                    registered.disable();
            }
        });
    }
    /** In-scope tools this connection could load through discovery. */
    unloadedTools() {
        const unloaded = new Set();
        for (const [name, { registered }] of this.tools)
            if (!registered.enabled)
                unloaded.add(name);
        return unloaded;
    }
    inputSchemaFor(registered) {
        let schema = this.inputSchemas.get(registered);
        if (schema === undefined) {
            schema = registered.inputSchema?.["~standard"].jsonSchema.input({
                target: "draft-2020-12",
            }) ?? { type: "object" };
            this.inputSchemas.set(registered, schema);
        }
        return schema;
    }
    rankMatches(query) {
        const words = [
            ...new Set((query ?? "").trim().toLowerCase().split(/\s+/u).filter(Boolean)),
        ];
        return rankCatalogToolMatches(this.tools.values(), words, words.length === 0 ? "all" : "any");
    }
    discover(input) {
        const names = input.names === undefined ? undefined : [...new Set(input.names)];
        const unknown = names?.filter((name) => !this.inventory.has(name)) ?? [];
        if (unknown.length > 0)
            return this.delivery().toErrorToolResult(new AnalysisInputError(DISCOVER_TOOLS.name, {
                userMessage: "Unknown or excluded tool names. No tools were loaded.",
                remediationAction: "Search with query to find exact in-scope names.",
                conformsToInputContract: true,
            }, unknown.map((name) => ({
                path: ["names"],
                reason: "invalid_value",
                message: name,
            }))), false);
        const matches = names ?? this.rankMatches(input.query);
        const page = names ?? matches.slice(input.offset, input.offset + input.limit);
        const selected = page.map((name) => ({
            name,
            ...this.inventory.get(name),
        }));
        let loadedCount = 0;
        for (const { registered } of this.inventory.values()) {
            if (registered.enabled)
                loadedCount += 1;
        }
        for (let i = 0; i < selected.length; i++) {
            if (!selected[i].registered.enabled)
                loadedCount += 1;
        }
        const result = {
            profile: "hot-cold",
            inventory_count: this.inventory.size,
            loaded_count: loadedCount,
            total_matches: matches.length,
            next_offset: names === undefined && input.offset + page.length < matches.length
                ? input.offset + page.length
                : null,
            tools: selected.map(({ name, description, fullDescription, registered }) => ({
                name,
                description: names !== undefined ? fullDescription : description,
                input_schema: this.inputSchemaFor(registered),
            })),
            next_step: selected.length === 0
                ? matches.length === 0
                    ? "No matches. Try fewer or different task keywords, or browse without query."
                    : "No remaining matches at this offset. Use offset 0 to restart this query, or select an earlier offset."
                : `Call the returned tool by its original name using input_schema. ${DISCOVERY_REFRESH_GUIDANCE}`,
        };
        // This reply borrows read-only SDK schema projections for synchronous
        // encoding; validate the new reply without copying their complete trees.
        const payload = ownedJsonObjectSchema.parse(result);
        const delivery = this.delivery();
        const encoded = encodeToolResult(payload, delivery.resultBudgetBytes);
        if (!encoded.ok)
            return delivery.toErrorToolResult(new AnalysisResourceConstraintError(DISCOVER_TOOLS.name, "transport", "The discovery page exceeds the reply budget. No tools were loaded.", {
                result_budget_bytes: delivery.resultBudgetBytes,
                response_bytes_at_least: encoded.bytesAtLeast,
                constraint: encoded.constraint,
            }, {
                remediationAction: "Reduce limit or request fewer exact names, then retry.",
            }), false);
        // Visibility changes only after both reply representations fit. A failed
        // page can be retried without silently enabling unreported definitions.
        this.batchChanges(() => {
            for (const { registered } of selected) {
                if (!registered.enabled)
                    registered.enable();
            }
        });
        return {
            content: [{ type: "text", text: encoded.text }],
            structuredContent: payload,
        };
    }
}
