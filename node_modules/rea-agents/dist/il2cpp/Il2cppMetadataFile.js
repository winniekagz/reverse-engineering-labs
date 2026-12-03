import { BinaryReader } from "../domain/binaryContainer.js";
import { strictUtf8Decoder } from "../domain/strictUtf8.js";
import { checkRange, checkedSectionCount, readIndex, Il2cppMetadataFormatFailure, IL2CPP_METADATA_FORMAT, } from "./Il2cppMetadataFormat.js";
import { IL2CPP_METADATA_VERSIONS, il2cppMetadataSectionNames, } from "../domain/il2cpp/il2cppMetadata.js";
import { IL2CPP_METADATA_PREFIX_BYTES, observeIl2cppMetadataHeaderPrefix, } from "../domain/il2cpp/il2cppMetadataHeaderPrefix.js";
import { firstIl2cppSectionIssue, readIl2cppSectionTable, } from "./Il2cppMetadataSectionTable.js";
import { firstDeclaringTypeCycle } from "../domain/il2cpp/il2cppDeclaringTypes.js";
import { readIl2cppMembers, readIl2cppMemberTables, } from "./Il2cppMetadataMembers.js";
import { invariantViolation } from "../domain/internalInvariant.js";
const NESTED_TYPE_ENTRY_BYTES = 4;
const VERSION_LAYOUTS = {
    27: {
        indexing: "fixed",
        typeDefinitionTypeIndices: 4,
        methodReturnParameterToken: false,
    },
    24: {
        indexing: "fixed",
        typeDefinitionTypeIndices: 5,
        methodReturnParameterToken: false,
    },
    29: {
        indexing: "fixed",
        typeDefinitionTypeIndices: 4,
        methodReturnParameterToken: false,
    },
    31: {
        indexing: "fixed",
        typeDefinitionTypeIndices: 4,
        methodReturnParameterToken: true,
    },
    39: {
        indexing: "counted",
        typeDefinitionTypeIndices: 3,
        methodReturnParameterToken: true,
    },
};
const sectionEntryBytes = (layout) => layout.indexing === "counted" ? 12 : 8;
/** Magic, version and one entry per section. */
export const il2cppMetadataHeaderBytes = (version) => IL2CPP_METADATA_PREFIX_BYTES +
    il2cppMetadataSectionNames(version).length *
        sectionEntryBytes(VERSION_LAYOUTS[version]);
