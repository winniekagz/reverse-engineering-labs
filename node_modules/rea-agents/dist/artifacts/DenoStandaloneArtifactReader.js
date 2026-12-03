import { readFileHandleRange } from "../filesystem/readFileHandleRange.js";
import { artifactExpansionBudgetBytes } from "../domain/artifactExpansionBudget.js";
import { DEFAULT_DENO_READER_LIMITS, } from "../domain/artifactReaderLimits.js";
import { jsonValueByteLength } from "../domain/jsonValueByteLength.js";
import { assertArtifactReadActive, ArtifactReaderFailure, artifactReaderLimitFailure, ArtifactPathRegistry, normalizeArtifactPath, } from "../resources/index.js";
import { PositionalArtifactReader, } from "./PositionalArtifactReader.js";
import { denoFormatFailure, denoMediaTypeName, parseDenoSection, } from "./deno/DenoSectionLayout.js";
import { ArtifactEmbeddedFormatProbes } from "./ArtifactEmbeddedFormatProbes.js";
import { DENO_CHILD_SUFFIXES, DENO_PATH_LENGTH_LIMITATION, DENO_UNSAFE_PATH_LIMITATION, denoLogicalPathFits, denoPathPartsLimitation, } from "./deno/DenoVirtualFs.js";
const UNLISTED_VFS_LIMITATION = "The Deno compile virtual filesystem could not be listed, so its files are not inventoried.";
/**
 * Characters a Windows destination refuses in a file name, other than the
 * separator. All are ASCII, so each is one uppercase percent escape.
 */
