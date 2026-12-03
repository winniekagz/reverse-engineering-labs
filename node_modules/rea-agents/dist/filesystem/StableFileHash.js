import { createHash } from "node:crypto";
import { withOwnedRegularFile, RegularFileCancelled, RegularFileCleanupFailure, } from "./OwnedRegularFile.js";
import { RegularFileChangedError, RegularFileOperationCancelled, assertRegularFileActive, assertStableRegularFileIdentity, regularFileState, } from "./RegularFile.js";
import { errorMessage } from "../kernel/errorMessage.js";
const STABLE_FILE_PREFIX_BYTES = 2;
/** Physical hash admission/read failure with no outstanding descriptor cleanup. */
export class StableFileHashFailure extends Error {
    path;
    cause;
    _tag = "StableFileHashFailure";
    constructor(path, cause) {
        super(`Could not hash ${path}: ${errorMessage(cause)}`, { cause });
        this.path = path;
        this.cause = cause;
        this.name = this._tag;
    }
}
/** Read the producing boundary's physical failure without guessing from signal state. */
export const stableFileHashCause = (cause) => cause instanceof StableFileHashFailure ? cause.cause : cause;
/** Hash one regular file from its admitted descriptor and verify its path state. */
export const hashStableFile = async (path, options) => {
    return await readStableFile(path, options, "digest");
};
/** Hash a stable file and capture exactly its first two bytes from that read. */
export const observeStableFile = (path, options) => readStableFile(path, options, "prefix");
/** Hash and retain the identity of the same verified opened descriptor. */
export const observeStableFileIdentity = (path, options) => readStableFile(path, options, "identity");
async function readStableFile(path, options, mode) {
    try {
        return await withOwnedRegularFile(path, options, async (source) => {
            const { prefix, ...fingerprint } = await hashStableRegularFileDescriptor(source, path, {
                symlinks: "follow",
                prefixBytes: mode === "prefix" ? STABLE_FILE_PREFIX_BYTES : 0,
                ...(options.signal === undefined ? {} : { signal: options.signal }),
                ...(options.onChunk === undefined
                    ? {}
                    : { onChunk: options.onChunk }),
            });
            if (mode === "digest")
                return fingerprint;
            const identity = {
                ...fingerprint,
                state: regularFileState(source.initial),
            };
            return mode === "prefix" ? { ...identity, prefix } : identity;
        });
    }
    catch (cause) {
        if (cause instanceof RegularFileCleanupFailure ||
            cause instanceof RegularFileCancelled ||
            cause instanceof RegularFileOperationCancelled)
            throw cause;
        throw new StableFileHashFailure(path, cause);
    }
}
/**
 * Hash an admitted descriptor from offset 0 to its admitted size, then verify
 * that `path` still names the same unchanged file. `symlinks` must match the
 * admission that opened the descriptor. The first `prefixBytes` bytes are
 * captured from the same read. A file that changes, grows or shrinks raises
 * `RegularFileChangedError`; an aborted signal raises
 * `RegularFileOperationCancelled`.
 */
export const hashStableRegularFileDescriptor = async ({ handle, initial }, path, options) => {
    if (!Number.isSafeInteger(initial.size) || initial.size < 0)
        throw new RangeError(`Regular file size cannot be represented safely: ${path}`);
    const hash = createHash("sha256");
    const chunk = Buffer.allocUnsafe(64 * 1024);
    const prefix = Buffer.alloc(Math.min(options.prefixBytes ?? 0, initial.size));
    let position = 0;
    while (position <= initial.size) {
        assertRegularFileActive(options.signal);
        const length = Math.min(chunk.length, initial.size - position + 1);
        if (length <= 0)
            break;
        const read = await handle.read(chunk, 0, length, position);
        if (position + read.bytesRead > initial.size ||
            (read.bytesRead === 0 && position < initial.size))
            throw new RegularFileChangedError(path);
        assertRegularFileActive(options.signal);
        if (read.bytesRead === 0)
            break;
        if (position < prefix.length) {
            const prefixBytes = Math.min(read.bytesRead, prefix.length - position);
            chunk.copy(prefix, position, 0, prefixBytes);
        }
        const slice = chunk.subarray(0, read.bytesRead);
        hash.update(slice);
        options.onChunk?.(slice);
        position += read.bytesRead;
    }
    assertRegularFileActive(options.signal);
    if (position !== initial.size)
        throw new RegularFileChangedError(path);
    await assertStableRegularFileIdentity(handle, path, initial, {
        symlinks: options.symlinks,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    return { sha256: hash.digest("hex"), bytes: position, prefix };
};
