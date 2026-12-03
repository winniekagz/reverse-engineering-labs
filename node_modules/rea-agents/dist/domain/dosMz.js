import { BinaryReader } from "./binaryContainer.js";
import { err, ok } from "./result.js";
export const hasDosMzMagic = (bytes) => bytes[0] === 0x4d && bytes[1] === 0x5a;
const fixedDosMzDeclarations = (reader) => {
    const relocationCount = reader.u16(6);
    const relocationTableOffset = reader.u16(24);
    return {
        lastPageBytes: reader.u16(2),
        pages: reader.u16(4),
        headerBytes: reader.u16(8) * 16,
        relocationCount,
        relocationTableOffset,
        relocationTableEnd: relocationTableOffset + relocationCount * 4,
        entrySegment: reader.u16(22),
        entryOffset: reader.u16(20),
    };
};
/** Admit only the fixed source header; malformed page and load declarations remain observable. */
export const readDosMzDeclarations = (bytes) => bytes.length < 28 || !hasDosMzMagic(bytes)
    ? err("invalid or truncated DOS MZ header")
    : ok(fixedDosMzDeclarations(new BinaryReader(bytes, true, "dos-mz")));
/** Derive the initialized source extent from already admitted fixed declarations. */
export const dosMzDeclaredImageByteLength = ({ pages, lastPageBytes, }) => {
    if (pages === 0 || lastPageBytes > 511)
        return err("invalid DOS MZ page count or final-page size");
    return ok((pages - 1) * 512 + (lastPageBytes === 0 ? 512 : lastPageBytes));
};
/** A reader's layout limitation does not invalidate a recognized Windows signature. */
export const mzWindowsHeaderLayoutLimitation = (header) => header.offset < 64
    ? `Unsupported overlapping ${header.signature} header at file offset ${String(header.offset)}; this reader requires the Windows header outside the 64-byte DOS header`
    : undefined;
/**
 * Observe the Windows new-header pointer without mistaking short DOS module
 * bytes for e_lfanew. A nonzero pointer in a complete DOS header is only a
 * candidate until a PE/NE/LE/LX signature is observed. For shorter DOS headers,
 * only a recognized signature confirms a candidate because the field may be
 * module data.
 * A bounded prefix that does not reach the candidate requests one bounded read
 * from its owner instead of treating unexamined bytes as absent.
 */
