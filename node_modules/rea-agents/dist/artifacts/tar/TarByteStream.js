import { pipeline, Readable } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { createGunzip } from "node:zlib";
import { readFileHandleChunks } from "../../filesystem/readFileHandleChunks.js";
import { readArtifactFileBytes } from "../ArtifactFileRange.js";
import { assertArtifactReadActive } from "../../resources/index.js";
import { ParseFailureError, } from "../../domain/parseFailure.js";
const SCAN_CHUNK_BYTES = 64 * 1024;
/**
 * The gzip carrier's own failure, which ended the decompressed tar stream
 * before the tar archive's end. The walk keeps the members read before it.
 */
export class TarStreamEnded extends ParseFailureError {
    constructor(failure, cause) {
        super(failure, { cause });
        this.name = "TarStreamEnded";
    }
}
/** Positional reads of an uncompressed tar carrier. */
export class PlainTarStream {
    handle;
    size;
    #position = 0;
    constructor(handle, size) {
        this.handle = handle;
        this.size = size;
    }
    get position() {
        return this.#position;
    }
    async read(length, signal) {
        const available = Math.min(length, this.size - this.#position);
        const bytes = await readArtifactFileBytes("tar", this.handle, this.#position, available, this.size, signal);
        this.#position += bytes.length;
        return bytes;
    }
    skip(length) {
        const skipped = Math.min(length, this.size - this.#position);
        this.#position += skipped;
        return Promise.resolve(skipped);
    }
    trailingCarrierNonZero() {
        return Promise.resolve({ offset: this.#position, nonZeroBytes: 0 });
    }
    close() {
        this.#position = this.size;
    }
}
/** RFC 1952 member trailer: CRC32 and ISIZE. */
const GZIP_TRAILER_BYTES = 8;
/**
 * The carrier's bytes, with the final 8 in a write of their own. zlib emits
 * no output for a write that ends in a failed trailer check, so separating
 * the last member's trailer keeps its decompressed data observable.
 */
async function* compressedInput(handle, size) {
    const split = Math.max(0, size - GZIP_TRAILER_BYTES);
    if (split > 0)
        yield* readFileHandleChunks(handle, { start: 0, end: split - 1 });
    if (size > split)
        yield* readFileHandleChunks(handle, { start: split, end: size - 1 });
}
/** Decompressed bytes queued before the inflater is paused. */
const QUEUE_HIGH_WATER_BYTES = 1024 * 1024;
/**
 * The RFC 1952 decompression of a gzip carrier, pulled on demand. Every
 * decompressed byte is charged before it is used, so expansion stays within
 * the caller's plaintext-work allowance.
 *
 * Output is queued from `data` events rather than read through the stream's
 * iterator: zlib can report a damaged trailer in the same input chunk that
 * produced the data, and destroying a paused stream would drop that data.
 * Bytes that arrived before a failure are therefore served first, and the
 * failure follows them. The queue is bounded by pausing the inflater, and
 * every chunk is charged when zlib produces it, before it is queued.
 */
export class GzipTarStream {
    charge;
    #position = 0;
    #pending = Buffer.alloc(0);
    #handle;
    #size;
    #gunzip;
    #output;
    #queue = [];
    #queuedBytes = 0;
    #consumedCarrierBytes = 0;
    #state = "open";
    #wake;
    #closed = false;
    constructor(handle, size, charge) {
        this.charge = charge;
        this.#handle = handle;
        this.#size = size;
        const gunzip = createGunzip();
        this.#gunzip = gunzip;
        this.#output = pipeline(Readable.from(compressedInput(handle, size)), gunzip, 
        // The error event below records the failure for the reader.
        () => undefined);
        this.#output.on("data", (chunk) => {
            if (this.#state !== "open")
                return;
            // Charge expansion as zlib produces it, so bytes queued for an idle
            // reader can never exceed the allowance.
            try {
                this.charge(chunk.length);
            }
            catch (failure) {
                this.#state = { failure };
                this.#output.destroy();
                this.#notify();
                return;
            }
            this.#queue.push(chunk);
            this.#queuedBytes += chunk.length;
            if (this.#queuedBytes > QUEUE_HIGH_WATER_BYTES)
                this.#output.pause();
            this.#notify();
        });
        this.#output.once("end", () => {
            if (this.#state === "open") {
                this.#consumedCarrierBytes = this.#gunzip.bytesWritten;
                this.#state = "ended";
            }
            this.#notify();
        });
        this.#output.once("error", (failure) => {
            if (this.#state === "open")
                this.#state = { failure };
            this.#notify();
        });
    }
    get position() {
        return this.#position;
    }
    async read(length, signal) {
        const parts = [];
        let collected = 0;
        while (collected < length) {
            const chunk = await this.#take(length - collected, signal);
            if (chunk === undefined)
                break;
            parts.push(chunk);
            collected += chunk.length;
        }
        return parts.length === 1 ? parts[0] : Buffer.concat(parts, collected);
    }
    async skip(length, signal) {
        let skipped = 0;
        while (skipped < length) {
            const chunk = await this.#take(length - skipped, signal);
            if (chunk === undefined)
                break;
            skipped += chunk.length;
        }
        return skipped;
    }
    async trailingCarrierNonZero(signal) {
        const offset = this.#consumedCarrierBytes;
        if (offset >= this.#size)
            return { offset, nonZeroBytes: 0 };
        let nonZeroBytes = 0;
        for (let position = offset, chunks = 0; position < this.#size; chunks++) {
            if (chunks % 64 === 63)
                await setImmediate();
            assertArtifactReadActive(signal);
            const chunk = await readArtifactFileBytes("tar", this.#handle, position, Math.min(SCAN_CHUNK_BYTES, this.#size - position), this.#size, signal);
            if (chunk.length === 0)
                break;
            for (const byte of chunk)
                if (byte !== 0)
                    nonZeroBytes++;
            position += chunk.length;
        }
        return { offset, nonZeroBytes };
    }
    close() {
        this.#closed = true;
        this.#pending = Buffer.alloc(0);
        this.#queue.length = 0;
        this.#queuedBytes = 0;
        this.#output.destroy();
        this.#notify();
    }
    #notify() {
        const wake = this.#wake;
        this.#wake = undefined;
        wake?.();
    }
    async #next(signal) {
        for (;;) {
            assertArtifactReadActive(signal);
            const chunk = this.#queue.shift();
            if (chunk !== undefined) {
                this.#queuedBytes -= chunk.length;
                if (this.#queuedBytes <= QUEUE_HIGH_WATER_BYTES / 2)
                    this.#output.resume();
                return chunk;
            }
            if (this.#closed)
                return undefined;
            const state = this.#state;
            if (state === "ended")
                return undefined;
            if (state !== "open") {
                // Report the failure once; later reads see the end of the stream.
                this.#state = "ended";
                throw gzipStreamFailure(state.failure, this.#position);
            }
            this.#output.resume();
            // Cancellation wakes the wait too; the loop then raises it.
            await new Promise((resolve) => {
                const onAbort = () => resolve();
                signal?.addEventListener("abort", onAbort, { once: true });
                this.#wake = () => {
                    signal?.removeEventListener("abort", onAbort);
                    resolve();
                };
            });
        }
    }
    async #take(length, signal) {
        if (this.#pending.length === 0) {
            const next = await this.#next(signal);
            if (next === undefined)
                return undefined;
            this.#pending = next;
        }
        const chunk = this.#pending.subarray(0, length);
        this.#pending = this.#pending.subarray(chunk.length);
        this.#position += chunk.length;
        return chunk;
    }
}
/** A zlib failure is a fact about the carrier; other failures stay primary. */
const gzipStreamFailure = (cause, position) => {
    const code = cause instanceof Error && "code" in cause ? String(cause.code) : undefined;
    if (code === "Z_BUF_ERROR")
        return new TarStreamEnded({
            kind: "truncated",
            format: "gzip",
            detail: `gzip stream ends before its end marker after ${String(position)} decompressed byte(s)`,
        }, cause);
    if (code !== undefined && code.startsWith("Z_"))
        return new TarStreamEnded({
            kind: "malformed",
            format: "gzip",
            detail: `gzip stream is malformed after ${String(position)} decompressed byte(s): ${cause.message}`,
        }, cause);
    return cause;
};
