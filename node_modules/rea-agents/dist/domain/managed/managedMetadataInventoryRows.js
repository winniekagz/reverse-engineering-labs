import { BinaryReader } from "../binaryContainer.js";
import { decodeStrictUtf8 } from "../strictUtf8.js";
import { readMemberReferenceRowFacts } from "./managedMemberReferenceRows.js";
import { readTypeDefinitionRowFacts } from "./managedTypeDefinitionRows.js";
import { managedDecodeBudget } from "./managedDecodeBudget.js";
import { managedTypeReferences } from "./managedTypeReferences.js";
import { MAX_TYPE_NESTING_DEPTH } from "./managedSignatureTypeNames.js";
import { readManagedTypeNesting } from "./managedTypeNesting.js";
import { memberDeclaringTypeRowLookup } from "./managedMemberOwnership.js";
import { MANAGED_CODED_INDEXES, metadataRowOffset, } from "./managedMetadataLayout.js";
import { metadataRowCursor, readManagedCompressedUnsigned, decodeMetadataCodedIndex, metadataToken, readMetadataBlob, metadataBlobOffset, readMetadataGuid, readMetadataString, readRequiredMetadataName, } from "./managedMetadataHeaps.js";
import { managedFailure, ManagedHeapAmbiguityFailure, readManagedValue, } from "./managedReaderFailure.js";
const publicKeyIdentity = (bytes, kind, layout) => ({
    kind: bytes.length === 0 ? "none" : kind,
    byte_length: bytes.length,
    sha256: bytes.length === 0
        ? null
        : managedDecodeBudget(layout).digest(bytes, "sha256"),
    token: bytes.length === 0
        ? null
        : kind === "public-key"
            ? Buffer.from(managedDecodeBudget(layout).digest(bytes, "sha1"), "hex")
                .subarray(-8)
                .reverse()
                .toString("hex")
            : bytes.length === 8
                ? bytes.toString("hex")
                : null,
});
export const readModule = (bytes, layout, issues) => {
    const table = layout.table(0);
    if (table === undefined || table.rowCount === 0)
        return null;
    const ambiguousNames = layout.strings.kind === "ambiguous";
    // String index zero establishes a local empty value, but it cannot make
    // one of several Module rows authoritative for this ambiguous profile.
    if (ambiguousNames && table.rowCount !== 1)
        return null;
    const cursor = metadataRowCursor(bytes, layout, 0, 1);
    const generation = cursor.u16();
    const nameIndex = cursor.readIndex(layout.stringIndexSize);
    const mvidIndex = cursor.readIndex(layout.guidIndexSize);
    const encIndex = cursor.readIndex(layout.guidIndexSize);
    const encBaseIndex = cursor.readIndex(layout.guidIndexSize);
    const readName = () => readMetadataString(bytes, layout, nameIndex);
    // A unique row establishes its coordinates even when the name heap read fails.
    const name = table.rowCount === 1 ? readManagedValue(readName, issues) : readName();
    const readGuid = (index) => {
        const read = () => readMetadataGuid(bytes, layout, index);
        return ((name === undefined ? readManagedValue(read, issues) : read()) ?? null);
    };
    const facts = {
        generation,
        mvid: readGuid(mvidIndex),
        enc_id: readGuid(encIndex),
        enc_base_id: readGuid(encBaseIndex),
        token: "0x00000001",
        row_offset: table.offset,
    };
    return name === undefined
        ? { ...facts, name: null, name_index: nameIndex }
        : { ...facts, name };
};
export const readAssembly = (bytes, layout) => {
    const table = layout.table(32);
    if (table === undefined || table.rowCount === 0)
        return null;
    const cursor = metadataRowCursor(bytes, layout, 32, 1);
    const hashAlgorithm = cursor.u32();
    const version = [cursor.u16(), cursor.u16(), cursor.u16(), cursor.u16()].join(".");
    const flags = cursor.u32();
    const key = readMetadataBlob(bytes, layout, cursor.readIndex(layout.blobIndexSize));
    const name = readMetadataString(bytes, layout, cursor.readIndex(layout.stringIndexSize));
    const culture = readMetadataString(bytes, layout, cursor.readIndex(layout.stringIndexSize));
    return {
        name,
        version,
        culture: culture.length === 0 ? null : culture,
        flags,
        hash_algorithm: hashAlgorithm,
        public_key: publicKeyIdentity(key, (flags & 1) === 0 ? "public-key-token" : "public-key", layout),
        token: metadataToken(32, 1),
        row_offset: table.offset,
    };
};
/** One owner for the shared AssemblyRef prefix and column indexes. */
const assemblyReferenceHeader = (bytes, layout, row) => {
    const cursor = metadataRowCursor(bytes, layout, 35, row);
    const version = [cursor.u16(), cursor.u16(), cursor.u16(), cursor.u16()].join(".");
    return {
        cursor,
        version,
        flags: cursor.u32(),
        keyIndex: cursor.readIndex(layout.blobIndexSize),
        nameIndex: cursor.readIndex(layout.stringIndexSize),
    };
};
/** Name/token facts do not require decoding or hashing unrelated key/hash payloads. */
export const readAssemblyReferenceName = (bytes, layout, row) => {
    const { nameIndex } = assemblyReferenceHeader(bytes, layout, row);
    return {
        name: readMetadataString(bytes, layout, nameIndex),
        token: metadataToken(35, row),
        row_offset: metadataRowOffset(layout, 35, row),
    };
};
export const readAssemblyReference = (bytes, layout, row) => {
    const { cursor, version, flags, keyIndex, nameIndex } = assemblyReferenceHeader(bytes, layout, row);
    const name = readMetadataString(bytes, layout, nameIndex);
    try {
        const keyOrToken = readMetadataBlob(bytes, layout, keyIndex);
        const culture = readMetadataString(bytes, layout, cursor.readIndex(layout.stringIndexSize));
        const hashValue = readMetadataBlob(bytes, layout, cursor.readIndex(layout.blobIndexSize));
        const reference = {
            name,
            version,
            culture: culture.length === 0 ? null : culture,
            flags,
            public_key_or_token: publicKeyIdentity(keyOrToken, (flags & 1) === 0 ? "public-key-token" : "public-key", layout),
            hash_value_sha256: hashValue.length === 0
                ? null
                : managedDecodeBudget(layout).digest(hashValue, "sha256"),
            hash_value_length: hashValue.length,
            token: metadataToken(35, row),
            row_offset: metadataRowOffset(layout, 35, row),
        };
        return { name, reference };
    }
    catch (cause) {
        // The name comes from #Strings and is independent of key and hash bytes.
        if (cause instanceof ManagedHeapAmbiguityFailure)
            return { name, reference: null };
        throw cause;
    }
};
/** Resolve the display name from the same validated nesting facts used by member parsing. */
export const managedMetadataTypeNames = (bytes, layout, issues, parsedTypes, parsedReferences) => {
    const nesting = parsedTypes?.nesting ?? readManagedTypeNesting(bytes, layout, issues);
    const references = parsedReferences ?? managedTypeReferences(bytes, layout, issues);
    const definitions = new Map();
    if (parsedTypes !== undefined) {
        managedDecodeBudget(layout).reserve(parsedTypes.types.length * 128, null);
        for (const { row, type } of parsedTypes.types)
            definitions.set(row, type);
    }
    const cache = new Map();
    const depthLimit = Symbol("type-name-depth-limit");
    const resolve = (table, row, active = new Set()) => {
        const key = `${String(table)}:${String(row)}`;
        if (cache.has(key))
            return cache.get(key) ?? null;
        const descriptor = layout.table(table);
        if (descriptor === undefined || row < 1 || row > descriptor.rowCount)
            return null;
        if (active.has(key)) {
            cache.set(key, null);
            return null;
        }
        if (active.size >= MAX_TYPE_NESTING_DEPTH)
            return depthLimit;
        managedDecodeBudget(layout).reserve(128, null);
        let name;
        let namespace;
        let parentRow;
        if (table === 1) {
            const reference = references(row);
            if (reference === null || !reference.scopeValid) {
                cache.set(key, null);
                return null;
            }
            ({ name, namespace, enclosingRow: parentRow } = reference);
        }
        else {
            if (!nesting.complete) {
                cache.set(key, null);
                return null;
            }
            const parsed = definitions.get(row);
            if (parsedTypes !== undefined && parsed === undefined) {
                cache.set(key, null);
                return null;
            }
            let flags;
            if (parsed !== undefined) {
                name = parsed.name;
                namespace = parsed.namespace;
                flags = parsed.flags;
            }
            else {
                const source = readTypeDefinitionRowFacts(bytes, layout, row);
                flags = source.flags;
                name = readRequiredMetadataName(bytes, layout, "TypeDef", metadataToken(2, row), source);
                namespace = readMetadataString(bytes, layout, source.namespaceIndex);
            }
            parentRow = nesting.enclosing.get(row) ?? null;
            const isNested = (flags & 0x7) >= 2;
            if (isNested !== (parentRow !== null)) {
                cache.set(key, null);
                return null;
            }
        }
        let fullName;
        let depth = 1;
        let utf8Bytes = 0;
        const nameBytes = Buffer.byteLength(name, "utf8");
        if (parentRow === null) {
            if (namespace.length === 0) {
                fullName = name;
                utf8Bytes = nameBytes;
            }
            else {
                utf8Bytes = Buffer.byteLength(namespace, "utf8") + 1 + nameBytes;
                managedDecodeBudget(layout).reserveString(utf8Bytes, metadataRowOffset(layout, table, row));
                fullName = `${namespace}.${name}`;
            }
        }
        else {
            const parents = new Set(active);
            parents.add(key);
            const parent = resolve(table, parentRow, parents);
            if (parent === depthLimit)
                return depthLimit;
            if (parent === null)
                fullName = null;
            else {
                depth = parent.depth + 1;
                utf8Bytes = parent.utf8Bytes + 1 + nameBytes;
                managedDecodeBudget(layout).reserveString(utf8Bytes, metadataRowOffset(layout, table, row));
                fullName = `${parent.fullName}+${name}`;
            }
        }
        if (depth > MAX_TYPE_NESTING_DEPTH)
            fullName = null;
        const named = fullName === null ? null : { fullName, depth, utf8Bytes };
        cache.set(key, named);
        return named;
    };
    return (table, row) => {
        const named = resolve(table, row);
        return named === null || named === depthLimit ? null : named.fullName;
    };
};
const declaringTypeForMethod = (bytes, layout, methodRow, memberLists, typeName) => {
    const owner = memberDeclaringTypeRowLookup(bytes, layout, 6, memberLists)(methodRow);
    if (owner === 0)
        return null;
    return typeName(2, owner);
};
const attributeTypeName = (bytes, layout, constructor, memberLists, typeName) => {
    const { table, row } = constructor;
    if (table === 6)
        return declaringTypeForMethod(bytes, layout, row, memberLists, typeName);
    const { parent } = readMemberReferenceRowFacts(bytes, layout, row);
    if (parent.kind === "null")
        return null;
    if (parent.table === 2 || parent.table === 1)
        return typeName(parent.table, parent.row);
    if (parent.table === 6)
        return declaringTypeForMethod(bytes, layout, parent.row, memberLists, typeName);
    return null;
};
const decodeFixedString = (blob, layout) => {
    if (blob.length < 3 ||
        new BinaryReader(blob, true, "managed").u16(0) !== 1 ||
        blob[2] === 0xff)
        return null;
    const decoded = readManagedCompressedUnsigned(blob, 2);
    if (!decoded.ok)
        return null;
    const { value: length, width } = decoded.value;
    const start = 2 + width;
    if (start > blob.length - length)
        return null;
    managedDecodeBudget(layout).reserveString(length, metadataBlobOffset(layout));
    try {
        return decodeStrictUtf8(blob.subarray(start, start + length), "preserve");
    }
    catch (cause) {
        // Invalid UTF-8 blobs decode as null.
        void cause;
        return null;
    }
};
export const readCustomAttribute = (bytes, layout, row, issues, memberLists, typeNames) => {
    const cursor = metadataRowCursor(bytes, layout, 12, row);
    const parentRaw = cursor.readIndex(layout.codedIndexSize("HasCustomAttribute"));
    const typeOffset = cursor.offset;
    const typeRaw = cursor.readIndex(layout.codedIndexSize("CustomAttributeType"));
    const value = readMetadataBlob(bytes, layout, cursor.readIndex(layout.blobIndexSize));
    const parent = decodeMetadataCodedIndex(parentRaw, MANAGED_CODED_INDEXES.HasCustomAttribute.bits, MANAGED_CODED_INDEXES.HasCustomAttribute.tables, layout.rowCounts);
    if (parent.kind !== "valid") {
        throw managedFailure("invalid-row", `metadata.CustomAttribute:${metadataToken(12, row)}`, `CustomAttribute parent coded index 0x${parentRaw.toString(16)} is invalid${parent.kind === "null" ? " because the required parent is null" : `: ${parent.reason}`}`, cursor.start);
    }
    const constructor = decodeMetadataCodedIndex(typeRaw, MANAGED_CODED_INDEXES.CustomAttributeType.bits, MANAGED_CODED_INDEXES.CustomAttributeType.tables, layout.rowCounts);
    if (constructor.kind !== "valid") {
        issues.push({
            code: "invalid-row",
            scope: `metadata.CustomAttribute:${metadataToken(12, row)}`,
            offset: typeOffset,
            detail: constructor.kind === "null"
                ? "CustomAttribute constructor coded index 0x0 is null, but Type must reference a MethodDef or MemberRef row"
                : `CustomAttribute constructor coded index 0x${typeRaw.toString(16)} is invalid: ${constructor.reason}`,
        });
    }
    let typeName = null;
    if (constructor.kind === "valid")
        typeName =
            readManagedValue(() => attributeTypeName(bytes, layout, constructor, memberLists, typeNames), issues) ?? null;
    return {
        parent_token: parent.token,
        constructor_token: constructor.kind === "valid" ? constructor.token : null,
        type_name: typeName,
        value_length: value.length,
        value_sha256: managedDecodeBudget(layout).digest(value, "sha256"),
        decoded_fixed_string: typeName === "System.Runtime.Versioning.TargetFrameworkAttribute"
            ? decodeFixedString(value, layout)
            : null,
        token: metadataToken(12, row),
        row_offset: cursor.start,
    };
};
export const readResource = ({ bytes, layout, row, directory, issues, }) => {
    const cursor = metadataRowCursor(bytes, layout, 40, row);
    const declaredOffset = cursor.u32();
    const flags = cursor.u32();
    const name = readMetadataString(bytes, layout, cursor.readIndex(layout.stringIndexSize));
    const implementationOffset = cursor.offset;
    const implementationRaw = cursor.readIndex(layout.codedIndexSize("Implementation"));
    const implementation = decodeMetadataCodedIndex(implementationRaw, MANAGED_CODED_INDEXES.Implementation.bits, MANAGED_CODED_INDEXES.Implementation.tables, layout.rowCounts);
    if (implementation.kind === "invalid")
        issues.push({
            code: "invalid-row",
            scope: `metadata.ManifestResource:${metadataToken(40, row)}`,
            offset: implementationOffset,
            detail: `ManifestResource implementation coded index 0x${implementationRaw.toString(16)} is invalid: ${implementation.reason}`,
        });
    let dataLength = null;
    let dataSha256 = null;
    if (implementation.kind === "null") {
        if (directory === null || declaredOffset > directory.size - 4) {
            issues.push({
                code: "invalid-resource",
                scope: `metadata.ManifestResource:${metadataToken(40, row)}`,
                offset: directory?.offset ?? null,
                detail: "Embedded resource offset leaves the CLI resources directory",
            });
        }
        else {
            const start = directory.offset + declaredOffset;
            dataLength = new BinaryReader(bytes, true, "managed-pe").u32(start);
            if (dataLength > directory.size - declaredOffset - 4) {
                issues.push({
                    code: "invalid-resource",
                    scope: `metadata.ManifestResource:${metadataToken(40, row)}`,
                    offset: start,
                    detail: "Embedded resource length leaves the CLI resources directory",
                });
            }
            else {
                dataSha256 = managedDecodeBudget(layout).digest(bytes.subarray(start + 4, start + 4 + dataLength), "sha256");
            }
        }
    }
    return {
        name,
        flags,
        visibility: (flags & 7) === 1 ? "public" : (flags & 7) === 2 ? "private" : "unknown",
        implementation_token: implementation.kind === "valid" ? implementation.token : null,
        embedded: implementation.kind === "null",
        declared_offset: declaredOffset,
        data_length: dataLength,
        data_sha256: dataSha256,
        token: metadataToken(40, row),
        row_offset: cursor.start,
    };
};
