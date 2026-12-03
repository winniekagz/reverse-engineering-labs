import { decodeMftFileReference, readMftAttributes, summarizeMftAttributes, MFT_INLINE_ATTRIBUTE_REFERENCE_LIMIT, } from "./ntfsMftAttributes.js";
import { BinaryReader } from "../binaryContainer.js";
import { err, ok } from "../result.js";
/** An NTFS FILE record begins with this signature. */
const MFT_FILE_RECORD_MAGIC_BYTES = 4;
/** The shortest header worth reading: a FILE record header ends at `nextAttributeId`. */
const NTFS_MFT_MIN_RECORD_BYTES = 42;
const hasMftFileRecordSignature = (prefix) => prefix.length >= MFT_FILE_RECORD_MAGIC_BYTES &&
    prefix[0] === 0x46 &&
    prefix[1] === 0x49 &&
    prefix[2] === 0x4c &&
    prefix[3] === 0x45;
/** A record's declared size is a power of two from 512 upward; 1024 is NTFS's default. */
const MFT_DEFAULT_RECORD_BYTES = 1024;
const MFT_MIN_RECORD_BYTES = 512;
const MFT_MAX_RECORD_BYTES = 65536;
/** An update sequence array holds at least the sequence number and one fixup word. */
const USA_MIN_ENTRIES = 2;
/** NTFS fixes up one 512-byte sector at a time. */
export const FIXUP_SECTOR_BYTES = 512;
/**
 * Fixed whole-file ceiling. Records and supported resident metadata are inventoried; no volume data
 * is fetched, so this is deliberately
 * smaller than a volume's MFT can be.
 */
const MFT_MAX_FILE_BYTES = 512 * 1024 * 1024;
/** Limit the inline header sample independently of full stream coverage. */
export const MFT_INLINE_HEADER_LIMIT = 32;
/** FILE record header fields; offsets are from the record start. */
const RECORD_HEADER = {
    updateSequenceOffset: 4,
    updateSequenceCount: 6,
    logFileSequenceNumber: 8,
    sequenceNumber: 16,
    hardLinkCount: 18,
    firstAttributeOffset: 20,
    flags: 22,
    usedBytes: 24,
    totalBytes: 28,
    baseRecordReference: 32,
    nextAttributeId: 40,
    recordNumber: 44,
};
const RECORD_HEADER_WITH_NUMBER_BYTES = 48;
const FILE_RECORD_IN_USE = 0x0001;
const FILE_RECORD_IS_DIRECTORY = 0x0002;
const FILE_RECORD_NAMES = new Map([
    [FILE_RECORD_IN_USE, "in-use"],
    [FILE_RECORD_IS_DIRECTORY, "directory"],
    [0x0004, "system"],
    [0x0008, "view-index"],
]);
/** Producer-owned identity validity; base/extension ownership is a separate relation. */
export const hasVerifiedMftRecordIdentity = (record) => record.sequenceNumber !== 0 &&
    record.extentValid &&
    record.recordNumberMatchesSlot !== false &&
    record.fixups.verifiedSectors * FIXUP_SECTOR_BYTES === record.totalBytes;
const failure = (message, boundary) => ({
    kind: "malformed",
    message,
    ...(boundary === undefined ? {} : { boundary }),
});
const limit = (message, boundary) => ({
    kind: "limit",
    message,
    ...(boundary === undefined ? {} : { boundary }),
});
const parseRecordFlags = (raw) => {
    const names = [];
    let unknownMask = raw;
    for (const [bit, name] of FILE_RECORD_NAMES) {
        if ((raw & bit) !== 0)
            names.push(name);
        unknownMask &= ~bit;
    }
    return { raw, names, unknownMask };
};
const isRecordSize = (bytes) => bytes >= MFT_MIN_RECORD_BYTES &&
    bytes <= MFT_MAX_RECORD_BYTES &&
    (bytes & (bytes - 1)) === 0;
const updateSequenceArrayFits = (offset, entries, sectors) => entries >= USA_MIN_ENTRIES &&
    entries <= sectors + 1 &&
    offset >= NTFS_MFT_MIN_RECORD_BYTES &&
    offset % 2 === 0 &&
    offset + entries * 2 <= FIXUP_SECTOR_BYTES - 2;
