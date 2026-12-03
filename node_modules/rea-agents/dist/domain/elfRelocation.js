import { readInt32At, readInt64At, readUint32At, readUint64At, } from "./binaryContainer.js";
export const ELF_RELR_DYNAMIC_TAGS = {
    standard: { address: 36n, size: 35n, entry: 37n },
    android: { address: 0x6fffe000n, size: 0x6fffe001n, entry: 0x6fffe003n },
};
/** Android packed REL and RELA tables declare an address, byte size, and encoding. */
export const ELF_ANDROID_PACKED_RELOCATION_TABLES = [
    [0x6000000fn, 0x60000010n, "rel"],
    [0x60000011n, 0x60000012n, "rela"],
];
export const ELF_ANDROID_PACKED_RELOCATION_TAGS = ELF_ANDROID_PACKED_RELOCATION_TABLES.flatMap(([address, size]) => [
    address,
    size,
]);
const androidRelocationTags = new Set([
    ...Object.values(ELF_RELR_DYNAMIC_TAGS.android),
    ...ELF_ANDROID_PACKED_RELOCATION_TAGS,
]);
/** Recognize Android relocation declarations independently of decoding support. */
export const isElfAndroidRelocationDynamicTag = (tag) => androidRelocationTags.has(tag);
const relocationSectionTypes = new Set([
    4, // SHT_RELA
    9, // SHT_REL
    19, // SHT_RELR
    0x60000001, // SHT_ANDROID_REL
    0x60000002, // SHT_ANDROID_RELA
    0x6fffff00, // SHT_ANDROID_RELR
]);
export const isElfRelocationSectionType = (type) => relocationSectionTypes.has(type);
/** The class-specific r_info split, shared by fixed and Android packed records. */
export const decodeElfRelocationInfo = (info, bits) => ({
    type: Number(info & (bits === 64 ? 0xffffffffn : 0xffn)),
    symbolIndex: Number(info >> (bits === 64 ? 32n : 8n)),
});
export const ELF_RELOCATION_TRUNCATED_MESSAGE = "ELF relocation entry is truncated";
/**
 * Decode standard REL/RELA fields starting at `offset` without creating a
 * temporary slice or BinaryReader; returns `null` when truncated.
 */
export function readElfRelocationEntryAt(bytes, offset, bits, littleEndian, encoding) {
    const isRela = encoding === "rela";
    if (bits === 64) {
        const width = isRela ? 24 : 16;
        if (!Number.isSafeInteger(offset) ||
            offset < 0 ||
            offset > bytes.byteLength - width)
            return null;
        const relOffset = readUint64At(bytes, offset, littleEndian);
        const type = readUint32At(bytes, littleEndian ? offset + 8 : offset + 12, littleEndian);
        const symbolIndex = readUint32At(bytes, littleEndian ? offset + 12 : offset + 8, littleEndian);
        return isRela
            ? {
                offset: relOffset,
                type,
                symbolIndex,
                addend: readInt64At(bytes, offset + 16, littleEndian),
            }
            : { offset: relOffset, type, symbolIndex };
    }
    const width = isRela ? 12 : 8;
    if (!Number.isSafeInteger(offset) ||
        offset < 0 ||
        offset > bytes.byteLength - width)
        return null;
    const relOffset = BigInt(readUint32At(bytes, offset, littleEndian));
    const info = readUint32At(bytes, offset + 4, littleEndian);
    const type = info & 0xff;
    const symbolIndex = info >>> 8;
    return isRela
        ? {
            offset: relOffset,
            type,
            symbolIndex,
            addend: BigInt(readInt32At(bytes, offset + 8, littleEndian)),
        }
        : { offset: relOffset, type, symbolIndex };
}