const isSupportedVersion = (value) => IL2CPP_METADATA_VERSIONS.includes(value);
/** Width the runtime selects for an index into a collection of this many entries. */
export const il2cppIndexWidth = (entries) => entries <= 0xff ? 1 : entries <= 0xffff ? 2 : 4;
/** Record sizes implied by the index widths of one metadata version. */
export const il2cppMetadataRecordBytes = (widths, version) => {
    const layout = VERSION_LAYOUTS[version];
    return {
        // Two string indices, the type indices, a generic container index,
        // flags, eight int32 starts, eight uint16 counts, bitfield and token.
        typeDefinitions: 68 +
            layout.typeDefinitionTypeIndices * widths.type +
            widths.generic_container,
        // Name, assembly, two type-definition starts with uint32 counts, entry
        // point, token, custom-attribute start and count.
        images: 32 + 2 * widths.type_definition,
        // Name, declaring type, return type, optional return token, parameter
        // start, generic container, token and four uint16 fields.
        methods: 16 +
            (layout.methodReturnParameterToken ? 4 : 0) +
            widths.type_definition +
            widths.type +
            widths.parameter +
            widths.generic_container,
    };
};
const isIndexWidth = (value) => value === 1 || value === 2 || value === 4;
const readHeader = (bytes) => {
    const prefix = observeIl2cppMetadataHeaderPrefix(bytes);
    if (prefix.kind !== "il2cpp")
        throw new Il2cppMetadataFormatFailure("unrecognized-magic", "the file does not start with the IL2CPP global-metadata magic 0xFAB11BAF; encrypted or non-metadata inputs are not decoded");
    if (prefix.version === null)
        throw new Il2cppMetadataFormatFailure("truncated-header", `the file has ${bytes.length} bytes, fewer than the 8-byte magic/version prefix; the metadata version is unknown`);
    const { magic, version } = prefix;
    if (!isSupportedVersion(version))
        throw new Il2cppMetadataFormatFailure("unsupported-version", `metadata version ${version} is not supported; versions ${IL2CPP_METADATA_VERSIONS.join(", ")} are decoded`);
    const headerBytes = il2cppMetadataHeaderBytes(version);
    if (bytes.length < headerBytes)
        throw new Il2cppMetadataFormatFailure("truncated-header", `the file has ${bytes.length} bytes, fewer than the ${headerBytes}-byte version ${version} header`);
    const entryBytes = sectionEntryBytes(VERSION_LAYOUTS[version]);
    const sections = readIl2cppSectionTable(bytes, il2cppMetadataSectionNames(version), entryBytes);
    return { magic, version, headerBytes, sections };
};
const checkSections = (bytes, headerBytes, sections) => {
    const first = sections[0];
    if (first?.offset !== headerBytes)
        throw new Il2cppMetadataFormatFailure("unexpected-header-size", `stringLiterals starts at ${String(first?.offset)}, not immediately after the ${headerBytes}-byte header`);
    const issue = firstIl2cppSectionIssue(sections, headerBytes, bytes.length);
    if (issue === undefined)
        return;
    if (issue.kind === "overlap") {
        const { previous, current } = issue;
        throw new Il2cppMetadataFormatFailure("section-overlap", `section ${previous.name} [${previous.offset}, ${previous.offset + previous.size}) overlaps ${current.name} starting at ${current.offset}`);
    }
    const { section } = issue;
    throw new Il2cppMetadataFormatFailure("section-out-of-bounds", issue.kind === "header"
        ? `section ${section.name} starts at ${section.offset}, inside the ${headerBytes}-byte header`
        : `section ${section.name} (offset ${section.offset}, size ${section.size}, count ${String(section.count)}) is negative or extends past the ${bytes.length}-byte file`);
};
/** A counted header's entry count; fixed headers record none. */
const headerCount = (section) => {
    if (section.count === null)
        throw invariantViolation(`section ${section.name} has no header count`);
    return section.count;
};
/** Record size from a counted header; null for an empty section. */
const recordBytes = (section) => {
    const count = headerCount(section);
    if (count === 0) {
        if (section.size !== 0)
            throw new Il2cppMetadataFormatFailure("record-size-mismatch", `section ${section.name} declares ${section.size} bytes for zero records`);
        return null;
    }
    if (section.size === 0)
        throw new Il2cppMetadataFormatFailure("record-size-mismatch", `section ${section.name} declares ${count} records with no bytes`);
    if (section.size % count !== 0)
        throw new Il2cppMetadataFormatFailure("record-size-mismatch", `section ${section.name} size ${section.size} is not a whole multiple of its ${count} records`);
    return section.size / count;
};
const FIXED_WIDTHS = {
    type_definition: 4,
    generic_container: 4,
    parameter: 4,
    type: 4,
    type_width_source: "fixed-width-version",
};
const GENERIC_CONTAINER_RECORD_BYTES = 16;
const resolveCountedTables = (section, genericContainerCount) => {
    const type_definition = il2cppIndexWidth(headerCount(section("typeDefinitions")));
    const generic_container = il2cppIndexWidth(genericContainerCount);
    // TypeIndex counts native types, so its width is recovered from records.
    const interfaceOffset = recordBytes(section("interfaceOffsets"));
    let type;
    let type_width_source;
    if (interfaceOffset !== null) {
        type = interfaceOffset - 4;
        type_width_source = "interface-offsets-record";
    }
    else {
        const typeDefinition = recordBytes(section("typeDefinitions"));
        type =
            typeDefinition === null
                ? Number.NaN
                : (typeDefinition - 68 - generic_container) / 3;
        type_width_source = "type-definition-record";
    }
    if (!isIndexWidth(type))
        throw new Il2cppMetadataFormatFailure("type-index-width", `the ${type_width_source} does not imply a 1-, 2- or 4-byte TypeIndex`);
    const members = readIl2cppMemberTables({
        typeIndexWidth: type,
        indexing: "counted",
        section,
    });
    const widths = {
        type_definition,
        generic_container,
        parameter: il2cppIndexWidth(members.counts.parameters),
        type,
        type_width_source,
    };
    return { widths, members };
};
/** Record counts checked against the record sizes the widths imply. */
const recordCounts = (version, section, expected, widths, genericContainers) => {
    const genericParameters = checkedSectionCount(section("genericParameters"), widths.generic_container + 12);
    if (VERSION_LAYOUTS[version].indexing === "fixed")
        checkedSectionCount(section("interfaceOffsets"), widths.type + 4);
    const names = ["typeDefinitions", "images", "methods"];
    const sized = Object.fromEntries(names.map((name) => [
        name,
        checkedSectionCount(section(name), expected[name]),
    ]));
    return {
        ...sized,
        nestedTypes: checkedSectionCount(section("nestedTypes"), NESTED_TYPE_ENTRY_BYTES),
        genericContainers,
        genericParameters,
    };
};
/**
 * Decode NUL-terminated UTF-8 names once each from the strings section. Indices
 * are byte offsets and may refer to a suffix of another stored name. Bounds,
 * termination, UTF-8 validity, and the total decoding budget remain enforced.
 */