const mftReader = (bytes) => new BinaryReader(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), true, "ntfs-mft");
/** These fixed fields are available from both a prefix and a full FILE record. */
const readRecordDeclarations = (reader) => ({
    totalBytes: reader.u32(RECORD_HEADER.totalBytes),
    updateSequence: {
        offset: reader.u16(RECORD_HEADER.updateSequenceOffset),
        entries: reader.u16(RECORD_HEADER.updateSequenceCount),
    },
});
/** Recognize a FILE header without requiring its trailers or attributes to verify. */
export const hasMftFileRecordHeader = (prefix) => {
    if (prefix.length < NTFS_MFT_MIN_RECORD_BYTES ||
        !hasMftFileRecordSignature(prefix))
        return false;
    const { totalBytes, updateSequence } = readRecordDeclarations(mftReader(prefix));
    return (isRecordSize(totalBytes) ||
        updateSequenceArrayFits(updateSequence.offset, updateSequence.entries, MFT_DEFAULT_RECORD_BYTES / FIXUP_SECTOR_BYTES));
};
/** Retain only identity/header facts outside the fixed inline detail window. */
export const parseMftIndex = (bytes, startRecord = 0, recordLimit = MFT_INLINE_HEADER_LIMIT) => {
    const records = [];
    const inventory = scanMft(bytes, (header) => records.push(header), {
        startRecord,
        recordLimit,
    });
    return inventory.ok ? ok({ ...inventory.value, records }) : inventory;
};
/** Select bounded record details from the owning index and its unchanged acquisition. */
export const selectMftMetadata = (bytes, index, startRecord, recordLimit) => {
    let low = 0;
    let high = index.records.length;
    while (low < high) {
        const middle = low + Math.floor((high - low) / 2);
        if (index.records[middle].index < startRecord)
            low = middle + 1;
        else
            high = middle;
    }
    const end = Math.min(index.records.length, low + Math.min(recordLimit, MFT_INLINE_HEADER_LIMIT));
    const recordHeaders = [];
    if (end > low) {
        const restored = Buffer.allocUnsafe(index.recordBytes);
        for (let position = low; position < end; position += 1)
            recordHeaders.push(readRecord(bytes, index.records[position].fileOffset, restored));
    }
    return {
        ...index.metadata,
        record_headers: resolveMftAttributeLists(recordHeaders, bytes, index.recordBytes),
        omitted_record_headers: index.metadata.record_count - recordHeaders.length,
        record_header_start_index: startRecord,
        next_record_header_index: index.records[end]?.index ?? null,
    };
};
const scanMft = (bytes, retainHeader, window = { startRecord: 0, recordLimit: MFT_INLINE_HEADER_LIMIT }) => {
    if (bytes.length < NTFS_MFT_MIN_RECORD_BYTES)
        return err(failure(`file is ${String(bytes.length)} bytes, shorter than one ${String(NTFS_MFT_MIN_RECORD_BYTES)}-byte record header`));
    if (!hasMftFileRecordSignature(bytes))
        return err(failure("record 0 does not begin with the FILE signature"));
    const limitations = [];
    const { totalBytes: declaredRecordBytes } = readRecordDeclarations(mftReader(bytes));
    const hasDeclaredRecordSize = isRecordSize(declaredRecordBytes);
    const recordBytes = hasDeclaredRecordSize
        ? declaredRecordBytes
        : MFT_DEFAULT_RECORD_BYTES;
    if (!hasDeclaredRecordSize)
        limitations.push(`record 0 declares a record size of ${String(declaredRecordBytes)} bytes, which is not a supported power of two from ${String(MFT_MIN_RECORD_BYTES)} to ${String(MFT_MAX_RECORD_BYTES)}; records were read at the ${String(MFT_DEFAULT_RECORD_BYTES)}-byte default`);
    const recordHeaders = [];
    let nextRecordHeaderIndex = null;
    let recordCount = 0;
    let inUseCount = 0;
    let directoryCount = 0;
    let extensionCount = 0;
    let mismatchCount = 0;
    let unverifiedCount = 0;
    const restored = Buffer.allocUnsafe(recordBytes);
    let incompleteNames = 0;
    let incompleteAttributes = 0;
    let fileNameCount = 0;
    let invalidSlots = 0;
    let invalidExtents = 0;
    let inconsistentRecordNumbers = 0;
    let firstInvalidExtentOffset;
    let firstInvalidOffset;
    for (let offset = 0; offset + recordBytes <= bytes.length; offset += recordBytes) {
        if (!hasMftFileRecordSignature(bytes.subarray(offset, offset + MFT_FILE_RECORD_MAGIC_BYTES))) {
            invalidSlots += 1;
            firstInvalidOffset ??= offset;
            if (!hasDeclaredRecordSize)
                break;
            continue;
        }
        const slotIndex = offset / recordBytes;
        const inDetailWindow = slotIndex >= window.startRecord &&
            recordHeaders.length < window.recordLimit;
        if (inDetailWindow) {
            const record = readRecord(bytes, offset, restored);
            if (retainHeader !== undefined) {
                const { fileNames: _names, fileNameCoverage: _nameCoverage, attributes: _attributes, attributeCoverage: _coverage, attributeIssue: _issue, attributeListResolution: _resolution, ...header } = record;
                retainHeader(header);
            }
            fileNameCount += record.fileNames.length;
            if (record.attributeCoverage === "incomplete")
                incompleteAttributes += 1;
            recordHeaders.push(record);
            recordCount += 1;
            if (record.inUse)
                inUseCount += 1;
            if (record.directory)
                directoryCount += 1;
            if (record.baseRecordReference !== null)
                extensionCount += 1;
            if (record.fixups.mismatchSector !== null)
                mismatchCount += 1;
            if (record.fixups.malformed ||
                record.fixups.coveredSectors < recordBytes / FIXUP_SECTOR_BYTES)
                unverifiedCount += 1;
            if (record.recordNumberMatchesSlot === false)
                inconsistentRecordNumbers += 1;
            if (record.fileNameCoverage === "incomplete")
                incompleteNames += 1;
            if (!record.extentValid) {
                invalidExtents += 1;
                firstInvalidExtentOffset ??= offset;
            }
        }
        else {
            const summary = readRecordSummary(bytes, offset, restored, retainHeader !== undefined);
            if (retainHeader !== undefined && summary.header !== undefined)
                retainHeader(summary.header);
            fileNameCount += summary.fileNameCount;
            if (summary.attributeCoverage === "incomplete")
                incompleteAttributes += 1;
            if (slotIndex >= window.startRecord)
                nextRecordHeaderIndex ??= slotIndex;
            recordCount += 1;
            if (summary.inUse)
                inUseCount += 1;
            if (summary.directory)
                directoryCount += 1;
            if (summary.isExtension)
                extensionCount += 1;
            if (summary.mismatchSector)
                mismatchCount += 1;
            if (summary.unverified)
                unverifiedCount += 1;
            if (summary.inconsistentRecordNumber)
                inconsistentRecordNumbers += 1;
            if (summary.fileNameCoverage === "incomplete")
                incompleteNames += 1;
            if (!summary.extentValid) {
                invalidExtents += 1;
                firstInvalidExtentOffset ??= offset;
            }
        }
    }
    if (firstInvalidOffset !== undefined)
        limitations.push(`record at ${String(firstInvalidOffset)} does not begin with the FILE signature; ${String(invalidSlots)} slot(s) without a FILE signature were found`);
    if (firstInvalidExtentOffset !== undefined)
        limitations.push(`${String(invalidExtents)} FILE record(s) declare inconsistent record extents, beginning at offset ${String(firstInvalidExtentOffset)}`);
    if (inconsistentRecordNumbers !== 0)
        limitations.push(`${String(inconsistentRecordNumbers)} FILE record(s) declare a record number that disagrees with their stream slot`);
    const truncatedTailBytes = bytes.length % recordBytes;
    if (truncatedTailBytes !== 0)
        limitations.push(`${String(truncatedTailBytes)} trailing byte(s) do not fill a ${String(recordBytes)}-byte record and were not parsed`);
    if (mismatchCount !== 0)
        limitations.push(`${String(mismatchCount)} record(s) hold a sector trailer that is not the update sequence number; their attributes were not read and no later step should trust them`);
    if (unverifiedCount !== 0)
        limitations.push(`${String(unverifiedCount)} record(s) carry an invalid or incomplete update sequence array; their sector trailers were not fully verified`);
    if (incompleteNames > 0)
        limitations.push(`Local FILE_NAME coverage is incomplete for ${String(incompleteNames)} record(s)`);
    const metadata = {
        kind: "ntfs-mft",
        record_bytes: recordBytes,
        record_count: recordCount,
        in_use_record_count: inUseCount,
        directory_record_count: directoryCount,
        extension_record_count: extensionCount,
        fixup_mismatch_count: mismatchCount,
        fixup_unverified_record_count: unverifiedCount,
        truncated_tail_bytes: truncatedTailBytes,
        record_headers: resolveMftAttributeLists(recordHeaders, bytes, recordBytes),
        omitted_record_headers: recordCount - recordHeaders.length,
        record_header_start_index: window.startRecord,
        next_record_header_index: nextRecordHeaderIndex,
        file_name_count: fileNameCount,
        file_name_incomplete_record_count: incompleteNames,
        attribute_incomplete_record_count: incompleteAttributes,
    };
    return ok({ metadata, recordBytes, limitations });
};
/** Resolve only acquired attributes, with one bounded decoded-record cache per detail page. */
const resolveMftAttributeLists = (records, bytes, recordBytes) => {
    const totalSlots = Math.floor(bytes.length / recordBytes);
    let scratch;
    const steps = resolveMftAttributeListSteps(records, totalSlots);
    let step = steps.next();
    while (!step.done) {
        const offset = step.value * recordBytes;
        const slice = bytes.subarray(offset, offset + recordBytes);
        let record = null;
        if (hasMftFileRecordSignature(slice)) {
            scratch ??= Buffer.allocUnsafe(recordBytes);
            record = readRecordSlice(slice, offset, scratch);
        }
        step = steps.next(record);
    }
    return step.value;
};
function* resolveMftAttributeListSteps(records, totalSlots) {
    const decoded = new Map(records.map((record) => [record.index, record]));
    const unavailable = new Set();
    let additionalRecords = 0;
    const unresolved = (reason) => ({ kind: "unresolved", reason });
    function* selectRecord(index) {
        const retained = decoded.get(index);
        if (retained !== undefined)
            return ok(retained);
        if (index >= totalSlots || unavailable.has(index))
            return err(unresolved("record-unavailable"));
        // At most another 32 records (2 MiB at the largest format record size), shared by this page.
        if (additionalRecords >= MFT_INLINE_HEADER_LIMIT)
            return err(unresolved("capacity"));
        const record = yield index;
        if (record === null) {
            unavailable.add(index);
            return err(unresolved("record-unavailable"));
        }
        additionalRecords += 1;
        decoded.set(index, record);
        return ok(record);
    }
    const resolved = [];
    for (const base of records) {
        if (base.baseRecordReference !== null ||
            !base.attributes.some((attribute) => attribute.type === 0x20)) {
            resolved.push(base);
            continue;
        }
        const references = [];
        const linkedAttributes = [];
        const linkedFileNames = [];
        const unreadLists = new Set(), incompleteRecords = new Set();
        const seenLists = new Set(), seenEntries = new Set(), seenAttributes = new Set();
        const queue = [];
        const baseVerified = hasVerifiedMftRecordIdentity(base);
        let complete = baseVerified && base.attributeCoverage === "complete";
        if (!complete)
            incompleteRecords.add(base.index);
        const enqueueList = (attribute) => {
            if (attribute.type !== 0x20 || seenLists.has(attribute.fileOffset))
                return;
            seenLists.add(attribute.fileOffset);
            if (attribute.storage.kind !== "resident" ||
                attribute.storage.listEntries === null) {
                unreadLists.add(attribute.fileOffset);
                complete = false;
                return;
            }
            if (attribute.storage.listIssue !== null)
                complete = false;
            for (const entry of attribute.storage.listEntries) {
                if (seenEntries.has(entry.fileOffset))
                    continue;
                seenEntries.add(entry.fileOffset);
                queue.push(entry);
            }
        };
        for (const attribute of base.attributes)
            enqueueList(attribute);
        function* resolveEntry(entry) {
            if (!baseVerified)
                return unresolved("unverified-base");
            const selected = yield* selectRecord(entry.reference.recordNumber);
            if (!selected.ok)
                return selected.error;
            const target = selected.value;
            if (!hasVerifiedMftRecordIdentity(target))
                return unresolved("unverified-record");
            if (target.sequenceNumber !== entry.reference.sequenceNumber)
                return unresolved("sequence-mismatch");
            if (target.index !== base.index &&
                (target.baseRecordReference?.recordNumber !== base.index ||
                    target.baseRecordReference.sequenceNumber !== base.sequenceNumber))
                return unresolved("base-reference-mismatch");
            if (target.attributeCoverage !== "complete") {
                incompleteRecords.add(target.index);
                complete = false;
            }
            const candidates = target.attributes.filter((attribute) => attribute.type === entry.type &&
                attribute.id === entry.attributeId &&
                attribute.name === entry.name &&
                (attribute.storage.kind === "resident"
                    ? entry.lowestVcn === "0"
                    : attribute.storage.lowestVcn === entry.lowestVcn));
            if (candidates.length === 0)
                return unresolved("attribute-unavailable");
            if (candidates.length !== 1)
                return { kind: "ambiguous", candidateCount: candidates.length };
            const attribute = candidates[0];
            if (target.index !== base.index &&
                !seenAttributes.has(attribute.fileOffset)) {
                seenAttributes.add(attribute.fileOffset);
                linkedAttributes.push(attribute);
                if (attribute.type === 0x30 && attribute.storage.kind === "resident") {
                    const valueOffset = attribute.storage.valueFileOffset;
                    linkedFileNames.push(...target.fileNames.filter((name) => name.fileOffset === valueOffset));
                }
            }
            enqueueList(attribute);
            return { kind: "resolved", attributeFileOffset: attribute.fileOffset };
        }
        for (let cursor = 0; cursor < queue.length &&
            references.length < MFT_INLINE_ATTRIBUTE_REFERENCE_LIMIT; cursor += 1) {
            const entry = queue[cursor];
            const result = yield* resolveEntry(entry);
            if (result.kind !== "resolved")
                complete = false;
            references.push({ listEntryFileOffset: entry.fileOffset, result });
        }
        const omittedKnownEntries = queue.length - references.length;
        resolved.push({
            ...base,
            attributeListResolution: {
                coverage: complete && omittedKnownEntries === 0 ? "complete" : "incomplete",
                knownEntryCount: queue.length,
                omittedKnownEntries,
                unreadListAttributeOffsets: [...unreadLists],
                incompleteRecordIndices: [...incompleteRecords],
                references,
                linkedAttributes,
                linkedFileNames,
            },
        });
    }
    return resolved;
}
const readRecord = (bytes, fileOffset, restored) => readRecordSlice(bytes.subarray(fileOffset, fileOffset + restored.length), fileOffset, restored);
/** Lightweight record accounting for slots outside the inline detail window. */
const readRecordSummary = (bytes, fileOffset, restored, includeHeader) => readRecordSlice(bytes.subarray(fileOffset, fileOffset + restored.length), fileOffset, restored, includeHeader ? "header" : "summary");
function readRecordSlice(record, fileOffset, restored, mode = "detail") {
    const recordBytes = restored.length;
    const index = fileOffset / recordBytes;
    const reader = mftReader(record);
    const { totalBytes, updateSequence } = readRecordDeclarations(reader);
    const { offset: usaOffset, entries: usaEntries } = updateSequence;
    const flags = reader.u16(RECORD_HEADER.flags);
    const baseRecordReference = reader.word(RECORD_HEADER.baseRecordReference, 64);
    const usedBytes = reader.u32(RECORD_HEADER.usedBytes);
    const firstAttributeOffset = reader.u16(RECORD_HEADER.firstAttributeOffset);
    const usaLayoutValid = updateSequenceArrayFits(usaOffset, usaEntries, Math.floor(record.length / FIXUP_SECTOR_BYTES));
    const fixups = usaLayoutValid
        ? verifyFixups(reader, updateSequence)
        : {
            sequenceNumber: 0,
            entries: usaEntries,
            verifiedSectors: 0,
            coveredSectors: 0,
            mismatchSector: null,
            malformed: true,
        };
    const extentValid = totalBytes === recordBytes &&
        usedBytes >= NTFS_MFT_MIN_RECORD_BYTES &&
        usedBytes % 8 === 0 &&
        usedBytes <= totalBytes &&
        firstAttributeOffset % 8 === 0 &&
        firstAttributeOffset >= NTFS_MFT_MIN_RECORD_BYTES &&
        firstAttributeOffset + 4 <= usedBytes &&
        (!usaLayoutValid || firstAttributeOffset >= usaOffset + usaEntries * 2);
    const canReadAttributes = extentValid && fixups.verifiedSectors === recordBytes / FIXUP_SECTOR_BYTES;
    if (canReadAttributes) {
        restored.set(record);
        for (let sector = 1; sector <= fixups.verifiedSectors; sector += 1)
            restored.writeUInt16LE(reader.u16(usaOffset + sector * 2), sector * FIXUP_SECTOR_BYTES - 2);
    }
    const declaredRecordNumber = usaLayoutValid && usaOffset >= RECORD_HEADER_WITH_NUMBER_BYTES
        ? reader.u32(RECORD_HEADER.recordNumber)
        : null;
    const inUse = (flags & FILE_RECORD_IN_USE) !== 0;
    const directory = (flags & FILE_RECORD_IS_DIRECTORY) !== 0;
    let header;
    if (mode !== "summary") {
        header = {
            index,
            fileOffset,
            sequenceNumber: reader.u16(RECORD_HEADER.sequenceNumber),
            hardLinkCount: reader.u16(RECORD_HEADER.hardLinkCount),
            flags: parseRecordFlags(flags),
            inUse,
            directory,
            usedBytes,
            totalBytes,
            extentValid,
            baseRecordReference: baseRecordReference === 0n
                ? null
                : decodeMftFileReference(baseRecordReference),
            declaredRecordNumber,
            recordNumberMatchesSlot: declaredRecordNumber === null ? null : declaredRecordNumber === index,
            logFileSequenceNumber: reader
                .word(RECORD_HEADER.logFileSequenceNumber, 64)
                .toString(),
            firstAttributeOffset,
            nextAttributeId: reader.u16(RECORD_HEADER.nextAttributeId),
            fixups,
        };
        if (mode === "detail") {
            const attributes = canReadAttributes
                ? readMftAttributes(restored, firstAttributeOffset, usedBytes, fileOffset)
                : {
                    attributeIssue: null,
                    fileNames: [],
                    attributes: [],
                    fileNameCoverage: "incomplete",
                    attributeCoverage: "incomplete",
                };
            return { ...header, ...attributes };
        }
    }
    const attributes = canReadAttributes
        ? summarizeMftAttributes(restored, firstAttributeOffset, usedBytes, fileOffset)
        : {
            fileNameCount: 0,
            fileNameCoverage: "incomplete",
            attributeCoverage: "incomplete",
        };
    return {
        ...(header === undefined ? {} : { header }),
        ...attributes,
        inUse,
        directory,
        isExtension: baseRecordReference !== 0n,
        mismatchSector: fixups.mismatchSector !== null,
        unverified: fixups.malformed ||
            fixups.coveredSectors < recordBytes / FIXUP_SECTOR_BYTES,
        inconsistentRecordNumber: declaredRecordNumber !== null && declaredRecordNumber !== index,
        extentValid,
    };
}
/**
 * Each sector's last two bytes are replaced on disk by the update sequence
 * number; the array's first entry is that number and the rest are the saved
 * trailer words. A sector whose trailer is not the sequence number was not
 * cleanly written, so the record's attributes cannot be trusted.
 */
