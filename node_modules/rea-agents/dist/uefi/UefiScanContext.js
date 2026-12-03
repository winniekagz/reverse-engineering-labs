import { Buffer } from "node:buffer";
import { Budget } from "../domain/budget.js";
import { sha256Hex } from "../kernel/sha256Hex.js";
import { UEFI_FIRMWARE_LIMITS } from "../domain/uefi/uefiLimits.js";
import { AMD_ZLIB_HEADER_LENGTH, peelAmdZlibPayload, } from "./FfsSections.js";
import { absoluteOffset, isWindowUniform, localOffsetOf, } from "./UefiBytes.js";
export const hexOffset = (value) => `0x${value.toString(16)}`;
/** Mutable state, record budgets, gap/integrity accounting, and decode lane for one UEFI scan. */
export class UefiScanContext {
    limits;
    decodeLzma;
    checkpoint;
    payloads = new Map();
    decodedStreams = new Map();
    compressedCarriers = new Map();
    volumes = [];
    unknownRegions = [];
    omissions = [];
    integrity = [];
    limitations = [];
    decodedBytes = 0;
    #records = new Budget(UEFI_FIRMWARE_LIMITS.scanRecords);
    structuralLimitReached = false;
    incompleteFraming = false;
    filesDiscovered = 0;
    volumesDiscovered = 0;
    constructor(limits, decodeLzma, checkpoint) {
        this.limits = limits;
        this.decodeLzma = decodeLzma;
        this.checkpoint = checkpoint;
    }
    reserve = (count = 1) => {
        this.checkpoint();
        if (this.structuralLimitReached)
            return false;
        if (this.#records.tryCharge(count))
            return true;
        this.structuralLimitReached = true;
        this.limitations.push(`Structural record limit ${UEFI_FIRMWARE_LIMITS.scanRecords} reached.`);
        return false;
    };
    payloadOf(region, start, end) {
        return {
            bytes: region.buffer.subarray(start, end),
            sourceStream: region.sourceStream ?? null,
            range: { offset: absoluteOffset(region, start), length: end - start },
        };
    }
    noteIntegrity(kind, logicalPath, offset, length, detail, sourceStream) {
        if (!this.reserve())
            return;
        this.integrity.push({
            kind,
            logical_path: logicalPath,
            source_stream: sourceStream,
            range: { offset, length },
            detail,
        });
    }
    noteLimitations(lines) {
        for (const line of lines) {
            if (this.limitations.length >= UEFI_FIRMWARE_LIMITS.limitationLines)
                break;
            this.limitations.push(line);
        }
    }
    recordOmission(omission) {
        this.omissions.push(omission);
        if (omission.kind !== "pad-file")
            this.noteLimitations([omission.detail]);
    }
    noteOmission(kind, region, logicalPath, start, end, detail) {
        if (start >= end)
            return;
        this.recordOmission({
            kind,
            logical_path: logicalPath,
            source_stream: region.sourceStream ?? null,
            range: { offset: start, length: end - start },
            detail,
        });
    }
    noteCarrierGap(path, payload, kind, detail) {
        if (payload.bytes.length > 0)
            this.compressedCarriers.set(path, payload);
        this.recordOmission({
            kind,
            logical_path: path,
            source_stream: payload.sourceStream,
            range: payload.range.length > 0 ? payload.range : null,
            detail,
        });
        return null;
    }
    noteUnparsedRange(region, absoluteStart, absoluteEnd, logicalPath, known) {
        const length = absoluteEnd - absoluteStart;
        if (length <= 0)
            return;
        if (!this.reserve()) {
            this.noteOmission("size-truncated", region, logicalPath, absoluteStart, absoluteEnd, `Structural record limit reached before classifying bytes under ${logicalPath}.`);
            return;
        }
        const localStart = Math.max(region.start, Math.min(region.end, localOffsetOf(region, absoluteStart)));
        const localEnd = Math.max(localStart, Math.min(region.end, localStart + length));
        let classification = "no-fv-magic";
        let erasure = "none";
        if (!known?.nonErased &&
            isWindowUniform(region.buffer, localStart, localEnd, 0xff)) {
            classification = "erased-ff";
            erasure = "0xff";
        }
        else if (!known?.nonErased &&
            isWindowUniform(region.buffer, localStart, localEnd, 0x00)) {
            classification = "erased-00";
            erasure = "0x00";
        }
        this.unknownRegions.push({
            source_stream: region.sourceStream ?? null,
            offset: absoluteStart,
            length,
            sha256: sha256Hex(region.buffer.subarray(localStart, localEnd)),
            classification: known?.classification ?? classification,
            erasure,
        });
        if (known !== undefined || erasure === "none") {
            this.noteOmission("unparsed-region", region, logicalPath, absoluteStart, absoluteEnd, known?.detail ??
                `Unparsed region under ${logicalPath} at ${hexOffset(absoluteStart)}, ${length} bytes.`);
        }
    }
    async resolveDecodedSection(payload, logicalPath, depth, format) {
        const maxOutputBytes = Math.min(UEFI_FIRMWARE_LIMITS.lzmaOutputBytes, UEFI_FIRMWARE_LIMITS.decodedBytes - this.decodedBytes);
        if (depth >= this.limits.maxDepth)
            return this.noteCarrierGap(logicalPath, payload, "depth-limited", `Decode depth limit reached under ${logicalPath}.`);
        if (maxOutputBytes <= 0)
            return this.noteCarrierGap(logicalPath, payload, "size-truncated", `Aggregate decoded output limit reached under ${logicalPath}.`);
        if (payload.bytes.length === 0)
            return this.noteCarrierGap(logicalPath, payload, "unparsed-region", `Empty ${format} carrier at ${logicalPath}.`);
        let carrier = payload;
        if (format === "zlib") {
            const peeled = peelAmdZlibPayload(payload.bytes);
            if (peeled === null ||
                peeled.declaredCompressedSize !== peeled.stream.length) {
                return this.noteCarrierGap(logicalPath, payload, "unparsed-region", `Invalid AMD zlib header or stream length at ${logicalPath}; carrier retained.`);
            }
            carrier = {
                bytes: peeled.stream,
                sourceStream: payload.sourceStream,
                range: {
                    offset: payload.range.offset + AMD_ZLIB_HEADER_LENGTH,
                    length: peeled.stream.length,
                },
            };
        }
        const decodedResult = await this.decodeLzma({
            payload: carrier.bytes,
            format,
            maxOutputBytes,
        });
        this.checkpoint();
        if (!decodedResult.ok) {
            return this.noteCarrierGap(logicalPath, payload, decodedResult.reason === "output-limit"
                ? "size-truncated"
                : "unparsed-region", `${format} decode failed at ${logicalPath}: ${decodedResult.message}`);
        }
        const outcome = decodedResult.outcome;
        if (outcome.bytes.length > maxOutputBytes) {
            return this.noteCarrierGap(logicalPath, payload, "size-truncated", `Decoded output exceeded its byte limit at ${logicalPath}.`);
        }
        if (outcome.consumedBytes < carrier.range.length) {
            const unusedBytes = carrier.range.length - outcome.consumedBytes;
            this.recordOmission({
                kind: "unparsed-region",
                logical_path: logicalPath,
                source_stream: carrier.sourceStream,
                range: {
                    offset: carrier.range.offset + outcome.consumedBytes,
                    length: unusedBytes,
                },
                detail: `The ${format} decoder did not examine the final ${unusedBytes} bytes of the carrier at ${logicalPath}.`,
            });
            carrier = {
                bytes: carrier.bytes.subarray(0, outcome.consumedBytes),
                sourceStream: carrier.sourceStream,
                range: {
                    offset: carrier.range.offset,
                    length: outcome.consumedBytes,
                },
            };
        }
        this.decodedBytes += outcome.bytes.length;
        const decoded = {
            bytes: outcome.bytes,
            format,
            decoderVersion: outcome.decoderVersion,
            carrier,
        };
        this.decodedStreams.set(logicalPath, decoded);
        return decoded;
    }
    toSummary(inputSize, pspTables, pspCandidates) {
        return {
            inputSize,
            payloads: this.payloads,
            decodedStreams: this.decodedStreams,
            compressedCarriers: this.compressedCarriers,
            volumes: this.volumes,
            unknownRegions: this.unknownRegions,
            integrity: this.integrity,
            pspTables,
            pspCandidates,
            limitations: this.limitations,
            omissions: this.omissions,
            coverage: this.structuralLimitReached ||
                this.incompleteFraming ||
                this.omissions.some(({ kind }) => kind !== "pad-file")
                ? "partial"
                : "complete",
        };
    }
}