const NON_PORTABLE_PATH_CHARACTERS = /[:\\*?"<>|\u0001-\u001f]/gu;
const percentEscape = (character) => `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`;
/** One descriptor and bounded reads of an embedded Deno compile section. */
export class DenoStandaloneArtifactReader extends PositionalArtifactReader {
    path;
    limits;
    expandedBytes;
    format = "deno-standalone";
    #admission;
    constructor(path, admitted, limits = DEFAULT_DENO_READER_LIMITS, expandedBytes) {
        const descriptor = admitted !== undefined && "kind" in admitted ? admitted.source : admitted;
        super(path, "Deno compile", descriptor, { verifySelectedPath: true });
        this.path = path;
        this.limits = limits;
        this.expandedBytes = expandedBytes;
        if (admitted !== undefined && "kind" in admitted) {
            this.#admission = admitted;
        }
    }
    formatMetadata() {
        const header = this.preparedFormatMetadata;
        return header === undefined ? undefined : { ...header };
    }
    async close() {
        this.#admission = undefined;
        await super.close();
    }
    noPhysicalRange() {
        return denoFormatFailure("member has no physical byte range");
    }
    entryEndedEarly(entry) {
        return denoFormatFailure(`member ended early: ${entry.path}`);
    }
    async prepareEntries(signal) {
        const source = await this.verifyCarrier(signal);
        const probe = this.#admission?.probe ??
            (await new ArtifactEmbeddedFormatProbes(this.path, source, signal).denoStandalone());
        if (probe.status === "absent")
            throw denoFormatFailure("no Deno compile section");
        if ("failure" in probe)
            throw probe.failure;
        const location = probe.location;
        const section = await parseDenoSection(location.length, async (offset, length) => {
            const bytes = await readFileHandleRange(source.handle, location.offset + offset, length, () => assertArtifactReadActive(signal));
            assertArtifactReadActive(signal);
            return bytes;
        }, signal, this.limits);
        const header = sectionHeader(location, section);
        const retainedAllowance = this.limits.retained_bytes;
        let retainedBytes = jsonValueByteLength(header, retainedAllowance);
        if (retainedBytes > retainedAllowance)
            throw denoRetainedLimit(retainedAllowance);
        let declaredPlaintext = 0n;
        const expansionBudget = BigInt(this.expandedBytes ?? artifactExpansionBudgetBytes(location.length));
        const paths = new ArtifactPathRegistry({
            group: "deno",
            maxParts: this.limits.path_parts,
            maxNodes: this.limits.path_nodes,
        });
        const entries = new Map();
        const admit = (entry) => {
            if (entry.declaredSize !== null) {
                declaredPlaintext += BigInt(entry.declaredSize);
                if (declaredPlaintext > expansionBudget)
                    throw artifactReaderLimitFailure("artifact_limits.expanded_bytes", Number(expansionBudget), "bytes");
            }
            paths.reservePath(entry.path);
            retainedBytes += jsonValueByteLength((entry.formatMetadata ?? null), Math.max(0, retainedAllowance - retainedBytes));
            if (retainedBytes > retainedAllowance)
                throw denoRetainedLimit(retainedAllowance);
            entries.set(entry.adapterKey, entry);
        };
        if (section.vfs.listing === "listed") {
            for (const member of section.vfs.members) {
                assertArtifactReadActive(signal);
                admit(vfsEntry(location.offset, section, member));
            }
        }
        const remotePlans = assignRemoteDestinations(section, paths, this.limits.path_parts);
        for (const module of section.remoteModules.modules) {
            assertArtifactReadActive(signal);
            const destination = remotePlans.get(module.index);
            if (destination === undefined)
                continue;
            for (const entry of remoteEntries(location.offset, section, module, destination))
                admit(entry);
        }
        this.#admission = undefined;
        return {
            entries: [...entries.values()],
            coverage: header.vfs_listing === "unsupported"
                ? { status: "unknown", limitations: [UNLISTED_VFS_LIMITATION] }
                : { status: "complete", limitations: [] },
            formatMetadata: header,
        };
    }
}
const sectionHeader = (location, section) => ({
    kind: "deno-standalone",
    carrier: location.carrier,
    embedding: location.embedding,
    section_offset: location.offset,
    section_length: location.length,
    entrypoint_key: section.metadata.entrypointKey,
    argv: section.metadata.argv === null ? null : [...section.metadata.argv],
    v8_flags: section.metadata.v8Flags === null ? null : [...section.metadata.v8Flags],
    permissions: section.metadata.permissions,
    unstable_config: section.metadata.unstableConfig,
    app_name: section.metadata.appName,
    self_extracting: section.metadata.selfExtracting,
    npm_snapshot_byte_length: section.npmSnapshotByteLength,
    env_var_count: section.metadata.envVarCount,
    env_vars: section.metadata.envVars === null
        ? null
        : section.metadata.envVars.map((item) => ({
            name: item.name,
            value: item.value,
            value_byte_length: item.valueByteLength,
        })),
    ca_data: section.metadata.caData === null ? null : [...section.metadata.caData],
    ca_data_byte_length: section.metadata.caDataByteLength,
    specifier_count: section.specifiers.count,
    specifier_byte_length: section.specifiers.byteLength,
    specifier_listing: section.specifiers.listing,
    redirect_count: section.redirects.count,
    redirect_byte_length: section.redirects.byteLength,
    redirect_listing: section.redirects.listing,
    remote_module_count: section.remoteModules.count,
    remote_module_byte_length: section.remoteModules.byteLength,
    remote_module_listing: section.remoteModules.listing,
    vfs_header_byte_length: section.vfsHeaderByteLength,
    vfs_file_data_byte_length: section.vfsFileData.length,
    vfs_listing: section.vfs.listing,
    vfs_case_sensitivity: section.metadata.vfsCaseSensitivity,
});
const vfsEntry = (sectionOffset, section, member) => {
    const metadata = {
        kind: "deno-standalone-entry",
        role: member.role,
        index: member.index,
        source_path: member.sourcePath,
        entry_point: isEntryPoint(member.role, member.sourcePath, section.metadata.entrypointKey),
        executable: member.executable,
        is_valid_utf8: member.isValidUtf8,
        symlink_dest_parts: member.symlinkDestParts === null ? null : [...member.symlinkDestParts],
        media_type: null,
        media_type_name: null,
    };
    const physical = member.offset === null || member.length === null
        ? null
        : {
            offset: sectionOffset + section.vfsFileData.sectionOffset + member.offset,
            length: member.length,
        };
    return storedEntry(member.path, member.sourcePath, member.limitations, physical, metadata);
};
const remoteEntries = (sectionOffset, section, module, destination) => {
    const regions = [
        { role: "remote-module", range: module.data },
        ...(module.transpiled === null
            ? []
            : [{ role: "remote-transpiled", range: module.transpiled }]),
        ...(module.sourceMap === null
            ? []
            : [{ role: "remote-source-map", range: module.sourceMap }]),
        ...(module.cjsExportAnalysis === null
            ? []
            : [
                {
                    role: "remote-cjs-export-analysis",
                    range: module.cjsExportAnalysis,
                },
            ]),
    ];
    return regions.map(({ role, range }) => {
        const suffix = role === "remote-module"
            ? ""
            : role === "remote-transpiled"
                ? DENO_CHILD_SUFFIXES.transpiled
                : role === "remote-source-map"
                    ? DENO_CHILD_SUFFIXES.sourceMap
                    : DENO_CHILD_SUFFIXES.cjsExportAnalysis;
        const path = `${destination.path}${suffix}`;
        const metadata = {
            kind: "deno-standalone-entry",
            role,
            index: module.index,
            source_path: destination.sourcePath,
            entry_point: isEntryPoint(role, destination.sourcePath, section.metadata.entrypointKey),
            executable: false,
            is_valid_utf8: module.isValidUtf8,
            symlink_dest_parts: null,
            media_type: module.mediaType,
            media_type_name: denoMediaTypeName(module.mediaType),
        };
        return storedEntry(path, destination.sourcePath, destination.limitations, { offset: sectionOffset + range.sectionOffset, length: range.length }, metadata);
    });
};
const storedEntry = (path, sourcePath, limitations, physical, metadata) => ({
    path,
    ...(sourcePath === null ? {} : { sourcePath }),
    kind: metadata.role === "vfs-symlink" ? "symlink" : "file",
    declaredSize: physical?.length ?? null,
    compressedSize: null,
    executable: metadata.executable,
    encrypted: false,
    byteOffset: physical?.offset ?? null,
    declaredIntegrity: null,
    unpacked: false,
    limitations: [...limitations],
    adapterKey: `deno:${String(metadata.index)}:${metadata.role}`,
    formatMetadata: metadata,
});
const isEntryPoint = (role, sourcePath, entrypointKey) => (role === "vfs-file" || role === "remote-module" || role === "vfs-symlink") &&
    sourcePath === entrypointKey;
const remoteUrlSuffix = (url) => {
    const identity = `${url.search}${url.hash}`;
    return identity.length === 0 ? "" : encodeURIComponent(identity);
};
const remoteDestination = (section, module, maximumParts) => {
    const fallback = `deno-remote/${String(module.index)}`;
    const text = section.specifierText.get(module.specifierId) ?? null;
    if (text === null)
        return {
            path: fallback,
            sourcePath: null,
            limitations: [
                "The remote specifier is not available as a logical path; an indexed path is used.",
            ],
        };
    let candidate = text;
    try {
        const url = new URL(text);
        const suffix = remoteUrlSuffix(url);
        if (url.protocol === "file:") {
            let pathname = decodeURIComponent(url.pathname);
            if (/^\/[A-Za-z]:/u.test(pathname))
                pathname = pathname.slice(1);
            candidate = `${pathname.replace(/^\/+/u, "")}${suffix}`;
        }
        else if (url.protocol === "http:" || url.protocol === "https:") {
            const path = url.pathname.replace(/^\/+/u, "");
            candidate = `deno-remote/${url.host}${path.length === 0 ? "" : `/${path}`}${suffix}`;
        }
    }
    catch {
        candidate = text.replace(/^\/+/u, "");
    }
    let parts = 1;
    for (let index = 0; index < candidate.length; index += 1)
        if (candidate.charCodeAt(index) === 47 && ++parts > maximumParts)
            return {
                path: fallback,
                sourcePath: text,
                limitations: [denoPathPartsLimitation(maximumParts)],
            };
    let normalized;
    try {
        normalized = normalizeArtifactPath(candidate);
    }
    catch (cause) {
        if (!(cause instanceof ArtifactReaderFailure) || cause.reason !== "path")
            throw cause;
        return {
            path: fallback,
            sourcePath: text,
            limitations: [DENO_UNSAFE_PATH_LIMITATION],
        };
    }
    // A specifier is generated into a path, so its spelling can follow every
    // destination. The original stays in `sourcePath`. One hex case makes escapes
    // that a case-insensitive disk would merge equal, so the registry sees them.
    const portable = normalized
        .replace(NON_PORTABLE_PATH_CHARACTERS, percentEscape)
        .replace(/%[0-9a-f]{2}/giu, (escape) => escape.toUpperCase());
    if (!remoteConcretePaths(portable, module).every((path) => denoLogicalPathFits(path)))
        return {
            path: fallback,
            sourcePath: text,
            limitations: [DENO_PATH_LENGTH_LIMITATION],
        };
    return {
        path: portable,
        sourcePath: text,
        limitations: [],
    };
};
const SHARED_REMOTE_PATH_LIMITATION = "The remote specifier shares a logical path prefix with another embedded path; an indexed path is used and the original specifier is retained.";
const remoteConcretePaths = (path, module) => [
    path,
    ...(module.transpiled === null
        ? []
        : [`${path}${DENO_CHILD_SUFFIXES.transpiled}`]),
    ...(module.sourceMap === null
        ? []
        : [`${path}${DENO_CHILD_SUFFIXES.sourceMap}`]),
    ...(module.cjsExportAnalysis === null
        ? []
        : [`${path}${DENO_CHILD_SUFFIXES.cjsExportAnalysis}`]),
];
/**
 * Query strings stay in the logical path. A remote path that is equal to, or
 * a file/directory prefix of, another embedded path is indexed so extraction
 * can materialize every selected member. Occupancy is the path registry.
 */
const assignRemoteDestinations = (section, paths, maximumParts) => {
    const modules = section.remoteModules.modules;
    const assigned = new Map();
    let salt = 0;
    const fits = (module, path) => remoteConcretePaths(path, module).every((concrete) => !paths.conflicts(concrete));
    const take = (module, path) => {
        for (const concrete of remoteConcretePaths(path, module))
            paths.reservePath(concrete);
    };
    for (const module of modules) {
        const natural = remoteDestination(section, module, maximumParts);
        if (fits(module, natural.path)) {
            assigned.set(module.index, natural);
            take(module, natural.path);
            continue;
        }
        const fallback = () => `${salt === 0 ? "deno-remote" : `deno-remote-${String(salt)}`}/${String(module.index)}`;
        let selected = fallback();
        // Distinct top-level namespaces cannot share a blocking ancestor. Each
        // rejection accounts for at least one occupied VFS or remote path, so the
        // finite registry bounds this search without an artificial retry ceiling.
        // Keep the salt across modules so rejected namespaces are visited once.
        while (!fits(module, selected)) {
            salt += 1;
            selected = fallback();
        }
        assigned.set(module.index, {
            path: selected,
            sourcePath: natural.sourcePath,
            limitations: natural.limitations.includes(SHARED_REMOTE_PATH_LIMITATION)
                ? natural.limitations
                : [...natural.limitations, SHARED_REMOTE_PATH_LIMITATION],
        });
        take(module, selected);
    }
    return assigned;
};
/**
 * `jsonValueByteLength` stops counting once its budget is exceeded, so the
 * counted size understates the requirement and is not reported as required.
 */
const denoRetainedLimit = (allowance) => artifactReaderLimitFailure("artifact_limits.deno.retained_bytes", allowance, "bytes", undefined, "memory");