const verifyFixups = (reader, { offset: usaOffset, entries: usaCount }) => {
    // Entry 0 holds the sequence number, so sector n's saved trailer is entry n+1.
    const coveredSectors = usaCount - 1;
    const sequenceNumber = reader.u16(usaOffset);
    if (sequenceNumber === 0 || sequenceNumber === 0xffff)
        return {
            sequenceNumber,
            entries: usaCount,
            verifiedSectors: 0,
            coveredSectors,
            mismatchSector: null,
            malformed: true,
        };
    for (let sector = 0; sector < coveredSectors; sector += 1) {
        const trailerOffset = sector * FIXUP_SECTOR_BYTES + FIXUP_SECTOR_BYTES - 2;
        if (reader.u16(trailerOffset) !== sequenceNumber)
            return {
                sequenceNumber,
                entries: usaCount,
                verifiedSectors: sector,
                coveredSectors,
                mismatchSector: sector,
                malformed: false,
            };
    }
    return {
        sequenceNumber,
        entries: usaCount,
        verifiedSectors: coveredSectors,
        coveredSectors,
        mismatchSector: null,
        malformed: false,
    };
};
/**
 * Stream one MFT acquisition record-by-record with O(recordBytes) working
 * memory instead of buffering the entire up-to-512 MiB file.
 */
