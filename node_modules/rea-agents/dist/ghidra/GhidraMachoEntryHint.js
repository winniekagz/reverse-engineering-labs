import { decodeMachoFixedName } from "../domain/apple/appleMachoNames.js";
import { readMachoCommandNames } from "../domain/apple/machoCommandNames.js";
import { MAX_LOAD_COMMAND_BYTES, readBoundedMachoLoadCommandTableHeader, } from "../domain/apple/machoLoadCommands.js";
import { admitMachoSegmentCommand, machoSegmentHeaderSize, } from "../domain/apple/machoSegmentHeader.js";
import { parseFailureFromCause } from "../domain/parseFailure.js";
const MH_EXECUTE = 2;
const MACHO_HEADER_BYTES = 32;
const MAX_HINT_RECORDS = 65_536;
/** Whether a procedure selector asks for the C `main` symbol. */
export const isGhidraMainSelector = (procedure) => {
    if (typeof procedure !== "string")
        return false;
    const name = procedure.trim().toLowerCase();
    return name === "main" || name === "_main";
};
const hex = (value) => `0x${value.toString(16)}`;
const readExactly = async (read, position, length) => {
    const bytes = await read(position, length);
    return bytes.byteLength === length ? bytes : undefined;
};
/**
 * Artifact-derived candidate for Ghidra's LC_MAIN lookup. The caller must
 * confirm the exact procedure in the loaded program before advising a retry.
 */
export const ghidraMachoMainEntryCandidate = async (read, fileSize) => {
    const header = await readExactly(read, 0, Math.min(MACHO_HEADER_BYTES, fileSize));
    if (header === undefined)
        return undefined;
    const table = readBoundedMachoLoadCommandTableHeader(header, fileSize);
    if (!table.ok || table.value === null)
        return undefined;
    const commands = await readExactly(read, 0, table.value.headerSize + table.value.commandBytes);
    if (commands === undefined)
        return undefined;
    let parsed;
    try {
        parsed = await readMachoCommandNames((offset, size) => Promise.resolve(commands.subarray(offset, offset + size)), fileSize, MAX_LOAD_COMMAND_BYTES, MAX_HINT_RECORDS, undefined, table.value);
    }
    catch (cause) {
        if (parseFailureFromCause(cause) !== undefined)
            return undefined;
        throw cause;
    }
    if (parsed.header.fileType !== MH_EXECUTE)
        return undefined;
    const entrypoints = parsed.commands.flatMap(({ entrypoint }) => entrypoint === undefined ? [] : [entrypoint.offset]);
    const [entryOffset] = entrypoints;
    if (entrypoints.length !== 1 ||
        entryOffset === undefined ||
        entryOffset === 0n ||
        entryOffset >= BigInt(fileSize))
        return undefined;
    const containing = parsed.commands.filter(({ segment }) => segment !== undefined &&
        segment.fileSize > 0n &&
        segment.fileOffset <= entryOffset &&
        entryOffset - segment.fileOffset < segment.fileSize);
    const [command] = containing;
    if (containing.length !== 1 ||
        command?.segmentName === undefined ||
        decodeMachoFixedName(Buffer.from(command.segmentName)) !== "__TEXT" ||
        command.segment === undefined ||
        command.segment.fileOffset !== 0n ||
        command.sections === undefined)
        return undefined;
    const admitted = admitMachoSegmentCommand({
        ...command.segment,
        headerSize: machoSegmentHeaderSize(parsed.header.wide),
        sectionCount: command.sections.length,
    }, command.size, parsed.header.wide ? 64 : 32, fileSize);
    // Ghidra uses __TEXT.vmaddr + entryoff. Require the file mapping to agree.
    if (!admitted.ok ||
        admitted.value.unmapped ||
        admitted.value.fileAddress !== command.segment.address)
        return undefined;
    return {
        fileOffset: hex(entryOffset),
        address: hex(command.segment.address + entryOffset),
    };
};