export const observeMzWindowsHeader = (bytes, fileSize = bytes.length, signatureEvidence) => observeWindowsHeader(bytes, fileSize, signatureEvidence);
const observeWindowsHeader = (bytes, fileSize, signatureEvidence, declarations) => {
    if (bytes.length >= 2 && !hasDosMzMagic(bytes))
        return { state: "absent" };
    if (bytes.length < 64)
        return fileSize >= 64 ? { state: "header-needed" } : { state: "absent" };
    const reader = new BinaryReader(bytes, true, "dos-mz");
    const { headerBytes, relocationCount, relocationTableOffset: tableStart, relocationTableEnd: tableEnd, } = declarations ?? fixedDosMzDeclarations(reader);
    const offset = reader.u32(60);
    const inlineSignature = offset !== 0 && offset < bytes.length
        ? bytes.subarray(offset, Math.min(offset + 4, bytes.length))
        : undefined;
    const available = signatureEvidence?.offset === offset
        ? signatureEvidence.bytes
        : inlineSignature;
    const signature = windowsHeaderSignature(available);
    if (headerBytes !== 0 &&
        relocationCount > 0 &&
        tableStart < 64 &&
        tableEnd > 60) {
        // A relocation table a DOS loader can honor owns dword60, even when those
        // bytes point at planted PE data. A table that starts inside the fixed
        // 28-byte header, or with invalid page fields, describes no DOS load
        // module (corkami dllnullep.dll, nullEP.exe); the Windows loader then
        // reads e_lfanew alone, so only a complete "PE\0\0" there declares a
        // PE image, requested when the prefix does not hold it.
        const dosOwnsPointer = tableStart >= 28 &&
            dosMzDeclaredImageByteLength(declarations ?? fixedDosMzDeclarations(reader)).ok;
        if (dosOwnsPointer || offset === 0)
            return { state: "absent" };
        if (signature === "PE")
            return { state: "declared", offset, signature };
        return signature === "unobserved" &&
            signatureEvidence?.offset !== offset &&
            fileSize - offset >= 4
            ? { state: "signature-needed", offset }
            : { state: "absent" };
    }
    if (offset === 0)
        return { state: "absent" };
    if (signature !== "other" && signature !== "unobserved")
        return { state: "declared", offset, signature };
    // A relocation table that ends inside a complete DOS header owns the rest of
    // that header as padding. An observed non-Windows signature confirms that a
    // dword in that padding is DOS data. An unread signature still requests the
    // bounded follow-up read when enough bytes remain to recognize one.
    if (headerBytes >= 64 &&
        relocationCount > 0 &&
        tableEnd <= 60 &&
        (signature === "other" || fileSize - offset < 2))
        return { state: "absent" };
    if (headerBytes === 0 || headerBytes >= 64) {
        const remaining = fileSize - offset;
        const needsMore = (available === undefined && remaining >= 2) ||
            (available !== undefined && available.length < 2 && remaining >= 2) ||
            (available !== undefined &&
                available.length >= 2 &&
                available.toString("latin1", 0, 2) === "PE" &&
                available.length < 4 &&
                remaining >= 4);
        if (needsMore && signatureEvidence?.offset !== offset)
            return { state: "signature-needed", offset };
        return { state: "candidate", offset, signature };
    }
    if (signature === "other")
        return { state: "absent" };
    const observedPePrefix = available !== undefined &&
        available.length >= 2 &&
        available.toString("latin1", 0, 2) === "PE";
    if (fileSize - offset < (observedPePrefix ? 4 : 2))
        return { state: "absent" };
    return { state: "signature-needed", offset };
};
const windowsHeaderSignature = (bytes) => {
    if (bytes === undefined || bytes.length < 2)
        return "unobserved";
    const first = bytes[0];
    const second = bytes[1];
    if (first === 0x4e && second === 0x45)
        return "NE";
    if (first === 0x4c && second === 0x45)
        return "LE";
    if (first === 0x4c && second === 0x58)
        return "LX";
    if (first !== 0x50 || second !== 0x45)
        return "other";
    if (bytes.length < 4)
        return "unobserved";
    return bytes[2] === 0 && bytes[3] === 0 ? "PE" : "other";
};
const parseDeclaredDosMzHeader = (bytes, fileSize, declarations) => {
    if (!declarations.ok)
        return declarations;
    if (!Number.isSafeInteger(fileSize) || fileSize < bytes.length)
        return err("invalid DOS MZ file length");
    // DOS structure is parsed independently from the meaning of bytes at 0x3c.
    const extent = dosMzDeclaredImageByteLength(declarations.value);
    if (!extent.ok)
        return extent;
    const imageBytes = extent.value;
    const { headerBytes, relocationCount, relocationTableOffset, relocationTableEnd: tableEnd, entryOffset, entrySegment, } = declarations.value;
    if (headerBytes < 28 || headerBytes >= imageBytes)
        return err("invalid DOS MZ header size or empty load module");
    if (imageBytes > fileSize)
        return err("truncated DOS MZ load module");
    if (relocationCount > 0 &&
        (relocationTableOffset < 28 || tableEnd > headerBytes))
        return err("DOS MZ relocation table lies outside its header");
    if (relocationCount > 0 && tableEnd > bytes.length)
        return err("truncated DOS MZ relocation table");
    const moduleBytes = imageBytes - headerBytes;
    const relocations = readRelocations(bytes, relocationTableOffset, relocationCount, headerBytes, moduleBytes);
    if (!relocations.ok)
        return relocations;
    if (entrySegment * 16 + entryOffset >= moduleBytes)
        return err("DOS MZ entry point lies outside its initialized load module");
    return ok({
        headerBytes,
        imageBytes,
        moduleBytes,
        overlayBytes: fileSize - imageBytes,
        relocationCount,
        relocationTableOffset,
        relocations: relocations.value,
        entrySegment,
        entryOffset,
    });
};
export const parseMzHeaderEvidence = (bytes, fileSize = bytes.length, signatureEvidence) => parseDeclaredMzHeaderEvidence(bytes, fileSize, readDosMzDeclarations(bytes), signatureEvidence);
/** Complete evidence using fixed declarations from the same captured source. */
export const parseDeclaredMzHeaderEvidence = (bytes, fileSize, declarations, signatureEvidence) => {
    const fields = declarations.ok ? declarations.value : undefined;
    const needed = fields !== undefined &&
        Number.isSafeInteger(fileSize) &&
        fileSize >= bytes.length &&
        fields.relocationCount > 0 &&
        fields.relocationTableEnd > bytes.length &&
        fields.relocationTableEnd <= fields.headerBytes &&
        fields.relocationTableEnd <= fileSize;
    return {
        declarations,
        ...(needed
            ? {
                relocationTableRead: {
                    offset: 0,
                    byteLength: fields.relocationTableEnd,
                },
            }
            : {}),
        dos: parseDeclaredDosMzHeader(bytes, fileSize, declarations),
        windowsHeader: observeWindowsHeader(bytes, fileSize, signatureEvidence, fields),
    };
};
/** Add a signature observation without reinterpreting the captured DOS structure. */
export const withMzWindowsHeaderSignature = (bytes, fileSize, evidence, signature) => ({
    ...evidence,
    windowsHeader: observeWindowsHeader(bytes, fileSize, signature, evidence.declarations.ok ? evidence.declarations.value : undefined),
});
const readRelocations = (bytes, relocationTableOffset, relocationCount, headerBytes, moduleBytes) => {
    const reader = new BinaryReader(bytes, true, "dos-mz");
    const relocations = [];
    for (let index = 0; index < relocationCount; index += 1) {
        const record = relocationTableOffset + index * 4;
        const offset = reader.u16(record);
        const segment = reader.u16(record + 2);
        const moduleOffset = segment * 16 + offset;
        if (moduleOffset + 2 > moduleBytes)
            return err(`DOS MZ relocation ${index} points outside its load module`);
        relocations.push({
            segment,
            offset,
            moduleOffset,
            fileOffset: headerBytes + moduleOffset,
        });
    }
    return ok(relocations);
};