const createStringReader = (bytes, strings, beforeText) => {
    const stringEnd = strings.offset + strings.size;
    const pool = bytes.subarray(strings.offset, stringEnd);
    const decoder = strictUtf8Decoder("preserve");
    const cache = new Map();
    return (index, label) => {
        const cached = cache.get(index);
        if (cached !== undefined)
            return cached;
        const end = index < 0 || index >= pool.length ? -1 : pool.indexOf(0, index);
        if (end === -1)
            throw new Il2cppMetadataFormatFailure("invalid-string", `${label} string index ${index} has no terminated entry inside the ${strings.size}-byte string section`);
        beforeText?.(end - index);
        let value;
        try {
            value = decoder.decode(pool.subarray(index, end));
        }
        catch (cause) {
            throw new Il2cppMetadataFormatFailure("invalid-string", `${label} string index ${index} is not valid UTF-8`, { cause });
        }
        cache.set(index, value);
        return value;
    };
};
function* readImages({ reader, section, widths, recordBytes: sizes, counts, readString, onRow, }) {
    const images = section("images");
    const typeTotal = counts.typeDefinitions;
    const width = widths.type_definition;
    const result = [];
    for (let index = 0; index < counts.images; index++) {
        if (index % 256 === 0)
            yield;
        const at = images.offset + index * sizes.images;
        const image = {
            name: readString(reader.i32(at), `image ${index} name`),
            type_start: readIndex(reader, at + 8, width),
            type_count: reader.u32(at + 8 + width),
        };
        checkRange(`image ${index} types`, image.type_start, image.type_count, typeTotal);
        onRow?.(image);
        result.push(image);
    }
    return result;
}
/** Record each type's enclosing type from its declaring type's nestedTypes range. */
function* assignNesting({ reader, section, counts }, types) {
    let work = 0;
    const nestedTypes = section("nestedTypes");
    for (const [index, type] of types.entries()) {
        if (work++ % 256 === 0)
            yield;
        checkRange(`type ${index} nested types`, type.nested_type_start, type.nested_type_count, counts.nestedTypes);
        for (let offset = 0; offset < type.nested_type_count; offset += 1) {
            if (work++ % 256 === 0)
                yield;
            const nested = reader.i32(nestedTypes.offset +
                (type.nested_type_start + offset) * NESTED_TYPE_ENTRY_BYTES);
            const target = types[nested];
            if (target === undefined)
                throw new Il2cppMetadataFormatFailure("index-out-of-range", `type ${index} lists nested type ${nested} outside the ${types.length} type definitions`);
            if (nested === index)
                throw new Il2cppMetadataFormatFailure("nested-type-conflict", `type ${index} lists itself as a nested type`);
            if (target.declaring_type !== -1)
                throw new Il2cppMetadataFormatFailure("nested-type-conflict", `type ${nested} is listed as nested in type ${index} and type ${target.declaring_type}`);
            target.declaring_type = index;
        }
    }
    yield* rejectNestingCycles(types);
}
/** Each enclosing chain must reach a top-level type. */
function* rejectNestingCycles(types) {
    const cycle = yield* firstDeclaringTypeCycle(types);
    if (cycle !== null)
        throw new Il2cppMetadataFormatFailure("nested-type-conflict", `type ${cycle} is nested inside itself through its declaring types`);
}
function* readTypes(tables) {
    const { reader, section, widths, recordBytes: sizes, counts } = tables;
    const { readString, typeDefinitionTypeIndices } = tables;
    const typeDefinitions = section("typeDefinitions");
    const methodTotal = counts.methods;
    const types = [];
    const memberRanges = {
        fields: [],
        properties: [],
        events: [],
    };
    const genericContainerCount = tables.linkFacts === undefined ? 0 : tables.counts.genericContainers;
    for (let index = 0; index < counts.typeDefinitions; index++) {
        if (index % 256 === 0)
            yield;
        const at = typeDefinitions.offset + index * sizes.typeDefinitions;
        // int32 starts follow both string indices, the type indices, the
        // generic container index and flags.
        const starts = at +
            12 +
            typeDefinitionTypeIndices * widths.type +
            widths.generic_container;
        if (tables.linkFacts !== undefined) {
            const genericContainerIndex = readTypeGenericContainer(tables, index);
            if (genericContainerIndex < -1 ||
                genericContainerIndex >= genericContainerCount)
                throw new Il2cppMetadataFormatFailure("index-out-of-range", `type ${index} generic container ${genericContainerIndex} is outside the ${genericContainerCount} available rows`);
            if (genericContainerIndex !== -1) {
                const argumentCount = readGenericContainer(tables, genericContainerIndex).count;
                if (argumentCount < 0)
                    throw new Il2cppMetadataFormatFailure("index-out-of-range", `type ${index} generic container ${genericContainerIndex} has negative argument count ${argumentCount}`);
                tables.linkFacts.genericTypeArgumentCounts[index] = argumentCount;
            }
        }
        const countsAt = starts + 32;
        const type = {
            name: readString(reader.i32(at), `type ${index} name`),
            namespace: readString(reader.i32(at + 4), `type ${index} namespace`),
            method_start: reader.i32(starts + 4),
            method_count: reader.u16(countsAt),
            nested_type_start: reader.i32(starts + 16),
            nested_type_count: reader.u16(countsAt + 8),
            declaring_type: -1,
        };
        checkRange(`type ${index} methods`, type.method_start, type.method_count, methodTotal);
        memberRanges.fields.push({
            start: reader.i32(starts),
            count: reader.u16(countsAt + 4),
        });
        memberRanges.events.push({
            start: reader.i32(starts + 8),
            count: reader.u16(countsAt + 6),
        });
        memberRanges.properties.push({
            start: reader.i32(starts + 12),
            count: reader.u16(countsAt + 2),
        });
        tables.onRow?.(type);
        types.push(type);
    }
    yield* assignNesting(tables, types);
    return { types, memberRanges };
}
function* readMethods({ reader, section, widths, recordBytes: sizes, counts, readString, methodReturnParameterToken, linkFacts, onRow, }) {
    const methods = section("methods");
    const typeTotal = counts.typeDefinitions;
    const result = [];
    const parameterRanges = [];
    for (let index = 0; index < counts.methods; index++) {
        if (index % 256 === 0)
            yield;
        const at = methods.offset + index * sizes.methods;
        const method = {
            name: readString(reader.i32(at), `method ${index} name`),
            declaring_type: readIndex(reader, at + 4, widths.type_definition),
        };
        if (method.declaring_type < -1 || method.declaring_type >= typeTotal)
            throw new Il2cppMetadataFormatFailure("index-out-of-range", `method ${index} declares type ${method.declaring_type} outside the ${typeTotal} type definitions`);
        if (linkFacts !== undefined) {
            const returnAt = at + 4 + widths.type_definition;
            linkFacts.returnTypes[index] = readIndex(reader, returnAt, widths.type);
            linkFacts.methodTokens[index] = reader.u32(at +
                methodContainerAt({ widths, methodReturnParameterToken }) +
                widths.generic_container);
        }
        parameterRanges.push({
            start: readIndex(reader, at +
                4 +
                widths.type_definition +
                widths.type +
                (methodReturnParameterToken ? 4 : 0), widths.parameter),
            count: reader.u16(at + sizes.methods - 2),
        });
        onRow?.(method);
        result.push(method);
    }
    return { methods: result, parameterRanges };
}
/**
 * Type method ranges and method declaring types must agree in both
 * directions, so a damaged range cannot strand or misattribute a method.
 */