class StreamingMftDecoder {
    #fileBytes;
    #headerPrefix = Buffer.allocUnsafe(NTFS_MFT_MIN_RECORD_BYTES);
    #headerFill = 0;
    #written = 0;
    #earlyFailure;
    #initialized = false;
    #hasDeclaredRecordSize = false;
    #recordBytes = MFT_DEFAULT_RECORD_BYTES;
    #recordBuf;
    #restored;
    #recordFill = 0;
    #nextOffset = 0;
    #stopped = false;
    #limitations = [];
    #recordHeaders = [];
    #nextRecordHeaderIndex = null;
    #recordCount = 0;
    #inUseCount = 0;
    #directoryCount = 0;
    #extensionCount = 0;
    #mismatchCount = 0;
    #unverifiedCount = 0;
    #incompleteNames = 0;
    #incompleteAttributes = 0;
    #fileNameCount = 0;
    #invalidSlots = 0;
    #invalidExtents = 0;
    #inconsistentRecordNumbers = 0;
    #firstInvalidExtentOffset;
    #firstInvalidOffset;
    constructor(fileBytes) {
        this.#fileBytes = fileBytes;
    }
    write(chunk) {
        if (chunk.length > this.#fileBytes - this.#written)
            return err(failure("received more bytes than the admitted file length"));
        this.#written += chunk.length;
        if (this.#earlyFailure !== undefined || this.#stopped)
            return ok(undefined);
        let pos = 0;
        if (!this.#initialized) {
            const need = NTFS_MFT_MIN_RECORD_BYTES - this.#headerFill;
            const take = Math.min(need, chunk.length);
            this.#headerPrefix.set(chunk.subarray(0, take), this.#headerFill);
            this.#headerFill += take;
            pos = take;
            if (this.#headerFill < NTFS_MFT_MIN_RECORD_BYTES)
                return ok(undefined);
            this.#initialized = true;
            if (!hasMftFileRecordSignature(this.#headerPrefix)) {
                this.#earlyFailure = failure("record 0 does not begin with the FILE signature");
                return ok(undefined);
            }
            const { totalBytes: declaredRecordBytes } = readRecordDeclarations(mftReader(this.#headerPrefix));
            this.#hasDeclaredRecordSize = isRecordSize(declaredRecordBytes);
            this.#recordBytes = this.#hasDeclaredRecordSize
                ? declaredRecordBytes
                : MFT_DEFAULT_RECORD_BYTES;
            if (!this.#hasDeclaredRecordSize)
                this.#limitations.push(`record 0 declares a record size of ${String(declaredRecordBytes)} bytes, which is not a supported power of two from ${String(MFT_MIN_RECORD_BYTES)} to ${String(MFT_MAX_RECORD_BYTES)}; records were read at the ${String(MFT_DEFAULT_RECORD_BYTES)}-byte default`);
            this.#recordBuf = Buffer.allocUnsafe(this.#recordBytes);
            this.#restored = Buffer.allocUnsafe(this.#recordBytes);
            this.#recordBuf.set(this.#headerPrefix, 0);
            this.#recordFill = NTFS_MFT_MIN_RECORD_BYTES;
        }
        const recordBytes = this.#recordBytes;
        const recordBuf = this.#recordBuf;
        while (pos < chunk.length && !this.#stopped) {
            if (this.#recordFill === 0 && chunk.length - pos >= recordBytes) {
                this.#processRecord(chunk.subarray(pos, pos + recordBytes));
                pos += recordBytes;
            }
            else {
                const take = Math.min(recordBytes - this.#recordFill, chunk.length - pos);
                recordBuf.set(chunk.subarray(pos, pos + take), this.#recordFill);
                this.#recordFill += take;
                pos += take;
                if (this.#recordFill === recordBytes) {
                    this.#recordFill = 0;
                    this.#processRecord(recordBuf);
                }
            }
        }
        return ok(undefined);
    }
    #processRecord(slice) {
        const offset = this.#nextOffset;
        this.#nextOffset += this.#recordBytes;
        if (!hasMftFileRecordSignature(slice)) {
            this.#invalidSlots += 1;
            this.#firstInvalidOffset ??= offset;
            if (!this.#hasDeclaredRecordSize)
                this.#stopped = true;
            return;
        }
        const slotIndex = offset / this.#recordBytes;
        const restored = this.#restored;
        const inDetailWindow = this.#recordHeaders.length < MFT_INLINE_HEADER_LIMIT;
        if (inDetailWindow) {
            const record = readRecordSlice(slice, offset, restored);
            this.#recordHeaders.push(record);
            this.#fileNameCount += record.fileNames.length;
            if (record.attributeCoverage === "incomplete")
                this.#incompleteAttributes += 1;
            this.#recordCount += 1;
            if (record.inUse)
                this.#inUseCount += 1;
            if (record.directory)
                this.#directoryCount += 1;
            if (record.baseRecordReference !== null)
                this.#extensionCount += 1;
            if (record.fixups.mismatchSector !== null)
                this.#mismatchCount += 1;
            if (record.fixups.malformed ||
                record.fixups.coveredSectors < this.#recordBytes / FIXUP_SECTOR_BYTES)
                this.#unverifiedCount += 1;
            if (record.recordNumberMatchesSlot === false)
                this.#inconsistentRecordNumbers += 1;
            if (record.fileNameCoverage === "incomplete")
                this.#incompleteNames += 1;
            if (!record.extentValid) {
                this.#invalidExtents += 1;
                this.#firstInvalidExtentOffset ??= offset;
            }
        }
        else {
            const summary = readRecordSlice(slice, offset, restored, "summary");
            this.#fileNameCount += summary.fileNameCount;
            if (summary.attributeCoverage === "incomplete")
                this.#incompleteAttributes += 1;
            this.#nextRecordHeaderIndex ??= slotIndex;
            this.#recordCount += 1;
            if (summary.inUse)
                this.#inUseCount += 1;
            if (summary.directory)
                this.#directoryCount += 1;
            if (summary.isExtension)
                this.#extensionCount += 1;
            if (summary.mismatchSector)
                this.#mismatchCount += 1;
            if (summary.unverified)
                this.#unverifiedCount += 1;
            if (summary.inconsistentRecordNumber)
                this.#inconsistentRecordNumbers += 1;
            if (summary.fileNameCoverage === "incomplete")
                this.#incompleteNames += 1;
            if (!summary.extentValid) {
                this.#invalidExtents += 1;
                this.#firstInvalidExtentOffset ??= offset;
            }
        }
    }
    async finish(readRange) {
        if (this.#written !== this.#fileBytes)
            return err(failure("stream ended before the admitted file length"));
        if (this.#fileBytes < NTFS_MFT_MIN_RECORD_BYTES)
            return err(failure(`file is ${String(this.#fileBytes)} bytes, shorter than one ${String(NTFS_MFT_MIN_RECORD_BYTES)}-byte record header`));
        if (this.#earlyFailure !== undefined)
            return err(this.#earlyFailure);
        const limitations = [...this.#limitations];
        if (this.#firstInvalidOffset !== undefined)
            limitations.push(`record at ${String(this.#firstInvalidOffset)} does not begin with the FILE signature; ${String(this.#invalidSlots)} slot(s) without a FILE signature were found`);
        if (this.#firstInvalidExtentOffset !== undefined)
            limitations.push(`${String(this.#invalidExtents)} FILE record(s) declare inconsistent record extents, beginning at offset ${String(this.#firstInvalidExtentOffset)}`);
        if (this.#inconsistentRecordNumbers !== 0)
            limitations.push(`${String(this.#inconsistentRecordNumbers)} FILE record(s) declare a record number that disagrees with their stream slot`);
        const truncatedTailBytes = this.#fileBytes % this.#recordBytes;
        if (truncatedTailBytes !== 0)
            limitations.push(`${String(truncatedTailBytes)} trailing byte(s) do not fill a ${String(this.#recordBytes)}-byte record and were not parsed`);
        if (this.#mismatchCount !== 0)
            limitations.push(`${String(this.#mismatchCount)} record(s) hold a sector trailer that is not the update sequence number; their attributes were not read and no later step should trust them`);
        if (this.#unverifiedCount !== 0)
            limitations.push(`${String(this.#unverifiedCount)} record(s) carry an invalid or incomplete update sequence array; their sector trailers were not fully verified`);
        if (this.#incompleteNames > 0)
            limitations.push(`Local FILE_NAME coverage is incomplete for ${String(this.#incompleteNames)} record(s)`);
        const totalSlots = Math.floor(this.#fileBytes / this.#recordBytes);
        const steps = resolveMftAttributeListSteps(this.#recordHeaders, totalSlots);
        let step = steps.next();
        while (!step.done) {
            const offset = step.value * this.#recordBytes;
            const bytes = await readRange(offset, this.#recordBytes);
            if (bytes.length !== this.#recordBytes)
                return err(failure("positional record read ended before the admitted record length"));
            const record = hasMftFileRecordSignature(bytes)
                ? readRecordSlice(bytes, offset, this.#restored)
                : null;
            step = steps.next(record);
        }
        const metadata = {
            kind: "ntfs-mft",
            record_bytes: this.#recordBytes,
            record_count: this.#recordCount,
            in_use_record_count: this.#inUseCount,
            directory_record_count: this.#directoryCount,
            extension_record_count: this.#extensionCount,
            fixup_mismatch_count: this.#mismatchCount,
            fixup_unverified_record_count: this.#unverifiedCount,
            truncated_tail_bytes: truncatedTailBytes,
            record_headers: step.value,
            omitted_record_headers: this.#recordCount - this.#recordHeaders.length,
            record_header_start_index: 0,
            next_record_header_index: this.#nextRecordHeaderIndex,
            file_name_count: this.#fileNameCount,
            file_name_incomplete_record_count: this.#incompleteNames,
            attribute_incomplete_record_count: this.#incompleteAttributes,
        };
        return ok({ metadata, recordBytes: this.#recordBytes, limitations });
    }
}
export const createMftDecoder = (fileBytes) => Number.isSafeInteger(fileBytes) &&
    fileBytes >= 0 &&
    fileBytes <= MFT_MAX_FILE_BYTES
    ? ok(new StreamingMftDecoder(fileBytes))
    : err(limit(`file is ${String(fileBytes)} bytes, exceeding the fixed ${String(MFT_MAX_FILE_BYTES)}-byte (512 MiB) ceiling`, "file-size"));
