import { z } from "zod";
import { cancelledBy, OwnerCancellation } from "../domain/analysisErrorCore.js";
import { HopperRemoteError } from "./HopperErrors.js";
import { err, ok } from "../domain/result.js";
import { extractRequiredRegexLiteral } from "../domain/regexLiteralCandidate.js";
import { nativeSearchInput } from "../domain/native/nativeSearch.js";
import { HopperReplyContractError, } from "./HopperReplyContracts.js";
import { DEFAULT_REGEX_MATCHING_DEADLINE, } from "../config/regexMatchingDeadline.js";
import { DEFAULT_REGEX_WORKER_HEAP_REQUEST, } from "../config/regexWorkerHeapRequest.js";
import { matchRegexValues } from "../process/RegexMatcher.js";
import { analysisClientFailureForOperation } from "../providers/AnalysisClientFailure.js";
const inputSchema = z.strictObject({
    ...nativeSearchInput,
    mode: z.literal("regex"),
});
export class HopperRegexSearch {
    client;
    deadline;
    heapRequest;
    #active = new Map();
    constructor(client, deadline = DEFAULT_REGEX_MATCHING_DEADLINE, heapRequest = DEFAULT_REGEX_WORKER_HEAP_REQUEST) {
        this.client = client;
        this.deadline = deadline;
        this.heapRequest = heapRequest;
    }
    execute(operation, parameters, options) {
        const controller = new AbortController();
        const signal = options?.signal === undefined
            ? controller.signal
            : AbortSignal.any([controller.signal, options.signal]);
        const pending = this.#execute(operation, parameters, {
            ...options,
            signal,
        });
        this.#active.set(controller, pending);
        const remove = () => {
            this.#active.delete(controller);
        };
        void pending.then(remove, remove);
        return pending;
    }
    /** Abort matching workers before their provider session closes. */
    async close() {
        for (const controller of this.#active.keys())
            controller.abort(OwnerCancellation.ownerClosed);
        await Promise.all(this.#active.values());
    }
    async #execute(operation, parameters, options) {
        const input = inputSchema.safeParse(parameters);
        if (!input.success)
            return err(new HopperRemoteError(-32000, `Invalid search arguments: ${input.error.message}`, { diagnosticType: "invalid_request", operation }));
        const inventoryOptions = {
            ...options,
            ...(options.progress === undefined
                ? {}
                : {
                    progress: {
                        report: (update) => options.progress?.report({
                            ...update,
                            completed: update.total === null || update.total === 0
                                ? 0
                                : Math.min(0.5, update.completed / update.total / 2),
                            total: 1,
                        }) ?? Promise.resolve(),
                    },
                }),
        };
        const inventoryArguments = input.data.document === undefined
            ? {}
            : { document: input.data.document };
        const candidateLiteral = extractRequiredRegexLiteral(input.data.pattern, input.data.case_sensitive);
        const inventoryMethod = candidateLiteral !== undefined
            ? operation
            : operation === "search_strings"
                ? "list_strings"
                : "list_procedures";
        const inventoryArgs = candidateLiteral !== undefined
            ? {
                ...inventoryArguments,
                pattern: candidateLiteral,
                mode: "literal",
                case_sensitive: input.data.case_sensitive,
            }
            : inventoryArguments;
        const inventory = await this.client.callTool(inventoryMethod, inventoryArgs, { ...inventoryOptions, operation });
        if (!inventory.ok)
            return err(inventory.error instanceof HopperReplyContractError
                ? inventory.error
                : analysisClientFailureForOperation(inventory.error, "hopper", operation));
        const rows = inventory.value;
        if (options.signal?.aborted)
            return err(cancelledBy(operation, options.signal));
        await options.progress
            ?.report({
            phase: "hopper_regex",
            completed: 0.5,
            total: 1,
            message: "Matching inventory in cancellable regex worker",
        })
            .catch(() => undefined);
        if (options.signal?.aborted)
            return err(cancelledBy(operation, options.signal));
        const matched = await matchRegexValues({
            operation,
            pattern: input.data.pattern,
            caseSensitive: input.data.case_sensitive,
            values: rows.map((item) => item.value),
            signal: options.signal,
            deadline: this.deadline,
            heapRequest: this.heapRequest,
        });
        if (!matched.ok)
            return matched;
        if (options.signal?.aborted)
            return err(cancelledBy(operation, options.signal));
        return ok(matched.value.map((index) => rows[index]));
    }
}