function* checkMethodOwners(types, methods) {
    let work = 0;
    for (const [index, type] of types.entries()) {
        if (work++ % 256 === 0)
            yield;
        for (let offset = 0; offset < type.method_count; offset += 1) {
            if (work++ % 256 === 0)
                yield;
            const method = type.method_start + offset;
            const declaring = methods[method].declaring_type;
            if (declaring !== index)
                throw new Il2cppMetadataFormatFailure("declaring-type-mismatch", `method ${method} is in type ${index}'s range but declares type ${declaring}`);
        }
    }
    for (const [index, method] of methods.entries()) {
        if (work++ % 256 === 0)
            yield;
        const owner = types[method.declaring_type];
        if (owner !== undefined &&
            (index < owner.method_start ||
                index >= owner.method_start + owner.method_count))
            throw new Il2cppMetadataFormatFailure("declaring-type-mismatch", `method ${index} declares type ${method.declaring_type} but is outside its method range`);
    }
}
/**
 * Native linking reads each image's methods by MethodDef row, so every method
 * an image owns must carry a nonzero MethodDef token that no other method in
 * that image uses. The images and tokens are both this file's own records, so
 * a violation makes the metadata malformed whichever binary is selected.
 * Reuse across images is allowed: each image numbers its own rows.
 */
