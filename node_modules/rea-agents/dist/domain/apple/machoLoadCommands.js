import { BinaryReader } from "../binaryContainer.js";
import { LC } from "./machoLoadCommandCodes.js";
import { err, ok } from "../result.js";
import { machoLoadCommandAlignment, readMachoHeaderPrefixFacts, } from "./machoContainer.js";
/** Fixed fields present in both thin header widths, before the 64-bit reserved word. */
export const MACHO_COMMON_HEADER_BYTES = 28;
/** Load commands larger than this are refused instead of buffered. */
export const MAX_LOAD_COMMAND_BYTES = 16 * 1024 * 1024;
const MACHO_LOAD_COMMAND_HEADER_BYTES = 8;
/** Read numeric fields from exactly the supplied Mach-O view. */
export const machoWordReader = (bytes, littleEndian) => new BinaryReader(Buffer.isBuffer(bytes)
    ? bytes
    : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), littleEndian, "macho");
/** Byte offset of `mach_header.flags`, shared by the 32- and 64-bit headers. */
export const MACHO_HEADER_FLAGS_OFFSET = 24;
/** Decode the common 28-byte header without requiring the 64-bit reserved word. */
export const readMachoHeaderDeclarations = (bytes, fileSize) => {
    const prefix = readMachoHeaderPrefixFacts(bytes);
    if (prefix.format === null)
        return ok(null);
    const { wide, headerSize, littleEndian } = prefix.format;
    if (bytes.byteLength < MACHO_COMMON_HEADER_BYTES || prefix.identity === null)
        return err(`truncated Mach-O header: a ${wide ? 64 : 32}-bit header needs ${headerSize} bytes; the file has ${fileSize}`);
    const reader = machoWordReader(bytes, littleEndian);
    const commandBytes = reader.u32(20);
    return ok({
        headerSize,
        wide,
        littleEndian,
        commandCount: reader.u32(16),
        commandBytes,
        fileType: reader.u32(12),
        flags: reader.u32(MACHO_HEADER_FLAGS_OFFSET),
        identity: prefix.identity,
    });
};
/** Require the full declared 28/32-byte thin header, without admitting its command table. */
export const readMachoLoadCommandDeclarations = (bytes, fileSize) => {
    const parsed = readMachoHeaderDeclarations(bytes, fileSize);
    if (!parsed.ok || parsed.value === null)
        return parsed;
    const { wide, headerSize } = parsed.value;
    if (bytes.byteLength < headerSize)
        return err(`truncated Mach-O header: a ${wide ? 64 : 32}-bit header needs ${headerSize} bytes; the file has ${fileSize}`);
    return parsed;
};
/** The file span and minimum count framing must fit before payloads are read. */
export const machoCommandTableIssue = ({ commandBytes, commandCount, headerSize, }, fileSize) => {
    if (commandBytes > fileSize - headerSize)
        return {
            kind: "extent",
            message: `truncated Mach-O load commands: the header declares ${commandBytes} bytes after its ${headerSize}-byte header; the file has ${fileSize}`,
        };
    if (commandCount * MACHO_LOAD_COMMAND_HEADER_BYTES > commandBytes)
        return {
            kind: "count",
            message: `Mach-O load command count ${commandCount} cannot fit in its ${commandBytes}-byte command table`,
        };
    return null;
};
/** Admit the declared command table within the complete file's extent. */
export const readMachoLoadCommandTableHeader = (bytes, fileSize) => {
    const parsed = readMachoLoadCommandDeclarations(bytes, fileSize);
    if (!parsed.ok || parsed.value === null)
        return parsed;
    const issue = machoCommandTableIssue(parsed.value, fileSize);
    return issue === null ? parsed : err(issue.message);
};
/**
 * Canonical header/table admission enforcing both file extent and the bounded
 * load-command byte limit (`MAX_LOAD_COMMAND_BYTES`).
 */
