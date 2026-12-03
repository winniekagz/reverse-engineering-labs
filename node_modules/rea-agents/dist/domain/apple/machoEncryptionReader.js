import { LC } from "./machoLoadCommandCodes.js";
import { machoWordReader } from "./machoLoadCommands.js";
import { validateFatSliceIdentity, } from "./machoContainer.js";
import { admitMachoSectionPayload, isMachoZeroFillSection, machoSectionHeaderSize, readMachoSectionHeader, } from "./machoSectionHeader.js";
import { admitMachoSegmentCommand, machoSegmentHeaderSize, readMachoSegmentHeader, } from "./machoSegmentHeader.js";
import { frameLoadCommands, readMachoContainer, readSliceCommandTable, } from "./machoLoadCommandReader.js";
// loader.h: encryption_info_command is five 32-bit words; the 64-bit form adds `pad`.
const ENCRYPTION_COMMAND_SIZE = { 32: 20, 64: 24 };
// A second encryption command already makes a slice malformed; later ones
// are counted, not retained.
const RETAINED_ENCRYPTION_COMMANDS = 2;
/**
 * Read each slice's `LC_ENCRYPTION_INFO(_64)` status from structural metadata.
 * The shared container recognizer owns the reads needed for JVM disambiguation.
 * One slice's defect never hides another slice's status. Range mapping in all
 * slices shares `maximumMappingRecords` segment and section records; a slice
 * past it keeps its status with an unknown mapping.
 */
