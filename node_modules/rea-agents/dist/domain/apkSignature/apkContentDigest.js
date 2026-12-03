const CHUNK_SIZE = 1024 * 1024;
const EOCD_CD_OFFSET_FIELD = 16;
const u32le = (value) => {
    const out = new Uint8Array(4);
    new DataView(out.buffer).setUint32(0, value, true);
    return out;
};
const hashSectionChunks = (section, algorithm, createHash, chunkDigests) => {
    for (let offset = 0; offset < section.length; offset += CHUNK_SIZE) {
        const chunk = section.subarray(offset, Math.min(offset + CHUNK_SIZE, section.length));
        const hash = createHash(algorithm);
        hash.update(Uint8Array.of(0xa5));
        hash.update(u32le(chunk.length));
        hash.update(chunk);
        chunkDigests.push(hash.digest());
    }
};
const finalizeTopDigest = (chunkDigests, algorithm, createHash) => {
    const top = createHash(algorithm);
    top.update(Uint8Array.of(0x5a));
    top.update(u32le(chunkDigests.length));
    for (const digest of chunkDigests)
        top.update(digest);
    return top.digest();
};
const rewriteEocdCdOffset = (rawEocd, blockStart) => {
    // A true copy: on a Node Buffer `.slice()` is a view over a possibly pooled
    // ArrayBuffer, so rewriting through it would corrupt the caller's bytes. The
    // DataView must also honour the copy's own byteOffset.
    const eocd = Uint8Array.from(rawEocd);
    new DataView(eocd.buffer, eocd.byteOffset, eocd.byteLength).setUint32(EOCD_CD_OFFSET_FIELD, blockStart, true);
    return eocd;
};
export const computeApkContentDigest = (bytes, layout, createHash) => {
    const { tail, blockStart, algorithm } = layout;
    const { centralDirectoryOffset, centralDirectorySize, eocdOffset } = tail;
    if (blockStart < 0 ||
        blockStart > centralDirectoryOffset ||
        centralDirectoryOffset + centralDirectorySize !== eocdOffset ||
        eocdOffset + 22 > bytes.length)
        return null;
    const eocd = rewriteEocdCdOffset(bytes.subarray(eocdOffset), blockStart);
    const sections = [
        bytes.subarray(0, blockStart),
        bytes.subarray(centralDirectoryOffset, eocdOffset),
        eocd,
    ];
    const chunkDigests = [];
    for (const section of sections)
        hashSectionChunks(section, algorithm, createHash, chunkDigests);
    return finalizeTopDigest(chunkDigests, algorithm, createHash);
};
/**
 * Recompute the APK v2/v3 content digest by streaming section 1 in 1 MiB
 * chunks from a random-access reader instead of buffering the whole archive.
 */
export const computeApkContentDigestStreaming = async (source, layout, createHash) => {
    const { tail, blockStart, algorithm } = layout;
    const { centralDirectoryOffset, centralDirectorySize, eocdOffset } = tail;
    if (blockStart < 0 ||
        blockStart > centralDirectoryOffset ||
        centralDirectoryOffset + centralDirectorySize !== eocdOffset ||
        eocdOffset + 22 > source.size)
        return null;
    const chunkDigests = [];
    for (let offset = 0; offset < blockStart; offset += CHUNK_SIZE) {
        const length = Math.min(CHUNK_SIZE, blockStart - offset);
        const chunk = await source.readRange(offset, length);
        hashSectionChunks(chunk, algorithm, createHash, chunkDigests);
    }
    if (source.centralDirectory !== undefined)
        hashSectionChunks(source.centralDirectory, algorithm, createHash, chunkDigests);
    else
        for (let offset = centralDirectoryOffset; offset < eocdOffset; offset += CHUNK_SIZE) {
            const length = Math.min(CHUNK_SIZE, eocdOffset - offset);
            const chunk = await source.readRange(offset, length);
            hashSectionChunks(chunk, algorithm, createHash, chunkDigests);
        }
    const rawEocd = source.eocd ??
        (await source.readRange(eocdOffset, source.size - eocdOffset));
    const eocd = rewriteEocdCdOffset(rawEocd, blockStart);
    hashSectionChunks(eocd, algorithm, createHash, chunkDigests);
    return finalizeTopDigest(chunkDigests, algorithm, createHash);
};
