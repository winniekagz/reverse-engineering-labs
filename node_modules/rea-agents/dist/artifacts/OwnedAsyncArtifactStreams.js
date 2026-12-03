import { Readable } from "node:stream";
import { ArtifactReaderFailure, artifactReadCancelledBy, } from "../resources/index.js";
/** Bound concurrent file ranges, gzip inflaters, and UnityFS block buffers per reader. */
const MAX_MEMBER_STREAMS = 4;
/**
 * Stream an iterator's chunks and retire the stream on cancellation, including
 * while backpressure leaves the iterator unread. An outstanding iterator read
 * owns its failure; a successful read observes cancellation before yielding.
 */
export const cancellableArtifactChunks = (chunks, { signal, cancellationFailure, highWaterMark, }) => {
    let pending = false;
    const cancelled = () => cancellationFailure(signal?.reason);
    const tracked = async function* () {
        const iterator = chunks[Symbol.asyncIterator]();
        try {
            while (true) {
                pending = true;
                let next;
                try {
                    next = await iterator.next();
                }
                catch (cause) {
                    if (artifactReadCancelledBy(cause, signal))
                        throw cancelled();
                    throw cause;
                }
                finally {
                    pending = false;
                }
                if (signal?.aborted)
                    throw cancelled();
                if (next.done)
                    return;
                yield next.value;
            }
        }
        finally {
            await iterator.return?.();
        }
    };
    const output = Readable.from(tracked(), {
        objectMode: false,
        ...(highWaterMark === undefined ? {} : { highWaterMark }),
    });
    const onAbort = () => {
        if (!pending && !output.destroyed)
            output.destroy(cancelled());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    output.once("close", () => signal?.removeEventListener("abort", onAbort));
    if (signal?.aborted === true)
        onAbort();
    return output;
};
/** Keeps a reader's member iterators owned through every pending read and stream close. */
export class OwnedAsyncArtifactStreams {
    scope;
    label;
    highWaterMark;
    #streams = new Map();
    constructor(scope, label, highWaterMark) {
        this.scope = scope;
        this.label = label;
        this.highWaterMark = highWaterMark;
    }
    open(signal, readChunks) {
        if (this.#streams.size >= MAX_MEMBER_STREAMS)
            throw new ArtifactReaderFailure("limit", `${this.label} reader already owns four active member streams`, { boundary: "capacity" });
        const controller = new AbortController();
        const chunks = readChunks(controller.signal);
        // Abort the member's reads before the stream retires its iterator.
        const abortChunks = () => controller.abort(signal?.reason);
        signal?.addEventListener("abort", abortChunks, { once: true });
        if (signal?.aborted === true)
            abortChunks();
        const output = cancellableArtifactChunks(chunks, {
            signal,
            cancellationFailure: (reason) => new ArtifactReaderFailure("cancelled", `${this.label} member read cancelled`, { cause: reason }),
            highWaterMark: this.highWaterMark,
        });
        output.on("error", () => undefined);
        this.#streams.set(output, controller);
        const completion = new Promise((resolve) => {
            output.once("close", () => {
                signal?.removeEventListener("abort", abortChunks);
                this.#streams.delete(output);
                resolve();
            });
        });
        void this.scope
            .run(() => completion)
            .catch((cause) => {
            controller.abort(cause);
            output.destroy(cause instanceof Error
                ? cause
                : new Error(`${this.label} stream ownership failed`, { cause }));
        });
        return output;
    }
    close() {
        for (const [stream, controller] of this.#streams) {
            const cause = new ArtifactReaderFailure("unavailable", `${this.label} reader closed`);
            controller.abort(cause);
            stream.destroy(cause);
        }
    }
}