export const readMachoEncryption = async (readAt, size, maximumMappingRecords) => {
    const budget = {
        maximum: maximumMappingRecords,
        remaining: maximumMappingRecords,
    };
    const container = await readMachoContainer(readAt, size);
    if (container.kind === "not-mach-o")
        return { status: "not-mach-o" };
    if (container.kind === "issue")
        return { status: "failed", failure: container.failure };
    if (container.kind === "thin")
        return {
            status: "parsed",
            slices: [await readSlice(readAt, { offset: 0, size, fat: null }, budget)],
        };
    // Apple's hidden ARM64 slice is part of the file's coverage, so an
    // undecodable hidden row (a short read) leaves the slice set itself
    // unknown before any declared slice is read.
    const { hidden } = container;
    if (hidden !== null && hidden.status !== "declared")
        return { status: "failed", failure: hidden.failure };
    const slices = [];
    for (const [index, declaration] of container.header.slices.entries()) {
        const rangeIssue = container.header.rangeIssues[index] ?? null;
        slices.push(rangeIssue === null
            ? await readSlice(readAt, {
                offset: declaration.offset,
                size: declaration.size,
                fat: declaration,
            }, budget)
            : unread(declaration, rangeIssue));
    }
    if (hidden !== null)
        slices.push(hidden.rangeIssue === null
            ? await readSlice(readAt, {
                offset: hidden.declaration.offset,
                size: hidden.declaration.size,
                fat: hidden.declaration,
            }, budget)
            : unread(hidden.declaration, hidden.rangeIssue));
    return { status: "parsed", slices };
};
/** A FAT row whose own range cannot be read: unsupported layouts stay unknown. */
const unread = (declaration, failure) => {
    const status = failure.kind === "unsupported" ? "unknown" : "malformed";
    return {
        architecture: null,
        cpu_type: declaration.cpuType,
        cpu_subtype: declaration.cpuSubtype,
        container_file_offset: declaration.offset,
        size: declaration.size,
        status,
        malformed_kind: status === "malformed" ? "structure" : null,
        reason: failure.detail,
        commands: [],
        range: null,
    };
};
const readSlice = async (readAt, slice, budget) => {
    const table = await readSliceCommandTable(readAt, slice.offset, slice.size);
    const base = {
        architecture: null,
        cpu_type: table.header?.cpuType ?? slice.fat?.cpuType ?? null,
        cpu_subtype: table.header?.cpuSubtype ?? slice.fat?.cpuSubtype ?? null,
        container_file_offset: slice.offset,
        size: slice.size,
    };
    // Only encryption and segment commands are retained; the rest are framed
    // and dropped so a large table of small commands stays one buffer.
    const commands = [];
    let encryptionCommands = 0;
    const encryption = { first: null, failure: null };
    // Null once this slice's segments need more records than the shared
    // mapping budget has left; none are retained past that point.
    let segments = [];
    let segmentRecords = 0;
    // Commands seen before a failure stay as partial facts; an incomplete walk
    // can never prove the command is absent.
    const incomplete = ({ failure }) => ({
        ...base,
        status: failure.kind === "unsupported" ? "unknown" : "malformed",
        malformed_kind: failure.kind === "unsupported" ? null : "structure",
        reason: failure.detail,
        commands,
        range: null,
    });
    if (table.status !== "read")
        return incomplete(table);
    const { header } = table;
    const framed = frameLoadCommands(table, (command) => {
        if (isEncryptionCommand(command.command)) {
            encryptionCommands += 1;
            const decoded = decodeEncryptionCommand(command);
            if (commands.length < RETAINED_ENCRYPTION_COMMANDS)
                commands.push(decoded);
            const checked = classifyCommand(decoded, header, slice.size);
            if (checked.status === "malformed")
                encryption.failure ??= checked.reason;
            else
                encryption.first ??= checked.command;
        }
        else if (segments !== null &&
            (command.command === LC.SEGMENT || command.command === LC.SEGMENT_64)) {
            segmentRecords += mappingRecords(command);
            if (segmentRecords > budget.remaining)
                segments = null;
            else
                segments.push(command);
        }
    });
    if (framed.status !== "framed")
        return incomplete(framed);
    const identityIssue = slice.fat === null
        ? null
        : validateFatSliceIdentity(slice.fat, {
            cpuType: header.cpuType,
            cpuSubtype: header.cpuSubtype,
        });
    if (identityIssue !== null)
        return {
            ...base,
            status: "malformed",
            malformed_kind: "structure",
            reason: identityIssue,
            commands,
            range: null,
        };
    if (encryption.failure !== null)
        return {
            ...base,
            status: "malformed",
            malformed_kind: "structure",
            reason: encryptionCommands > 1
                ? `slice has ${encryptionCommands} encryption load commands; ${encryption.failure}`
                : encryption.failure,
            commands,
            range: null,
        };
    if (encryptionCommands > 1)
        return {
            ...base,
            status: "malformed",
            malformed_kind: "duplicate-commands",
            reason: `slice has ${encryptionCommands} encryption load commands`,
            commands,
            range: null,
        };
    const command = encryption.first;
    if (command === null)
        return {
            ...base,
            status: "absent",
            malformed_kind: null,
            reason: null,
            commands,
            range: null,
        };
    const range = encryptedRange(command, header, segments, slice.offset, slice.size, budget.maximum);
    // Framing caps transient decoding; only a completed mapping retains its
    // reservation. Failed mappings discard those records before the next slice.
    if (range.mapping.status === "mapped")
        budget.remaining -= segmentRecords;
    return {
        ...base,
        status: command.cryptid === 0 ? "not-encrypted" : "encrypted",
        malformed_kind: null,
        reason: null,
        commands,
        range,
    };
};
const isEncryptionCommand = (command) => command === LC.ENCRYPTION_INFO || command === LC.ENCRYPTION_INFO_64;
const decodeEncryptionCommand = ({ command, body, index, }) => {
    const reader = machoWordReader(body, true);
    const word = (at) => body.byteLength >= at + 4 ? reader.u32(at) : null;
    const wide = command === LC.ENCRYPTION_INFO_64;
    return {
        kind: wide ? "LC_ENCRYPTION_INFO_64" : "LC_ENCRYPTION_INFO",
        index,
        cmdsize: body.byteLength,
        cryptoff: word(8),
        cryptsize: word(12),
        cryptid: word(16),
        pad: wide ? word(20) : null,
    };
};
const classifyCommand = (command, header, sliceSize) => {
    const width = header.wide ? 64 : 32;
    const expectedKind = header.wide
        ? "LC_ENCRYPTION_INFO_64"
        : "LC_ENCRYPTION_INFO";
    if (command.kind !== expectedKind)
        return {
            status: "malformed",
            reason: `load command ${command.index} ${command.kind} appears in a ${width}-bit image`,
        };
    const expectedSize = ENCRYPTION_COMMAND_SIZE[width];
    const { cryptoff, cryptsize, cryptid } = command;
    if (command.cmdsize !== expectedSize ||
        cryptoff === null ||
        cryptsize === null ||
        cryptid === null)
        return {
            status: "malformed",
            reason: `load command ${command.index} ${command.kind} has cmdsize ${command.cmdsize}, expected ${expectedSize}`,
        };
    // Both fields are 32-bit, so their sum is a safe integer.
    if (cryptoff + cryptsize > sliceSize)
        return {
            status: "malformed",
            reason: `load command ${command.index} encrypted range ends at ${cryptoff + cryptsize}, beyond the ${sliceSize}-byte slice`,
        };
    return {
        status: "valid",
        command: { ...command, cryptoff, cryptsize, cryptid },
    };
};
const encryptedRange = (command, header, segmentCommands, containerOffset, sliceSize, maximumMappingRecords) => {
    const start = command.cryptoff;
    const end = command.cryptoff + command.cryptsize;
    return {
        content: command.cryptid === 0 ? "plaintext" : "ciphertext",
        slice_start: start,
        slice_end: end,
        container_start: containerOffset + start,
        container_end: containerOffset + end,
        mapping: segmentCommands === null
            ? {
                status: "unknown",
                reason: `mapping needs more than the ${maximumMappingRecords} segment and section records shared by all slices`,
            }
            : mapRange(start, end, header, segmentCommands, sliceSize),
    };
};
const mapRange = (start, end, header, segmentCommands, sliceSize) => {
    const segments = [];
    for (const command of segmentCommands) {
        if ((command.command === LC.SEGMENT_64) !== header.wide)
            return {
                status: "unknown",
                reason: `load command ${command.index} ${command.command === LC.SEGMENT_64 ? "LC_SEGMENT_64" : "LC_SEGMENT"} appears in a ${header.wide ? 64 : 32}-bit image`,
            };
        const segment = decodeSegment(command, start, end, sliceSize);
        if (typeof segment === "string")
            return { status: "unknown", reason: segment };
        segments.push(segment);
    }
    const fileBacked = segments
        .filter(({ fileSize }) => fileSize > 0)
        .sort((left, right) => left.fileOffset - right.fileOffset);
    const fragments = [];
    let cursor = start;
    for (const segment of fileBacked) {
        // Overlapping segments never report the same byte twice.
        const from = Math.max(cursor, segment.fileOffset);
        const to = Math.min(end, segment.fileOffset + segment.fileSize);
        if (from >= to)
            continue;
        if (from > cursor)
            fragments.push(unmapped(cursor, from));
        // An unmapped file-only segment (vmsize and initprot both zero) has no VM address.
        const { mapped } = segment;
        fragments.push({
            slice_start: from,
            slice_end: to,
            segment: segment.name,
            vm_start: mapped
                ? hex(segment.fileAddress + BigInt(from - segment.fileOffset))
                : null,
            vm_end: mapped
                ? hex(segment.fileAddress + BigInt(to - segment.fileOffset))
                : null,
        });
        cursor = Math.max(cursor, to);
    }
    if (cursor < end)
        fragments.push(unmapped(cursor, end));
    const sections = fileBacked.flatMap(({ name, sections }) => sections.map((section) => ({ segment: name, section })));
    return { status: "mapped", fragments, sections };
};
const unmapped = (from, to) => ({
    slice_start: from,
    slice_end: to,
    segment: null,
    vm_start: null,
    vm_end: null,
});
/**
 * Mapping records a segment command can produce: at most two fragments, and
 * each section record that fits in its `cmdsize`, decoded and reported once.
 */