function* checkMethodTokens(images, types, methodTokens) {
    let work = 0;
    for (const image of images) {
        const methodByRow = new Map();
        for (let offset = 0; offset < image.type_count; offset++) {
            const type = types[image.type_start + offset];
            if (work++ % 256 === 0)
                yield;
            for (let index = 0; index < type.method_count; index++) {
                if (work++ % 256 === 0)
                    yield;
                const method = type.method_start + index;
                const token = methodTokens[method];
                const row = token & 0xffffff;
                if (token >>> 24 !== 0x06 || row === 0)
                    throw new Il2cppMetadataFormatFailure("invalid-method-definition-token", `method ${method} in image ${image.name} has token 0x${token.toString(16)}, which is not a MethodDef row`);
                const earlier = methodByRow.get(row);
                if (earlier !== undefined)
                    throw new Il2cppMetadataFormatFailure("invalid-method-definition-token", `methods ${earlier} and ${method} in image ${image.name} share MethodDef token 0x${token.toString(16)}`);
                methodByRow.set(row, method);
            }
        }
    }
}
/** Each type belongs to at most one image. */
function* checkImageRanges(images) {
    const ranges = [];
    for (let index = 0; index < images.length; index++) {
        if (index % 256 === 0)
            yield;
        const image = images[index];
        if (image.type_count > 0)
            ranges.push({
                start: image.type_start,
                end: image.type_start + image.type_count,
                index,
            });
    }
    ranges.sort((left, right) => left.start - right.start);
    for (let at = 1; at < ranges.length; at++) {
        if (at % 256 === 0)
            yield;
        const previous = ranges[at - 1];
        const current = ranges[at];
        if (previous.end > current.start)
            throw new Il2cppMetadataFormatFailure("image-range-overlap", `image ${previous.index} types [${previous.start}, ${previous.end}) overlap image ${current.index} starting at type ${current.start}`);
    }
}
/** Byte offset of GenericContainerIndex in a method record; the token follows. */
const methodContainerAt = ({ widths, methodReturnParameterToken, }) => 4 +
    widths.type_definition +
    widths.type +
    (methodReturnParameterToken ? 4 : 0) +
    widths.parameter;
/** Raw row interpretation; callers own index and layout admission. */
const readTypeGenericContainer = (tables, index) => readIndex(tables.reader, tables.section("typeDefinitions").offset +
    index * tables.recordBytes.typeDefinitions +
    8 +
    tables.typeDefinitionTypeIndices * tables.widths.type, tables.widths.generic_container);
