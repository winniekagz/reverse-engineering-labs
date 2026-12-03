import { admitBridgeRequestLimit, bridgeRequestOversizeError, } from "../config/bridgeMaxRequestBytes.js";
import { admitBridgeReplyLimit, DEFAULT_BRIDGE_MAX_REPLY, } from "../config/bridgeMaxReplyBytes.js";
import { jsonValueByteLength } from "../domain/jsonValueByteLength.js";
import { err, ok } from "../domain/result.js";
/** Owns the socket write and pending-reply lifecycle for one bridge session. */
export class GhidraWire {
    #options;
    #replyLimit = DEFAULT_BRIDGE_MAX_REPLY;
    /** Reply ceilings of written requests whose replies have not settled. */
    #inFlightReplyLimits = new Map();
    #sessionLimits;
    constructor(options) {
        this.#options = options;
    }
    /**
     * The ceiling for the next reply line. The stream measures a line before it
     * can read the reply's id, so while requests overlap (a shutdown written
     * beside an active request) the largest in-flight ceiling applies. With
     * none in flight it is the ceiling of the request last written.
     */
    replyLimit() {
        let selected;
        for (const limit of this.#inFlightReplyLimits.values())
            if (selected === undefined || limit.maximumBytes > selected.maximumBytes)
                selected = limit;
        return selected ?? this.#replyLimit;
    }
    /**
     * Copy the effective request and reply ceilings in the admitting caller's
     * context. A malformed launch seed no override covers is an admission
     * refusal carrying its `ConfigurationError`.
     */
    admitLimits() {
        const requestLimit = admitBridgeRequestLimit(this.#options.bridgeMaxRequestBytes);
        if (!requestLimit.ok)
            return err(this.#refused(requestLimit.error));
        const replyLimit = admitBridgeReplyLimit(this.#options.bridgeMaxReplyBytes);
        if (!replyLimit.ok)
            return err(this.#refused(replyLimit.error));
        return ok({
            requestLimit: requestLimit.value,
            replyLimit: replyLimit.value,
        });
    }
    /**
     * Admit the ceilings a session starts with and keep them for its cleanup.
     * Cleanup must not depend on the current settings: an override reset after
     * startup can expose a malformed launch seed, and refusing the checkpoint or
     * shutdown request then would leave the JVM and its files behind.
     */
    admitSessionLimits() {
        const limits = this.admitLimits();
        if (limits.ok)
            this.#sessionLimits = limits.value;
        return limits;
    }
    /** Ceilings admitted when the current session started, for its cleanup. */
    sessionLimits() {
        return this.#sessionLimits;
    }
    #refused(cause) {
        return this.#options.failure("admission", cause.message, cause, {
            configurationFailure: cause,
        });
    }
    /** Write one authenticated request and return its correlated reply. */
    async request(method, params, options) {
        const socket = this.#options.getSocket();
        const token = this.#options.getToken();
        if (socket === undefined || socket.destroyed || token === undefined)
            return err(this.#options.failure("process", "Ghidra bridge is unavailable"));
        if (options.signal?.aborted === true)
            return err(this.#cancelled(options.signal));
        const id = this.#options.nextId();
        if (options.timeoutMs !== undefined && options.timeoutMs <= 0)
            return err(this.#options.failure("timeout", "Ghidra request deadline elapsed", undefined, { timeoutMs: options.timeoutMs }));
        const timeoutMs = options.timeoutMs;
        const limits = options.limits === undefined ? this.admitLimits() : ok(options.limits);
        if (!limits.ok)
            return limits;
        const { requestLimit, replyLimit } = limits.value;
        const payloadValue = {
            id,
            token,
            method,
            params: method === "list_procedures" &&
                params !== null &&
                typeof params === "object" &&
                !Array.isArray(params) &&
                params.export_body_metadata === true
                ? {
                    ...params,
                    export_body_metadata: replyLimit.maximumBytes,
                }
                : params,
            ...(options.decompileTimeoutSeconds === undefined
                ? {}
                : { decompile_timeout_seconds: options.decompileTimeoutSeconds }),
            ...(options.valueFlowLimits === undefined
                ? {}
                : { value_flow_limits: options.valueFlowLimits }),
            ...(options.decompileMaxPayloadMiB === undefined
                ? {}
                : { decompile_max_payload_mib: options.decompileMaxPayloadMiB }),
            ...(options.decompileReadAhead === undefined
                ? {}
                : { decompile_read_ahead: [...options.decompileReadAhead] }),
        };
        const payloadBytes = jsonValueByteLength(payloadValue, requestLimit.maximumBytes);
        // Refuse before registering the operation and before any socket write, so
        // an oversized request never reaches the bridge or occupies a pending key.
        if (payloadBytes > requestLimit.maximumBytes) {
            const oversize = bridgeRequestOversizeError(method, requestLimit, { bytesAtLeast: payloadBytes }, "Ghidra");
            return err(this.#options.failure("admission", oversize.message, oversize));
        }
        const payload = JSON.stringify(payloadValue);
        // Ownership of background work moves only with a frame that passed
        // admission. An oversized hint never reaches the socket and must not
        // replace the previous owner.
        options.onAdmitted?.();
        // Only the request being written owns the next reply's ceiling; a
        // refused or still-queued request never changes it.
        this.#replyLimit = replyLimit;
        this.#inFlightReplyLimits.set(id, replyLimit);
        const response = this.#options.pending.wait(id, {
            ...(timeoutMs === undefined
                ? {}
                : {
                    timeoutMs,
                    timeoutValue: () => err(this.#options.failure("timeout", "Ghidra bridge request timed out", undefined, { timeoutMs })),
                }),
            ...(options.signal === undefined ? {} : { signal: options.signal }),
            cancelledValue: () => err(this.#cancelled(options.signal)),
        });
        // A cancel is a request frame with its own id and no reply: the reply of
        // the request it names is the acknowledgement.
        const onInterrupt = () => {
            if (!this.#options.pending.has(id) || socket.destroyed)
                return;
            socket.write(`${JSON.stringify({
                id: this.#options.nextId(),
                token,
                method: "cancel",
                params: { request_id: id },
            })}\n`);
        };
        options.interrupt?.addEventListener("abort", onInterrupt, { once: true });
        socket.write(`${payload}\n`, (cause) => {
            if (cause !== undefined && cause !== null)
                this.#options.pending.settle(id, err(this.#options.failure("process", "Ghidra bridge write failed", cause)));
        });
        const result = await response.finally(() => {
            options.interrupt?.removeEventListener("abort", onInterrupt);
            this.#inFlightReplyLimits.delete(id);
        });
        this.#options.logger[result.ok ? "debug" : "warn"]({ method, status: result.ok ? "ok" : "error" }, "Ghidra bridge request completed");
        return result;
    }
    /**
     * Stop read-ahead workers without waiting for the Program request ahead of
     * them. Like cancel, this frame has no reply.
     */
    abandonReadAhead() {
        const socket = this.#options.getSocket();
        const token = this.#options.getToken();
        if (socket === undefined || socket.destroyed || token === undefined)
            return;
        socket.write(`${JSON.stringify({
            id: this.#options.nextId(),
            token,
            method: "abandon_decompile_read_ahead",
            params: {},
        })}\n`);
    }
    #cancelled(signal) {
        return this.#options.failure("cancelled", "Ghidra request was cancelled", signal?.reason, signal === undefined ? {} : { cancellation: { reason: signal.reason } });
    }
}
