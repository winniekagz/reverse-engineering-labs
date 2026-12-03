import { crc32 } from "node:zlib";
import { readArtifactFileBytes } from "./ArtifactFileRange.js";
import { ArtifactReaderFailure, malformedArtifact, truncatedArtifact, } from "../resources/index.js";
import { PositionalArtifactReader, } from "./PositionalArtifactReader.js";
import { hasUImageSizeTable, parseMultiImageTable, parseUImageHeaderFields, UIMAGE_HEADER_SIZE, UIMAGE_MULTI_TABLE_WINDOW, } from "../domain/uimageFormat.js";
const PAYLOAD_PATH = "payload.bin";
const READ_CHUNK_BYTES = 64 * 1024;
/** Read a U-Boot legacy uImage without running, decompressing, or altering it. */
export class UImageArtifactReader extends PositionalArtifactReader {
    format = "uimage";
    #integrity;
    constructor(path, admitted, integrity = "fail") {
        super(path, "uImage", admitted, "U-Boot uImage");
        this.#integrity = integrity;
    }
    formatMetadata() {
        const header = this.preparedFormatMetadata;
        return header === undefined ? undefined : { ...header };
    }
    entryEndedEarly(entry) {
        return formatFailure(`member ended early: ${entry.path}`);
    }
    async prepareEntries(signal) {
        const { handle, initial } = await this.verifyCarrier(signal);
        const headerBytes = await readArtifactFileBytes("uimage", handle, 0, Math.min(initial.size, UIMAGE_HEADER_SIZE), initial.size, signal);
        const fields = parseUImageHeaderFields(headerBytes);
        if (!fields.ok)
            throw parseFailure(fields.error);
        const header = fields.value;
        if (initial.size < UIMAGE_HEADER_SIZE + header.payloadSize)
            throw truncatedArtifact("uimage", `uImage is malformed: uImage payload is truncated: header declares ${header.payloadSize} payload bytes but only ${initial.size - UIMAGE_HEADER_SIZE} follow the header`, {
                availableBytes: initial.size - UIMAGE_HEADER_SIZE,
                requiredBytes: header.payloadSize,
            });
        // Admit the bounded size table first, then include those same bytes in the
        // native CRC stream. No payload byte needs to be read twice for verification.
        let dataCrc32 = 0;
        let read = 0;
        let subImages = [];
        let sizeTableLimitation;
        if (hasUImageSizeTable(header.type)) {
            const tablePrefix = await readArtifactFileBytes("uimage", handle, UIMAGE_HEADER_SIZE, Math.min(header.payloadSize, UIMAGE_MULTI_TABLE_WINDOW), initial.size, signal);
            const parsed = parseMultiImageTable(tablePrefix, header.payloadSize);
            if (parsed.ok) {
                subImages = parsed.value;
            }
            else if (this.#integrity === "fail" ||
                parsed.error._tag === "UImageCapacityFailure") {
                throw parseFailure(parsed.error);
            }
            else {
                sizeTableLimitation = `Multi-image/script size table could not be parsed (${parsed.error.message}); only the full stored payload.bin is exposed.`;
            }
            dataCrc32 = crc32(tablePrefix);
            read = tablePrefix.length;
        }
        while (read < header.payloadSize) {
            this.assertOpen(signal);
            const chunk = await readArtifactFileBytes("uimage", handle, UIMAGE_HEADER_SIZE + read, Math.min(READ_CHUNK_BYTES, header.payloadSize - read), initial.size, signal);
            dataCrc32 = crc32(chunk, dataCrc32);
            read += chunk.length;
        }
        const crcVerified = dataCrc32 === header.dataCrc32;
        const entries = [
            entryFor("payload", 0, {
                byteOffset: UIMAGE_HEADER_SIZE,
                declaredSize: header.payloadSize,
            }),
            ...subImages.map((sub) => entryFor("sub-image", sub.index, sub)),
        ];
        return {
            entries,
            coverage: uImageCoverage(header, initial.size, sizeTableLimitation),
            formatMetadata: toMetadata(header, subImages.length, crcVerified),
            containerIntegrity: {
                algorithm: "crc32",
                declared_crc32: crcHex(header.dataCrc32),
                observed_crc32: crcHex(dataCrc32),
            },
        };
    }
}
/**
 * Coverage is complete only when the entries account for every file byte and
 * any size table split them. U-Boot does not pad a legacy image, so bytes past
 * the declared payload belong to no entry.
 */
const uImageCoverage = (header, fileBytes, sizeTableLimitation) => {
    const limitations = [];
    if (sizeTableLimitation !== undefined)
        limitations.push(sizeTableLimitation);
    else if (hasUImageSizeTable(header.type))
        limitations.push("Multi-image sub-images are split from the stored size table; the payload entry retains the full stored bytes.");
    const imageEnd = UIMAGE_HEADER_SIZE + header.payloadSize;
    const trailingBytes = fileBytes - imageEnd;
    if (trailingBytes > 0)
        limitations.push(`${String(trailingBytes)} byte(s) after the uImage payload, starting at offset ${String(imageEnd)}, were not exposed as entries.`);
    return {
        status: sizeTableLimitation === undefined && trailingBytes === 0
            ? "complete"
            : "unknown",
        limitations,
    };
};
const formatFailure = (detail, options) => malformedArtifact("uimage", `uImage is malformed: ${detail}`, options);
const parseFailure = (failure) => failure._tag === "UImageCapacityFailure"
    ? new ArtifactReaderFailure("limit", failure.message, {
        boundary: "capacity",
        cause: failure,
    })
    : formatFailure(failure.message, { cause: failure });
const entryFor = (role, index, range) => {
    const payload = role === "payload";
    const path = payload ? PAYLOAD_PATH : `image-${String(index)}.bin`;
    const adapterKey = payload
        ? "uimage:payload"
        : `uimage:image-${String(index)}`;
    return {
        path,
        kind: "file",
        declaredSize: range.declaredSize,
        compressedSize: null,
        executable: false,
        encrypted: false,
        byteOffset: range.byteOffset,
        declaredIntegrity: null,
        unpacked: false,
        limitations: [],
        adapterKey,
        formatMetadata: { kind: "uimage-entry", role, index },
        sourcePath: path,
    };
};
const crcHex = (value) => (value >>> 0).toString(16).padStart(8, "0");
const toMetadata = (facts, subImageCount, crcVerified) => ({
    kind: "uimage",
    magic: facts.magic,
    timestamp: facts.timestamp,
    timestamp_iso: facts.timestampIso,
    payload_size: facts.payloadSize,
    load_address: facts.loadAddress,
    entry_point: facts.entryPoint,
    header_crc32: facts.headerCrc32,
    data_crc32: facts.dataCrc32,
    crc_verified: crcVerified,
    os: facts.os,
    os_name: facts.osName,
    arch: facts.arch,
    arch_name: facts.archName,
    type: facts.type,
    type_name: facts.typeName,
    compression: facts.compression,
    compression_name: facts.compressionName,
    name: facts.name,
    name_bytes_hex: facts.nameBytesHex,
    sub_image_count: subImageCount,
});