export const readBoundedMachoLoadCommandTableHeader = (bytes, fileSize, maxCommandBytes = MAX_LOAD_COMMAND_BYTES) => {
    const parsed = readMachoLoadCommandTableHeader(bytes, fileSize);
    if (!parsed.ok)
        return err({ kind: "malformed", message: parsed.error });
    if (parsed.value === null)
        return ok(null);
    if (parsed.value.commandBytes > maxCommandBytes)
        return err({
            kind: "limit",
            message: `load commands occupy ${String(parsed.value.commandBytes)} bytes, above the ${String(maxCommandBytes)}-byte limit`,
        });
    return ok(parsed.value);
};
/** Walk every declared load-command header through a bounded window reader. */
export const validateMachoLoadCommandFraming = async (table, input) => {
    const commands = new MachoLoadCommandCursor(table);
    let window = input.prefix;
    let windowOffset = 0;
    while (commands.nextOffset !== null) {
        const offset = table.headerSize + commands.nextOffset;
        if (offset + MACHO_LOAD_COMMAND_HEADER_BYTES <= input.fileSize &&
            (offset < windowOffset ||
                offset + MACHO_LOAD_COMMAND_HEADER_BYTES >
                    windowOffset + window.byteLength)) {
            windowOffset = offset;
            window = await input.readWindow(offset, Math.min(4096, input.fileSize - offset));
        }
        const relative = offset - windowOffset;
        const frame = commands.read(relative >= 0
            ? window.subarray(relative, relative + MACHO_LOAD_COMMAND_HEADER_BYTES)
            : new Uint8Array(0));
        if (!frame.ok)
            return frame;
    }
    return commands.finish();
};
/** One owner's count, alignment and extent proof for a sequential command walk. */
export class MachoLoadCommandCursor {
    table;
    #index = 0;
    #offset = 0;
    constructor(table) {
        this.table = table;
    }
    /** Offset relative to the command table; null when every declared row was read. */
    get nextOffset() {
        return this.#index < this.table.commandCount ? this.#offset : null;
    }
    /** Consume exactly one command's eight-byte header, leaving its payload to callers. */
    read(bytes) {
        const { commandBytes, littleEndian, wide } = this.table;
        if (this.#offset + MACHO_LOAD_COMMAND_HEADER_BYTES > commandBytes ||
            bytes.byteLength < MACHO_LOAD_COMMAND_HEADER_BYTES)
            return err(`load command ${this.#index} starts beyond sizeofcmds`);
        const reader = machoWordReader(bytes, littleEndian);
        const size = reader.u32(4);
        if (size < MACHO_LOAD_COMMAND_HEADER_BYTES ||
            size % machoLoadCommandAlignment(wide) !== 0 ||
            size > commandBytes - this.#offset)
            return err(`load command ${this.#index} at offset ${this.#offset} has invalid cmdsize ${size}`);
        const frame = {
            index: this.#index,
            offset: this.#offset,
            command: reader.u32(0),
            size,
        };
        this.#index += 1;
        this.#offset += size;
        return ok(frame);
    }
    /** A successful walk must exhaust both ncmds and sizeofcmds. */
    finish() {
        return this.#index === this.table.commandCount &&
            this.#offset === this.table.commandBytes
            ? ok(null)
            : err(`load commands declare ${this.table.commandCount} commands but sizeofcmds holds ${this.table.commandBytes} bytes`);
    }
}
// Fields with fixed uint32 layouts in mach-o/loader.h. This table is the single
// owner of those layouts; consumers read decoded fields rather than offsets.
const DYLD_INFO_WORD_FIELDS = [
    "rebase_off",
    "rebase_size",
    "bind_off",
    "bind_size",
    "weak_bind_off",
    "weak_bind_size",
    "lazy_bind_off",
    "lazy_bind_size",
    "export_off",
    "export_size",
];
const FIXED_WORD_FIELDS = new Map([
    [LC.SYMTAB, ["symoff", "nsyms", "stroff", "strsize"]],
    [LC.SYMSEG, ["offset", "size"]],
    [
        LC.DYSYMTAB,
        [
            "ilocalsym",
            "nlocalsym",
            "iextdefsym",
            "nextdefsym",
            "iundefsym",
            "nundefsym",
            "tocoff",
            "ntoc",
            "modtaboff",
            "nmodtab",
            "extrefsymoff",
            "nextrefsyms",
            "indirectsymoff",
            "nindirectsyms",
            "extreloff",
            "nextrel",
            "locreloff",
            "nlocrel",
        ],
    ],
    [LC.TWOLEVEL_HINTS, ["offset", "nhints"]],
    [LC.PREBIND_CKSUM, ["cksum"]],
    [LC.CODE_SIGNATURE, ["dataoff", "datasize"]],
    [LC.SEGMENT_SPLIT_INFO, ["dataoff", "datasize"]],
    [LC.ENCRYPTION_INFO, ["cryptoff", "cryptsize", "cryptid"]],
    [LC.DYLD_INFO, DYLD_INFO_WORD_FIELDS],
    [LC.DYLD_INFO_ONLY, DYLD_INFO_WORD_FIELDS],
    [LC.FUNCTION_STARTS, ["dataoff", "datasize"]],
    [LC.DATA_IN_CODE, ["dataoff", "datasize"]],
    [LC.DYLIB_CODE_SIGN_DRS, ["dataoff", "datasize"]],
    [LC.ENCRYPTION_INFO_64, ["cryptoff", "cryptsize", "cryptid", "pad"]],
    [LC.LINKER_OPTIMIZATION_HINT, ["dataoff", "datasize"]],
    [LC.DYLD_EXPORTS_TRIE, ["dataoff", "datasize"]],
    [LC.DYLD_CHAINED_FIXUPS, ["dataoff", "datasize"]],
    [LC.ATOM_INFO, ["dataoff", "datasize"]],
    [LC.FUNCTION_VARIANTS, ["dataoff", "datasize"]],
    [LC.FUNCTION_VARIANT_FIXUPS, ["dataoff", "datasize"]],
    [LC.LAZY_LOAD_DYLIB_INFO, ["dataoff", "datasize"]],
]);
/** Names of a command's fixed uint32 fields, or undefined for other layouts. */
export const machoFixedWordFieldNames = (command) => FIXED_WORD_FIELDS.get(command);
/**
 * Decode a command's fixed uint32 fields from the bytes after its 8-byte
 * header. Undefined for commands without a fixed layout; null when truncated.
 */
export const decodeMachoFixedWordFields = (command, fieldBytes, littleEndian) => {
    const names = FIXED_WORD_FIELDS.get(command);
    return names === undefined
        ? undefined
        : decodeMachoWordFields(names, fieldBytes, littleEndian);
};
const decodeMachoWordFields = (names, fieldBytes, littleEndian) => {
    if (fieldBytes.byteLength < names.length * 4)
        return null;
    const reader = machoWordReader(fieldBytes, littleEndian);
    return Object.fromEntries(names.map((name, index) => [name, reader.u32(index * 4)]));
};
/** Typed `dyld_info_command` facts from a framed command, including its header. */
export const readMachoDyldInfoCommand = (body, littleEndian) => decodeMachoWordFields(DYLD_INFO_WORD_FIELDS, body.subarray(8), littleEndian);
/** `symtab_command` fields from an admitted command body. Null when truncated. */
export const readMachoSymtabCommand = (body, littleEndian) => {
    const fields = decodeMachoFixedWordFields(LC.SYMTAB, body.subarray(8), littleEndian);
    if (fields === null || fields === undefined)
        return null;
    const { symoff, nsyms, stroff, strsize } = fields;
    if (symoff === undefined ||
        nsyms === undefined ||
        stroff === undefined ||
        strsize === undefined)
        return null;
    return { symoff, nsyms, stroff, strsize };
};
/** Admit slice-relative LC_SYMTAB ranges before applying a consumer's scan allowance. */
export const admitMachoSymtabRanges = ({ symoff, nsyms, stroff, strsize }, wide, sliceSize) => {
    const width = wide ? 16 : 12;
    const symbolsEnd = symoff + nsyms * width;
    const stringsEnd = stroff + strsize;
    return symbolsEnd <= sliceSize && stringsEnd <= sliceSize
        ? { width, symbolsEnd, stringsEnd }
        : null;
};
/**
 * `linkedit_data_command` fields from an admitted command body. Null when
 * truncated or when `command` does not use the linkedit_data_command layout.
 */
export const readMachoLinkeditDataCommand = (command, body, littleEndian) => {
    const fields = decodeMachoFixedWordFields(command, body.subarray(8), littleEndian);
    if (fields === null || fields === undefined)
        return null;
    const { dataoff, datasize } = fields;
    if (dataoff === undefined || datasize === undefined)
        return null;
    return { dataOffset: dataoff, dataSize: datasize };
};
/** Locate an lc_str payload within one admitted command; callers own text interpretation. */
export const readMachoCommandStringBytes = (body, minimumOffset, littleEndian) => {
    if (body.byteLength < 12)
        return err({
            _tag: "InvalidMachoCommandString",
            reason: "truncated-offset",
        });
    const reader = machoWordReader(body, littleEndian);
    const offset = reader.u32(8);
    if (offset < minimumOffset || offset >= body.byteLength)
        return err({
            _tag: "InvalidMachoCommandString",
            reason: "invalid-offset",
            offset,
        });
    const end = body.indexOf(0, offset);
    if (end < 0)
        return err({ _tag: "InvalidMachoCommandString", reason: "unterminated" });
    return ok({ offset, bytes: body.subarray(offset, end) });
};
