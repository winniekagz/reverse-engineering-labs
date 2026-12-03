import { sameFileStatStamp } from "../filesystem/FileStatStamp.js";
import { regularFileCancellation } from "../filesystem/OwnedRegularFile.js";
import { dirname } from "node:path";
import { NonRegularFileReadError, RegularFileAdmissionFailure, openRegularFile, } from "../filesystem/RegularFile.js";
import { OwnedFileHandle } from "../filesystem/OwnedFileHandle.js";
import { ArtifactReaderFailure } from "../resources/index.js";
import { entryFailure, filesystemFailureDetail, safeSize, } from "./ReferenceSourceReaderErrors.js";
import { isAborted, validateDirectory, } from "./ReferenceSourceReaderValidate.js";
const READ_CHUNK_BYTES = 64 * 1024;
const prepareFileRead = async (request, handle) => {
    const { path, expected, signal } = request;
    if (isAborted(signal)) {
        return {
            status: "failed",
            entry: entryFailure(path, "file", "cancelled", "File read cancelled", safeSize(expected.size)),
        };
    }
    const before = await handle.stat({ bigint: true });
    if (!sameFileStatStamp(expected, before)) {
        return {
            status: "failed",
            entry: entryFailure(path, "file", "changed", "File changed before it was read", safeSize(before.size)),
        };
    }
    return { status: "ready", before };
};
/** Read a stable-size file through its borrowed descriptor; growth is a change. */
export const readFileContents = async (request) => {
    const { handle, path, signal } = request;
    const chunks = [];
    let total = 0;
    for (;;) {
        if (isAborted(signal))
            return {
                status: "failed",
                entry: entryFailure(path, "file", "cancelled", "File read cancelled", total),
            };
        // One extra byte detects growth without allocating a full chunk at EOF.
        const remaining = request.expectedSize - BigInt(total);
        const chunkBytes = remaining >= BigInt(READ_CHUNK_BYTES)
            ? READ_CHUNK_BYTES
            : Number(remaining) + 1;
        const chunk = Buffer.allocUnsafe(chunkBytes);
        const read = await handle.read(chunk, 0, chunk.byteLength, null);
        if (isAborted(signal))
            return {
                status: "failed",
                entry: entryFailure(path, "file", "cancelled", "File read cancelled", total),
            };
        if (read.bytesRead === 0)
            break;
        total += read.bytesRead;
        if (BigInt(total) > request.expectedSize)
            return {
                status: "failed",
                entry: entryFailure(path, "file", "changed", "File grew while it was read", total),
            };
        chunks.push(chunk.subarray(0, read.bytesRead));
    }
    return { status: "ok", chunks, total };
};
const finalizeFileRead = async (request) => {
    const { root, rootIdentity, absolute, path, handle, before, parentBefore, chunks, total, } = request;
    const after = await handle.stat({ bigint: true });
    const parentAfter = await validateDirectory(root, rootIdentity, dirname(absolute), request.signal);
    if (!parentAfter.ok)
        return entryFailure(path, "file", parentAfter.code, parentAfter.message, total, parentAfter.localDiagnostic);
    if (!sameFileStatStamp(parentBefore.stats, parentAfter.stats))
        return entryFailure(path, "file", "changed", "Parent directory changed while file was read", total);
    if (!sameFileStatStamp(before, after) || BigInt(total) !== after.size)
        return entryFailure(path, "file", "changed", "File changed while it was read", total);
    return {
        status: "read",
        kind: "file",
        path,
        bytes: Buffer.concat(chunks, total),
        size: total,
    };
};
export const readStableFile = async (request) => {
    let owner;
    let cleanup;
    let entry;
    try {
        entry = await readStableFileEntry(request, (admitted) => {
            owner = admitted;
        });
    }
    finally {
        if (owner !== undefined) {
            const result = await request.resources.release({
                kind: "file-handle",
                handle: owner,
                resource: request.absolute,
            });
            if (result.kind === "failed")
                cleanup = ArtifactReaderFailure.cleanupObservation(result.cause, request.absolute);
        }
    }
    return { entry, ...(cleanup === undefined ? {} : { cleanup }) };
};
const readStableFileEntry = async (request, retain) => {
    const { root, rootIdentity, absolute, path, expected, signal } = request;
    try {
        const parentBefore = await validateDirectory(root, rootIdentity, dirname(absolute), signal);
        if (!parentBefore.ok)
            return entryFailure(path, "file", parentBefore.code, parentBefore.message, safeSize(expected.size));
        const { handle } = await openRegularFile(absolute, {
            symlinks: "reject",
            signal,
        });
        retain(new OwnedFileHandle(handle));
        const prepared = await prepareFileRead(request, handle);
        if (prepared.status === "failed")
            return prepared.entry;
        const contents = await readFileContents({
            handle,
            path,
            expectedSize: prepared.before.size,
            ...(signal === undefined ? {} : { signal }),
        });
        if (contents.status === "failed")
            return contents.entry;
        return await finalizeFileRead({
            root,
            rootIdentity,
            absolute,
            path,
            handle,
            before: prepared.before,
            parentBefore,
            chunks: contents.chunks,
            total: contents.total,
            ...(signal === undefined ? {} : { signal }),
        });
    }
    catch (caught) {
        let cause = caught;
        if (cause instanceof RegularFileAdmissionFailure) {
            retain(cause.owner);
            cause = cause.cause;
        }
        if (regularFileCancellation(cause) !== undefined)
            return entryFailure(path, "file", "cancelled", "File read cancelled", safeSize(expected.size));
        if (cause instanceof NonRegularFileReadError)
            return entryFailure(path, "file", "changed", "File is no longer a regular file", safeSize(expected.size));
        const detail = filesystemFailureDetail(cause, "File could not be read safely");
        if (detail === undefined)
            throw cause;
        return entryFailure(path, "file", "io", detail.message, safeSize(expected.size), detail.localDiagnostic);
    }
};
