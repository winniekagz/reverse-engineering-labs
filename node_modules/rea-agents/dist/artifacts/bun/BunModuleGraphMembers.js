import { DEFAULT_BUN_READER_LIMITS, } from "../../domain/artifactReaderLimits.js";
import { isStrictUtf8 } from "../../domain/strictUtf8.js";
import { BinaryReader } from "../../domain/binaryContainer.js";
import { setImmediate } from "node:timers/promises";
import { ArtifactReaderFailure } from "../../resources/index.js";
import { BUN_RECORD_BYTES_1_3_3, BUN_RECORD_BYTES_1_3_9, bunMetadataBytesLimit, bunFormatFailure, bunModuleCountLimit, readPointer, } from "./BunModuleGraphLayout.js";
/**
 * Loader discriminants are append-only in Bun 1.4.4 `src/ast/loader.rs`.
 * Unknown ids stay raw. The stale C header value for TOML is not used.
 */
const LOADERS = [
    "jsx",
    "js",
    "ts",
    "tsx",
    "css",
    "file",
    "json",
    "jsonc",
    "toml",
    "wasm",
    "napi",
    "base64",
    "dataurl",
    "text",
    "bunsh",
    "sqlite",
    "sqlite-embedded",
    "html",
    "yaml",
    "json5",
    "md",
    "xml",
];
const MODULE_FORMATS = ["none", "esm", "cjs"];
const SIDES = ["server", "client"];
/**
 * Decode one located payload. Record size is selected by which known layout
 * is structurally valid. An unknown or ambiguous size is unsupported, not a
 * malformed graph. Flag bits stay raw: Bun 1.3 and 1.4 reuse the low bits.
 */
export const decodeBunModuleGraph = async (graph, limits = DEFAULT_BUN_READER_LIMITS) => {
    const { data } = graph;
    const table = graph.modules;
    if (!pointerFits(data, table))
        throw bunFormatFailure("modules pointer exceeds the Bun module graph");
    if (table.length === 0)
        throw unsupported("the module table is empty");
    const candidates = recordSizes(table.length);
    if (candidates.length === 0)
        throw unsupported(`record table length ${String(table.length)} matches no known revision`);
    // Count admission precedes table allocation, independently of payload size.
    if (candidates.every((size) => table.length / size > limits.module_count))
        throw bunModuleCountLimit(table.length / Math.max(...candidates), limits);
    const records = await data.read(table.offset, table.length);
    let recordBytes = candidates[0];
    if (candidates.length > 1) {
        const assessments = [];
        for (const recordBytes of candidates)
            assessments.push({
                recordBytes,
                failure: await assessLayout(graph, records, recordBytes, limits),
            });
        // A budget refusal leaves that layout unexamined, not structurally invalid.
        // Do not let a smaller module allowance choose another revision's records.
        for (const { failure } of assessments)
            if (failure?.reason === "limit")
                throw failure;
        const valid = assessments.filter((item) => item.failure === null);
        if (valid.length > 1)
            throw unsupported(`record table length ${String(table.length)} matches more than one known revision`);
        const selected = valid[0] ?? assessments[0];
        if (selected === undefined || selected.failure !== null)
            throw (selected?.failure ??
                unsupported(`record table length ${String(table.length)} matches no known revision`));
        recordBytes = selected.recordBytes;
    }
    const count = table.length / recordBytes;
    if (graph.entryPointId >= count)
        throw bunFormatFailure(`entry_point_id ${String(graph.entryPointId)} is outside the module table`);
    const revision = recordBytes === BUN_RECORD_BYTES_1_3_9 ? "bun-1.3.9" : "bun-1.3.3";
    if (!pointerFits(data, graph.compileExecArgv))
        throw bunFormatFailure("compile_exec_argv pointer exceeds the Bun module graph");
    const modules = [];
    // Bound repeated pointer expansion before decoding strings. JSON escaping and
    // UTF-16 strings can expand each source byte; aliased names count per record.
    let retained = graph.compileExecArgv.length * 6;
    if (retained > limits.representation_bytes)
        throw bunMetadataBytesLimit(retained, limits);
    for (let index = 0; index < count; index += 1) {
        const record = readRecord(records, index, recordBytes);
        retained += 512 + readPointer(record, 0).length * 6;
        if (recordBytes === BUN_RECORD_BYTES_1_3_9)
            retained += readPointer(record, 40).length * 6;
        if (retained > limits.representation_bytes)
            throw bunMetadataBytesLimit(retained, limits);
        if (index % 256 === 0)
            await setImmediate();
        if (candidates.length === 1) {
            const failure = await recordPointerFailure(data, record, recordBytes, false);
            if (failure !== null)
                throw failure;
        }
        modules.push(await decodeRecord(data, record, index, revision));
    }
    return {
        revision,
        entryPointId: graph.entryPointId,
        flags: graph.flags,
        compileExecArgv: textFact(await readNul(data, graph.compileExecArgv, "compile_exec_argv"), true),
        modules,
    };
};
const recordSizes = (length) => {
    const sizes = [];
    if (length % BUN_RECORD_BYTES_1_3_3 === 0)
        sizes.push(BUN_RECORD_BYTES_1_3_3);
    if (length % BUN_RECORD_BYTES_1_3_9 === 0)
        sizes.push(BUN_RECORD_BYTES_1_3_9);
    return sizes;
};
const readRecord = (records, index, width) => new BinaryReader(records.subarray(index * width, (index + 1) * width), true, "bun-standalone");
const assessLayout = async (graph, records, recordBytes, limits) => {
    const { data, entryPointId } = graph;
    const count = records.length / recordBytes;
    if (entryPointId >= count)
        return bunFormatFailure(`entry_point_id ${String(entryPointId)} is outside the module table`);
    // An invalid prefix can disprove an over-budget interpretation without
    // walking its remaining records. A wholly valid prefix cannot prove it.
    for (let index = 0; index < Math.min(count, limits.module_count); index += 1) {
        const record = readRecord(records, index, recordBytes);
        if (index % 256 === 0)
            await setImmediate();
        const failure = await recordPointerFailure(data, record, recordBytes);
        if (failure !== null)
            return failure;
    }
    if (count > limits.module_count)
        return bunModuleCountLimit(count, limits);
    return null;
};
const recordPointerFailure = async (data, record, recordBytes, verifyTextNuls = true) => {
    const fields = recordBytes === BUN_RECORD_BYTES_1_3_9
        ? [
            [0, true, "name"],
            [8, true, "contents"],
            [16, false, "sourcemap"],
            [24, false, "bytecode"],
            [32, false, "module_info"],
            [40, true, "bytecode_origin"],
        ]
        : [
            [0, true, "name"],
            [8, true, "contents"],
            [16, false, "sourcemap"],
            [24, false, "bytecode"],
        ];
    for (const [offset, nul, label] of fields) {
        const failure = await pointerFailure(data, readPointer(record, offset), nul && (verifyTextNuls || offset === 8), label);
        if (failure !== null)
            return failure;
    }
    return null;
};
const decodeRecord = async (data, record, index, revision) => {
    const wide = revision === "bun-1.3.9";
    const metadataAt = wide ? 48 : 32;
    const bytes = record.bytes;
    const encoding = bytes[metadataAt] ?? 0;
    const loader = bytes[metadataAt + 1] ?? 0;
    const moduleFormat = bytes[metadataAt + 2] ?? 0;
    const side = bytes[metadataAt + 3] ?? 0;
    const name = await readNul(data, readPointer(record, 0), "name");
    const contents = readPointer(record, 8);
    const sourcemap = optionalRange(readPointer(record, 16));
    const bytecode = optionalRange(readPointer(record, 24));
    const moduleInfo = wide ? optionalRange(readPointer(record, 32)) : null;
    const origin = wide
        ? textFact(await readNul(data, readPointer(record, 40), "bytecode_origin"), false)
        : null;
    // Discriminant 2 was an unused Utf8 slot. Bun 1.4.4 reuses it, on the
    // 52-byte record only, for little-endian UTF-16. No version discriminator
    // distinguishes these meanings, so keep the wide layout value unnamed.
    const encodingName = encoding === 2
        ? wide
            ? null
            : "utf8"
        : named(["binary", "latin1"], encoding);
    return {
        index,
        nameText: textFact(name, true),
        contents: { offset: contents.offset, length: contents.length },
        sourcemap,
        bytecode,
        moduleInfo,
        bytecodeOrigin: origin === null || (origin.text === null && origin.hex === null)
            ? null
            : origin,
        encoding,
        encodingName,
        loader,
        loaderName: named(LOADERS, loader),
        moduleFormat,
        moduleFormatName: named(MODULE_FORMATS, moduleFormat),
        side,
        sideName: named(SIDES, side),
    };
};
const optionalRange = (pointer) => pointer.length === 0
    ? null
    : { offset: pointer.offset, length: pointer.length };
