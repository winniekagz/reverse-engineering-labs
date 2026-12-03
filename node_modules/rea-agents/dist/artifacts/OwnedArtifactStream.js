import { pipeline, Readable, Transform } from "node:stream";
import { ArtifactReaderFailure, artifactReadCancelledBy, } from "../resources/index.js";
const READER_CLOSED = Symbol("Artifact stream reader closed");
/** Close and caller cancellation share one ordering for a reader's member streams. */
export class ArtifactStreamLifecycle {
    label;
    #shutdown = new AbortController();
    constructor(label) {
        this.label = label;
    }
    get closed() {
        return this.#shutdown.signal.aborted;
    }
    close() {
        this.#shutdown.abort(READER_CLOSED);
    }
    member(caller) {
        const signal = caller === undefined
            ? this.#shutdown.signal
            : AbortSignal.any([caller, this.#shutdown.signal]);
        const cancellationFailure = (reason) => reason === READER_CLOSED
            ? new ArtifactReaderFailure("unavailable", `${this.label} reader closed`)
            : new ArtifactReaderFailure("cancelled", `${this.label} read cancelled`, { cause: reason });
        return {
            signal,
            cancellationFailure,
            async verify(check) {
                try {
                    await check(signal);
                }
                catch (cause) {
                    if (signal.reason === READER_CLOSED &&
                        artifactReadCancelledBy(cause, signal))
                        throw cancellationFailure(READER_CLOSED);
                    throw cause;
                }
                if (signal.aborted)
                    throw cancellationFailure(signal.reason);
            },
        };
    }
}
/**
 * Serve a member whose bytes are produced by decoding. A pending read or
 * decode owns its own cancellation failure; once the producer is idle (such
 * as paused on backpressure), caller cancellation destroys the source at once
 * so pipeline and reader.close() retire promptly.
 */
export const decodedArtifactMemberSource = ({ signal, cancellationFailure }, produce) => {
    let readState = "idle";
    const source = Readable.from(produce((state) => {
        readState = state;
    }), { objectMode: false });
    const onAbort = () => {
        if (readState === "idle" && !source.destroyed)
            source.destroy(cancellationFailure(signal.reason));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    source.once("close", () => signal.removeEventListener("abort", onAbort));
    if (signal.aborted)
        onAbort();
    return source;
};
/** Verify the member's byte count and source before stream completion. */
export const checkedArtifactMemberStream = (entry, label, incomplete, verify) => {
    let bytes = 0;
    return new Transform({
        transform(chunk, _encoding, callback) {
            bytes += chunk.length;
            callback(null, chunk);
        },
        flush(callback) {
            if (bytes !== entry.declaredSize) {
                callback(incomplete(`member ended early: ${entry.path}`));
                return;
            }
            void verify().then(() => callback(), (cause) => callback(cause instanceof Error
                ? cause
                : new Error(`${label} read failed`, { cause })));
        },
    });
};
/** Keep the carrier and buffered output owned through production and retirement. */
export const ownArtifactStream = (source, output, { scope, streams, signal, cancellationFailure, label, decode, }) => {
    output.on("error", () => undefined);
    streams?.add(output);
    if (decode !== undefined) {
        decode.on("error", () => undefined);
        streams?.add(decode);
    }
    let producerComplete = false;
    let sourceRetired = false;
    const upstream = decode ?? source;
    const cancelRetiredSourceDecode = () => {
        // Once the source retires its abort listener is gone, while a decoder
        // paused by a slow consumer can still hold undelivered output. It has
        // not ended, so the output's final validation has not started.
        if (decode === undefined ||
            !sourceRetired ||
            signal?.aborted !== true ||
            decode.destroyed ||
            decode.readableEnded)
            return false;
        decode.destroy(cancellationFailure(signal.reason));
        return true;
    };
    const canRetireOnAbort = () => producerComplete ||
        (upstream.readableEnded && !upstream.errored && output.writableLength > 0);
    const onAbort = () => {
        if (cancelRetiredSourceDecode())
            return;
        // Active I/O and validation own failure precedence; cancellation also
        // retires buffered output after production completes or when upstream
        // has ended and output is stalled on readable backpressure before flush.
        if (!canRetireOnAbort() || output.destroyed)
            return;
        output.destroy(cancellationFailure(signal?.reason));
    };
    const onUpstreamEnd = () => {
        if (signal?.aborted)
            onAbort();
    };
    const retired = new Promise((resolve) => {
        output.once("close", () => {
            streams?.delete(output);
            if (decode !== undefined)
                streams?.delete(decode);
            signal?.removeEventListener("abort", onAbort);
            upstream.removeListener("end", onUpstreamEnd);
            resolve();
        });
    });
    if (decode !== undefined)
        source.once("close", () => {
            sourceRetired = true;
            cancelRetiredSourceDecode();
        });
    signal?.addEventListener("abort", onAbort, { once: true });
    upstream.once("end", onUpstreamEnd);
    if (signal?.aborted)
        onAbort();
    output.once("finish", () => {
        // A successful writable finish follows the transform's final validation.
        // Pipeline retirement may follow later while readable bytes remain buffered.
        producerComplete = true;
        if (signal?.aborted)
            onAbort();
    });
    void scope
        .run(async () => {
        await Promise.all([
            new Promise((resolve) => {
                const onPipeline = () => {
                    producerComplete = true;
                    if (signal?.aborted)
                        onAbort();
                    resolve();
                };
                if (decode === undefined)
                    pipeline(source, output, onPipeline);
                else
                    pipeline(source, decode, output, onPipeline);
            }),
            retired,
        ]);
    })
        .catch((cause) => output.destroy(cause instanceof Error
        ? cause
        : new Error(`${label} stream ownership failed`, { cause })));
};
