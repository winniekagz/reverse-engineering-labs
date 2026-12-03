import { createHash } from "node:crypto";
import { readFileHandleRange } from "../filesystem/readFileHandleRange.js";
import { abortIfNeeded, ArtifactReaderFailure } from "../resources/index.js";
/** Keep the first declaration of each byte range, including its format-specific metadata. */
export const uniqueArtifactRanges = (ranges) => {
    const unique = [];
    const seen = new Set();
    for (const range of ranges) {
        const key = `${String(range.offset)}:${String(range.length)}`;
        if (seen.has(key))
            continue;
        seen.add(key);
        unique.push(range);
    }
    return unique;
};
/**
 * Read exactly one bounded carrier range. A range outside the measured file
 * returns undefined: the format declared bytes the file does not have, so the
 * caller reports a truncated target. A short read inside it means the file
 * changed during the read, a read-coverage integrity failure.
 */
export const readArtifactRange = async (carrier, offset, length) => {
    abortIfNeeded(carrier.signal);
    if (!Number.isSafeInteger(offset) ||
        !Number.isSafeInteger(length) ||
        offset < 0 ||
        length < 0 ||
        offset > carrier.fileSize ||
        length > carrier.fileSize - offset)
        return undefined;
    const bytes = await readFileHandleRange(carrier.handle, offset, length, () => abortIfNeeded(carrier.signal));
    // The shared reader reports EOF before a late cancellation. These carrier
    // readers have always observed cancellation after every read, including EOF.
    abortIfNeeded(carrier.signal);
    if (bytes.length !== length)
        throw new ArtifactReaderFailure("integrity", "Artifact carrier ended before its measured extent", { integrityCheck: "read-coverage" });
    return bytes;
};
/** Hash one carrier range in bounded chunks; undefined means it lies outside the file. */
export const hashArtifactRange = async (carrier, offset, length) => {
    const hash = createHash("sha256");
    let remaining = length;
    let position = offset;
    while (remaining > 0) {
        const chunkLength = Math.min(64 * 1024, remaining);
        const chunk = await readArtifactRange(carrier, position, chunkLength);
        if (chunk === undefined)
            return undefined;
        hash.update(chunk);
        position += chunkLength;
        remaining -= chunkLength;
    }
    return hash.digest("hex");
};