/** ownerIndex, type_argc, is_method and genericParameterStart are int32. */
const readGenericContainer = (tables, index) => {
    const at = tables.section("genericContainers").offset +
        index * GENERIC_CONTAINER_RECORD_BYTES;
    return {
        count: tables.reader.i32(at + 4),
        parameterStart: tables.reader.i32(at + 12),
    };
};
/** Type and method container indices and container records, read on demand. */
const createGenericContainerReaders = (tables) => {
    const typeCount = tables.counts.typeDefinitions;
    const containerCount = tables.indexing === "counted" ? 0 : tables.counts.genericContainers;
    const inRange = (index, count) => Number.isInteger(index) && index >= 0 && index < count;
    const methods = tables.section("methods"), methodCount = tables.counts.methods, methodBytes = tables.recordBytes.methods, methodAt = methodContainerAt(tables);
    return {
        methodGenericContainer: (index) => !inRange(index, methodCount)
            ? undefined
            : readIndex(tables.reader, methods.offset + index * methodBytes + methodAt, tables.widths.generic_container),
        typeGenericContainer: (index) => tables.indexing === "counted" || !inRange(index, typeCount)
            ? undefined
            : readTypeGenericContainer(tables, index),
        genericContainer: (index) => !inRange(index, containerCount)
            ? undefined
            : readGenericContainer(tables, index),
    };
};
/** Own the row layout once; unused generic names allocate no arrays or strings. */
const createGenericParameterReader = (tables) => {
    const parameters = tables.section("genericParameters"), width = tables.widths.generic_container + 12;
    const count = tables.counts.genericParameters;
    return (index) => {
        if (!Number.isInteger(index) || index < 0 || index >= count)
            return undefined;
        return tables.readString(tables.reader.i32(parameters.offset + index * width + tables.widths.generic_container), `generic parameter ${index} name`);
    };
};
/** Decode image, type, method and member names and string literals without native binaries or decryption. */
export function* readIl2cppMetadataSteps(bytes, options = {}) {
    return (yield* readMetadataCoreSteps(bytes, options, false)).metadata;
}
/** Decode metadata and retain the typed row facts used for native linking. */
export function* readIl2cppMetadataForLinkingSteps(bytes, options = {}) {
    const parsed = yield* readMetadataCoreSteps(bytes, options, true);
    if (parsed.link === undefined)
        throw invariantViolation("Native metadata reader did not retain requested linking facts");
    return { metadata: parsed.metadata, link: parsed.link };
}
function* readMetadataCoreSteps(bytes, options, linking) {
    const { magic, version, headerBytes, sections } = readHeader(bytes);
    checkSections(bytes, headerBytes, sections);
    const byName = new Map(sections.map((entry) => [entry.name, entry]));
    const section = (name) => byName.get(name);
    const layout = VERSION_LAYOUTS[version];
    const genericContainers = checkedSectionCount(section("genericContainers"), GENERIC_CONTAINER_RECORD_BYTES);
    const counted = layout.indexing === "counted"
        ? resolveCountedTables(section, genericContainers)
        : undefined;
    const widths = counted?.widths ?? FIXED_WIDTHS;
    const expected = il2cppMetadataRecordBytes(widths, version);
    let tables = {
        reader: new BinaryReader(bytes, true, IL2CPP_METADATA_FORMAT),
        section,
        widths,
        recordBytes: expected,
        counts: recordCounts(version, section, expected, widths, genericContainers),
        typeDefinitionTypeIndices: layout.typeDefinitionTypeIndices,
        indexing: layout.indexing,
        methodReturnParameterToken: layout.methodReturnParameterToken,
        readString: createStringReader(bytes, section("strings"), options.beforeText),
        members: counted?.members ??
            readIl2cppMemberTables({
                typeIndexWidth: widths.type,
                indexing: layout.indexing,
                section,
            }),
        beforeText: options.beforeText,
        onRow: options.onRow,
    };
    options.beforeRows?.({
        images: tables.counts.images,
        types: tables.counts.typeDefinitions,
        methods: tables.counts.methods,
        ...tables.members.counts,
    });
    if (linking)
        tables = {
            ...tables,
            linkFacts: {
                methodTokens: new Uint32Array(tables.counts.methods),
                returnTypes: new Int32Array(tables.counts.methods),
                fieldTypes: new Int32Array(tables.members.counts.fields),
                parameterTypes: new Int32Array(tables.members.counts.parameters),
                genericTypeArgumentCounts: new Int32Array(tables.counts.typeDefinitions),
                genericParameterName: createGenericParameterReader(tables),
                ...createGenericContainerReaders(tables),
            },
        };
    yield;
    const images = yield* readImages(tables);
    yield* checkImageRanges(images);
    const { types, memberRanges } = yield* readTypes(tables);
    const { methods, parameterRanges } = yield* readMethods(tables);
    yield* checkMethodOwners(types, methods);
    if (tables.linkFacts !== undefined)
        yield* checkMethodTokens(images, types, tables.linkFacts.methodTokens);
    const members = yield* readIl2cppMembers(tables, {
        ...memberRanges,
        parameters: parameterRanges,
    });
    return {
        metadata: {
            magic,
            metadata_version: version,
            index_widths: widths,
            sections,
            images,
            types,
            methods,
            ...members,
        },
        link: tables.linkFacts,
    };
}