const named = (table, value) => table[value] ?? null;
const textFact = (bytes, emptyIsText) => {
    if (bytes.length === 0)
        return emptyIsText ? { text: "", hex: null } : { text: null, hex: null };
    if (isStrictUtf8(bytes))
        return { text: bytes.toString("utf8"), hex: null };
    return { text: null, hex: bytes.toString("hex") };
};
const readNul = async (data, pointer, label) => {
    const end = pointer.offset + pointer.length;
    if (!pointerFits(data, pointer) || (pointer.length > 0 && end >= data.length))
        throw bunFormatFailure(`${label} pointer exceeds the Bun module graph`);
    const bytes = await data.read(pointer.offset, pointer.length + (pointer.length > 0 ? 1 : 0));
    if (pointer.length > 0 && bytes[pointer.length] !== 0)
        throw bunFormatFailure(`${label} is missing its terminating NUL`);
    return bytes.subarray(0, pointer.length);
};
const pointerFits = (data, pointer) => pointer.offset <= data.length &&
    pointer.offset + pointer.length <= data.length;
const pointerFailure = async (data, pointer, nul, label) => {
    const end = pointer.offset + pointer.length;
    if (pointer.offset > data.length || end > data.length)
        return bunFormatFailure(`${label} pointer exceeds the Bun module graph`);
    if (!nul || pointer.length === 0)
        return null;
    if (end >= data.length)
        return bunFormatFailure(`${label} pointer exceeds the Bun module graph`);
    if ((await data.read(end, 1))[0] !== 0)
        return bunFormatFailure(`${label} is missing its terminating NUL`);
    return null;
};
const unsupported = (detail) => new ArtifactReaderFailure("unavailable", `Bun standalone module graph layout is unsupported: ${detail}`);