const mappingRecords = ({ command, body }) => {
    const wide = command === LC.SEGMENT_64;
    return (2 +
        Math.max(0, Math.floor((body.byteLength - machoSegmentHeaderSize(wide)) /
            machoSectionHeaderSize(wide))));
};
/** Decode one segment command, or say why its file mapping is unknown. */
const decodeSegment = ({ command, body, index }, rangeStart, rangeEnd, sliceSize) => {
    const wide = command === LC.SEGMENT_64;
    const parsed = readMachoSegmentHeader(body, wide, true);
    if (!parsed.ok)
        return `load command ${index} is too short for a segment command`;
    const segment = parsed.value;
    const name = fixedName(segment.nameBytes);
    const admitted = admitMachoSegmentCommand(segment, body.byteLength, wide ? 64 : 32, sliceSize);
    if (!admitted.ok) {
        switch (admitted.error.code) {
            case "file-exceeds-vm":
                return `load command ${index} segment ${name} file size ${segment.fileSize} exceeds its VM size ${segment.memorySize}`;
            case "vm-overflow":
                return `load command ${index} segment ${name} VM range exceeds the ${wide ? 64 : 32}-bit address space`;
            case "section-table-overflow":
                return `load command ${index} section records exceed cmdsize`;
            case "file-range-overflow":
                return `load command ${index} segment ${name} file range ends at ${segment.fileOffset + segment.fileSize}, beyond the ${sliceSize}-byte slice`;
        }
    }
    const fileOffset = segment.fileSize === 0n ? 0 : Number(segment.fileOffset);
    const fileSize = Number(segment.fileSize);
    const sectionSize = machoSectionHeaderSize(wide);
    const sections = [];
    // Validate every section payload even when none of its bytes can overlap the range.
    const start = Math.max(rangeStart, fileOffset);
    const end = Math.min(rangeEnd, fileOffset + fileSize);
    for (let section = 0; section < segment.sectionCount; section += 1) {
        const at = segment.headerSize + section * sectionSize;
        const header = readMachoSectionHeader(body.subarray(at, at + sectionSize), wide, true);
        if (!header.ok)
            return `load command ${index} section records exceed cmdsize`;
        const payload = admitMachoSectionPayload(header.value, sliceSize);
        if (!payload.ok) {
            const { offset, size, nameBytes } = header.value;
            return `load command ${index} segment ${name} section ${fixedName(nameBytes)} file range ends at ${BigInt(offset) + size}, beyond the ${sliceSize}-byte slice`;
        }
        const { flags, offset, size, nameBytes } = header.value;
        if (!isMachoZeroFillSection(flags) &&
            Math.max(start, offset) < Math.min(end, offset + Number(size)))
            sections.push(fixedName(nameBytes));
    }
    return {
        name,
        mapped: !admitted.value.unmapped,
        fileAddress: admitted.value.fileAddress,
        fileOffset,
        fileSize,
        sections,
    };
};
/** A 16-byte NUL-padded loader.h name, decoded byte for byte. */
const fixedName = (bytes) => {
    const end = bytes.indexOf(0);
    // Node's latin1 maps every byte to one code point; WHATWG "latin1" is
    // windows-1252 and would rewrite 0x80-0x9f.
    return Buffer.from(end < 0 ? bytes : bytes.subarray(0, end)).toString("latin1");
};
const hex = (value) => `0x${value.toString(16)}`;
