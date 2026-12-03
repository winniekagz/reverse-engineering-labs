import { appendToMapList } from "../domain/appendToMapList.js";
import { RELEASE_EXPOSURE_AUDIT_OPERATION as OPERATION, releaseExposureFailure, } from "./releaseExposure/releaseExposureFailures.js";
import { lstat, mkdtemp, opendir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BoundedListCollector, boundedList, } from "../domain/boundedList.js";
import { ArtifactReaderFailure, ArtifactResourceScope, artifactFilePrimaryFacts, readStableArtifact, withStableArtifactHandle, closeArtifactResources, readerIntegrityFailure, hashStableRootArtifactHandle, createAsarHeaderSignatureProbe, } from "../resources/index.js";
import { asReadFailure, fitAllowance, overAllowance, readDiskMember, readSpan, readStreamBounded, rethrowReadFailure, withMemberDescriptor, } from "./releaseExposure/memberIo.js";
import { decodeMemberText, declaresTextEncoding, } from "./releaseExposure/memberTextDecoding.js";
import { asPackageFormat, EXTRACTABLE, hasCompanionName, isJavaScriptSourceMapName, isSourceMap, isText, NATIVE, peHeaderState, sniffNativeFormat, targetKind, } from "./releaseExposure/memberClassification.js";
import { nodeShebang } from "./releaseExposure/nodeShebang.js";
import { diskPath, entryPath, hasExtractableAncestor, packageAncestor, } from "./releaseExposure/occurrencePaths.js";
import { hasVisibleNonMapPrefix, isSourceMapJsonObject, mapText, mayHaveSourceMapPrefix, mayHaveSourceMapText, namedMapReference, parsesAsSourceMap, } from "./releaseExposure/sourceMapDetection.js";
import { ArtifactEmbeddedFormatProbes } from "./ArtifactEmbeddedFormatProbes.js";
import { DEFAULT_ASAR_HEADER_ADMISSION, } from "../config/asarHeaderAdmission.js";
import { ArtifactTraversalObservation } from "./ArtifactTraversalObservation.js";
import { classifyEmbeddedExecutablePackage } from "./inventory/classify.js";
import { inventoryArtifactInScope } from "./inventory/ArtifactInventory.js";
import { createArtifactReader } from "./createArtifactReader.js";
import { AnalysisError } from "../domain/analysisErrorBase.js";
import { AnalysisInputError, cancelledBy, } from "../domain/analysisErrorCore.js";
import { inspectPeCodeViewFromBuffer, inspectPeCodeViewFromReader, } from "../domain/binaryTarget.js";
import { logicalPathNfc } from "../domain/artifactIdentity.js";
import { observeMzWindowsHeader } from "../domain/dosMz.js";
import { evidenceSubjectFormatSchema } from "../domain/evidenceSubject.js";
import { RELEASE_EXPOSURE_PROVIDER } from "../domain/investigationProviders.js";
import { ProviderAdapterError } from "../domain/providerAdapterError.js";
import { analysisErrorWithCleanupDependencies } from "../domain/analysisErrorCleanup.js";
import { runOwned } from "../providers/runOwned.js";
import { jsonValueSchema } from "../domain/jsonValue.js";
import { err, ok } from "../domain/result.js";
import { PACKAGED_NATIVE_IMAGES, RELEASE_EXPOSURE_FILE_BYTES, MAX_RELEASE_EXPOSURE_INVENTORY_BYTES, MAX_RELEASE_EXPOSURE_INVENTORY_ENTRIES, MAX_RELEASE_EXPOSURE_MEMBER_PROBE_BYTES, MAX_RELEASE_EXPOSURE_PACKAGED_PE_BYTES, MAX_RELEASE_EXPOSURE_PACKAGED_PE_READS, MAX_RELEASE_EXPOSURE_SAMPLES, MAX_RELEASE_EXPOSURE_MAP_TARGET_BYTES, MAX_RELEASE_EXPOSURE_SCRIPT_TARGET_BYTES, MAX_RELEASE_EXPOSURE_SOURCE_MAP_BYTES, MAX_RELEASE_EXPOSURE_SOURCE_MAPS, MAX_RELEASE_EXPOSURE_TEXT_BYTES, MAX_RELEASE_EXPOSURE_TEXT_MEMBER_BYTES, } from "../domain/releaseExposure.js";
import { OwnedDirectoryHandle } from "../filesystem/OwnedDirectoryHandle.js";
import { appendCallerPath } from "../filesystem/callerPath.js";
import { hasScheme, htmlUrlText, stripQueryAndFragment, } from "../domain/artifactPathSyntax.js";
import { inspectSourceMapSourceContent } from "../domain/sourceMapFormat.js";
import { htmlArtifactReferences } from "../domain/javascript/htmlArtifactReferences.js";
import { parseJavaScriptSource } from "../domain/javascript/javascriptSourceParser.js";
import { addSourceMapDirectives } from "../domain/javascript/javascriptStaticAnalysisCalls.js";
import { createJavaScriptAnalysisAccumulator } from "../domain/javascript/javascriptStaticAnalysisState.js";
const SIBLING_LIST_LIMIT = 4096;
const CONTAINER_LIST_LIMIT = 4096;
const OPEN_CONTAINER_LIMIT = 8;
const EMBEDDED_PROBE_LIMIT = 8;
const PDB_READ_LIMIT = 4;
const LIMITATION_CAP = 8;
const LIMITATIONS_SUBJECT = "limitations";
/**
 * Bound limitations to LIMITATION_CAP; the count of reports past it is a
 * coverage omission, so the report says how many more there were.
 */
const boundedLimitations = (scan, limitations) => ({
    limitations: limitations.items,
    omitted: [
        ...scan.omitted.filter(({ subject }) => subject !== LIMITATIONS_SUBJECT),
        ...(limitations.omitted > 0
            ? [
                {
                    subject: LIMITATIONS_SUBJECT,
                    count: limitations.omitted,
                    reason: `Only the first ${String(LIMITATION_CAP)} scan limitations are retained; the count includes repeated reports.`,
                },
            ]
            : []),
    ],
});
/** Put `leading` limitations first, counting any this pushes past the cap. */
const prependLimitations = (scan, leading) => ({
    ...scan,
    ...boundedLimitations(scan, boundedList([...leading, ...scan.limitations], LIMITATION_CAP, scan.omitted.find(({ subject }) => subject === LIMITATIONS_SUBJECT)
        ?.count ?? 0)),
});
const SCAN_INTERRUPTED = "The member scan stopped on unfinished cleanup. Members it did not reach are unknown.";
const SCAN_CANCELLED = "The member scan was cancelled. Members it did not reach are unknown.";
const PE_MEMBER_NAME = /\.(?:dll|exe|sys)$/iu;
const JAVASCRIPT_MEMBER_NAME = /\.(?:[cm]?[jt]s|[jt]sx)$/iu;
/** Markup that `htmlArtifactReferences` reads for scripts. SVG can carry them too. */
const SCRIPT_PAGE_NAME = /\.(?:html?|svg)$/iu;
/** Read-only inventory and bounded member scan for one shipped artifact. */
export class ReleaseExposureReader {
    asarHeaderAdmission;
    identity = RELEASE_EXPOSURE_PROVIDER;
    #resources = new ArtifactResourceScope();
    /**
     * @param asarHeaderAdmission The shared ASAR header/index admission the
     * composition resolved from REA_ASAR_MAX_HEADER_BYTES and the runtime
     * asar.max_header_bytes setting; read on each use, so a runtime change
     * applies to the next audit.
     */
    constructor(asarHeaderAdmission = DEFAULT_ASAR_HEADER_ADMISSION) {
        this.asarHeaderAdmission = asarHeaderAdmission;
    }
    close() {
        return closeArtifactResources(() => this.#resources.close(), RELEASE_EXPOSURE_PROVIDER, OPERATION);
    }
    async inspect(input, options, visitText, visitInterruptedScan) {
        const maxFileBytes = input.max_file_bytes ?? RELEASE_EXPOSURE_FILE_BYTES.default_value;
        const context = {
            signal: options?.signal,
            resources: this.#resources,
            maxFileBytes,
            asarHeaderAdmission: this.asarHeaderAdmission,
            visitText,
            visitInterruptedScan,
            siblingCleanup: [],
        };
        try {
            return await this.#resources.run(async () => {
                if (options?.signal?.aborted)
                    throw cancelledBy(OPERATION, options.signal);
                const info = await lstat(input.path);
                if (info.isSymbolicLink())
                    throw new AnalysisInputError(OPERATION, undefined, [
                        {
                            path: ["path"],
                            reason: "invalid_format",
                            message: `Selected artifact is a symlink: ${input.path}.`,
                        },
                    ]);
                if (info.isDirectory())
                    return ok(await scanDirectory(input.path, context));
                const snapshot = await readStableArtifact(input.path, maxFileBytes, options?.signal, undefined, this.#resources);
                return ok(await scanFile(input.path, snapshot.bytes, snapshot.sha256, context));
            });
        }
        catch (cause) {
            return err(releaseExposureFailure(cause, input.path, maxFileBytes));
        }
    }
}
const scanDirectory = async (path, context) => {
    const inventory = await inventoryArtifactInScope(path, {
        acquisitionLimits: {
            maximumEntries: MAX_RELEASE_EXPOSURE_INVENTORY_ENTRIES,
            maximumBytes: MAX_RELEASE_EXPOSURE_INVENTORY_BYTES,
        },
        // Signing an unpacked native module after packaging is routine. Record the
        // contradiction instead of refusing the whole audit.
        integrity: "record-and-continue",
        resourceScope: context.resources,
        signal: context.signal,
        selectedPath: path,
        asarHeaderAdmission: context.asarHeaderAdmission,
    });
    return consumeInventory({
        ...context,
        path,
        directory: true,
        sha256: null,
        subjectSha256: inventory.manifest.root_sha256,
        snapshot: null,
        inventory,
    });
};
const scanFile = async (path, bytes, sha256, context) => {
    let inventory;
    const limitations = [];
    try {
        inventory = await inventoryArtifactInScope(path, {
            acquisitionLimits: {
                maximumEntries: MAX_RELEASE_EXPOSURE_INVENTORY_ENTRIES,
                maximumBytes: MAX_RELEASE_EXPOSURE_INVENTORY_BYTES,
            },
            integrity: "record-and-continue",
            resourceScope: context.resources,
            signal: context.signal,
            selectedPath: path,
            expectedRootSha256: sha256,
            asarHeaderAdmission: context.asarHeaderAdmission,
        });
    }
    catch (cause) {
        // This inventory rereads the selected artifact itself.
        rethrowReadFailure(cause, "container-identity");
        // A named admission owns its recovery; keep it typed as the directory scan does.
        if (cause instanceof ArtifactReaderFailure && cause.admission !== undefined)
            throw cause;
        limitations.push("Artifact inventory did not complete. Member coverage is unknown.");
    }
    const scanned = await consumeInventory({
        ...context,
        path,
        directory: false,
        sha256,
        subjectSha256: sha256,
        snapshot: bytes,
        inventory,
    });
    return {
        ...prependLimitations(scanned, limitations),
        coverage: inventory === undefined ? "unknown" : scanned.coverage,
    };
};
const consumeInventory = async (input) => {
    const containers = new Map();
    const progress = {};
    let completed;
    const finalized = await runOwned(async () => {
        try {
            return ok(await scanOccurrences(input, containers, progress));
        }
        catch (cause) {
            return err(releaseExposureFailure(cause, input.path, input.maxFileBytes));
        }
    }, {
        providerId: RELEASE_EXPOSURE_PROVIDER.id,
        operation: OPERATION,
        signal: input.signal,
        inspectPrimary: (result) => {
            if (result.ok)
                completed = result.value;
        },
        close: async () => {
            const [first, ...remaining] = [
                ...input.siblingCleanup,
                ...(await releaseContainers(containers, input.resources)),
            ];
            if (first !== undefined)
                throw input.resources.cleanupFailure({ kind: "completed" }, [
                    first,
                    ...remaining,
                ]);
        },
        diagnostics: (scan) => ({ scan: jsonValueSchema.parse(scan) }),
    });
    if (finalized.kind === "completed")
        return finalized.value;
    const cleanupIncomplete = finalized.error.cleanupIncomplete;
    if (cleanupIncomplete || finalized.kind === "cancelled") {
        const observed = completed ?? progress.assemble?.();
        if (observed !== undefined)
            input.visitInterruptedScan?.({
                ...prependLimitations(observed, [
                    cleanupIncomplete ? SCAN_INTERRUPTED : SCAN_CANCELLED,
                ]),
                coverage: completed !== undefined && !cleanupIncomplete
                    ? observed.coverage
                    : "unknown",
            });
    }
    if (finalized.kind === "completed-cleanup-retained")
        throw analysisErrorWithCleanupDependencies(new ProviderAdapterError(RELEASE_EXPOSURE_PROVIDER.id, OPERATION, {
            cause: finalized.error.cause,
            diagnostics: finalized.error.diagnostics,
        }), finalized.error, OPERATION);
    throw finalized.error;
};
/** Hand each package reader to the resource scope so a failed close keeps its path and can be retried. */
const releaseContainers = async (containers, resources) => {
    const owned = [...containers.values()].reverse();
    containers.clear();
    const failures = [];
    for (const container of owned) {
        const outcome = await resources.release({
            kind: "reader",
            resource: container.path,
            reader: container.reader,
        });
        if (outcome.kind === "failed")
            failures.push(outcome);
    }
    return failures;
};
const scanOccurrences = async (input, containers, progress) => {
    const occurrences = input.inventory?.occurrences ?? [];
    const byId = new Map(occurrences.map((occurrence) => [occurrence.occurrence_id, occurrence]));
    // Inventory numbers same-path occurrences in listing order; keep that
    // number as the occurrence's identity within its container.
    const ordinals = new Map();
    const seenPaths = new Map();
    for (const occurrence of occurrences) {
        const ordinal = seenPaths.get(occurrence.logical_path) ?? 0;
        seenPaths.set(occurrence.logical_path, ordinal + 1);
        ordinals.set(occurrence.occurrence_id, ordinal);
    }
    const nodeFormat = new Map((input.inventory?.nodes ?? []).map((node) => [
        node.artifact_id,
        node.format,
    ]));
    const nodeSha = new Map((input.inventory?.nodes ?? []).map((node) => [
        node.artifact_id,
        node.sha256,
    ]));
    const parentsWithChildren = new Set(occurrences.flatMap((occurrence) => occurrence.parent_occurrence_id === null
        ? []
        : [occurrence.parent_occurrence_id]));
    const formatOf = (occurrence) => {
        const fromNode = occurrence.artifact_id === null
            ? undefined
            : nodeFormat.get(occurrence.artifact_id);
        if (fromNode !== undefined && EXTRACTABLE.has(fromNode))
            return fromNode;
        return occurrence.artifact_format;
    };
    const rootFormat = input.inventory?.manifest.root_format ??
        (input.snapshot === null
            ? "directory"
            : sniffNativeFormat(input.snapshot)) ??
        "file";
    const state = createState(input.visitText, input.asarHeaderAdmission, input.path);
    progress.assemble = () => assembleScan(input, state, rootFormat);
    if (EXTRACTABLE.has(rootFormat))
        state.formats.add(rootFormat);
    if (input.snapshot !== null)
        await examineSelectedFile(state, input, rootFormat, input.snapshot);
    for (const occurrence of occurrences) {
        if (input.signal?.aborted)
            throw cancelledBy(OPERATION, input.signal);
        if (!input.directory &&
            occurrence.parent_occurrence_id === null &&
            input.snapshot !== null)
            continue;
        const packaged = packageAncestor(occurrence, byId, formatOf);
        const format = formatOf(occurrence);
        const logical = occurrence.logical_path;
        const location = diskPath(input, occurrence, byId, formatOf) ?? logical;
        if (hasCompanionName(logical))
            state.companionPaths.add(location);
        noteUnfollowedMapLink(state, occurrence.entry_kind, logical, location);
        if (occurrence.entry_kind !== "file")
            continue;
        const nativeFormat = nativeFormatOf(occurrence, nodeFormat);
        const onDisk = nativeFormat !== null &&
            !hasExtractableAncestor(occurrence, byId, formatOf) &&
            isAbsolute(location);
        if (onDisk && nativeFormat !== null) {
            if (!state.native.has(location)) {
                state.native.set(location, nativeFormat);
                const sha256 = shaOf(occurrence, nodeSha);
                if (sha256 !== undefined)
                    state.nativeDigests.set(location, sha256);
                if (nativeFormat === "pe")
                    await examinePdb(location, sha256, state, input);
                await scanEmbeddedPackage(input, occurrence, location, nativeFormat, containers, state);
            }
            continue;
        }
        const packageKind = asPackageFormat(format);
        if (packageKind !== null &&
            !hasExtractableAncestor(occurrence, byId, formatOf)) {
            state.formats.add(packageKind);
            if (!parentsWithChildren.has(occurrence.occurrence_id) &&
                isAbsolute(location))
                await scanUnexpandedContainer(input, occurrence, location, packageKind, containers, state, shaOf(occurrence, nodeSha));
            continue;
        }
        // A nested package that inventory recognized but did not expand was
        // never assessed, so its members leave coverage unknown. The nested
        // package itself is still an unencrypted member of its parent that
        // inventory already read, so it counts as a readable payload.
        if (packageKind !== null &&
            !parentsWithChildren.has(occurrence.occurrence_id)) {
            noteNestedPackage(state, packageKind, location);
            if (!occurrence.encrypted) {
                state.readable += 1;
                pushSample(state.memberSamples, location);
            }
            continue;
        }
        await examineMember(state, input, {
            logical,
            format: nativeFormat ?? format,
            kind: ownerStatedKind(occurrence.format_metadata) ?? occurrence.artifact_kind,
            kindStated: ownerStatedKind(occurrence.format_metadata) !== null,
            encrypted: occurrence.encrypted,
            declaredSize: occurrence.declared_size,
            location,
            packageFormat: packaged === undefined ? null : asPackageFormat(formatOf(packaged)),
            read: (budget) => readOccurrence(input, occurrence, ordinals, containers, byId, formatOf, nodeSha, state, budget),
        });
    }
    if (!input.directory)
        await scanSiblings(input, state);
    noteUnreachedTargets(state);
    return assembleScan(input, state, rootFormat);
};
const assembleScan = (input, state, rootFormat) => {
    const kind = targetKind(input.path, rootFormat, input.directory);
    const nativeImages = [...state.native.entries()].map(([path, format]) => {
        const sha256 = state.nativeDigests.get(path);
        return { path, format, ...(sha256 === undefined ? {} : { sha256 }) };
    });
    let skippedCompanions = state.skippedCompanions;
    for (const [key, paths] of state.uncertainLinkerMaps) {
        for (const [spelling, occurrences] of paths) {
            const named = state.mapTargets.get(key)?.has(spelling) ||
                state.scriptTargets.get(key)?.has(spelling);
            const examined = state.examinedMembers.get(key)?.get(spelling)?.size;
            if (!state.mapTargetsDiscarded && named && examined === 1)
                continue;
            skippedCompanions += occurrences.size;
        }
    }
    const scan = {
        target: {
            selected_path: input.path,
            kind,
            format: rootFormat,
            sha256: input.sha256,
        },
        subject: {
            path: input.path,
            sha256: input.subjectSha256,
            format: evidenceSubjectFormatSchema.safeParse(rootFormat).success
                ? rootFormat
                : "file",
        },
        native_images: nativeImages,
        fuse_candidates: [
            ...(kind === "app"
                ? [{ path: input.path, role: "app-bundle" }]
                : []),
            ...nativeImages.map((image) => ({
                path: image.path,
                role: "native-image",
            })),
        ],
        source_maps: {
            embedded: state.embedded,
            without_sources: state.withoutSources,
            unparsed: state.unparsedMaps,
            skipped: state.skippedMaps,
            samples: [...state.mapSamples],
            embedded_paths: [...state.embeddedPaths],
            plain_paths: [...state.plainPaths],
        },
        extractable: {
            formats: [...state.formats],
            readable_members: state.readable,
            unreadable_members: state.unreadable,
            samples: [...state.memberSamples],
        },
        debug_companions: {
            paths: [
                ...state.companionPaths,
                ...[...state.linkerMapGuesses.values()].flatMap((paths) => [...paths]),
            ],
            skipped: skippedCompanions,
        },
        pdb: {
            examined: state.pdbExamined,
            paths: [...state.pdbPaths],
            image_paths: [...state.pdbImagePaths],
            path_bytes: [...state.pdbPathBytes],
            failed: state.pdbFailed,
        },
        text_members: {
            scanned: state.scannedText,
            skipped: state.skippedText,
        },
        coverage: input.inventory === undefined || state.coverageUnknown
            ? "unknown"
            : input.inventory.coverage.status === "complete"
                ? "complete"
                : "unknown",
        omitted: [
            ...(state.skippedMaps > 0
                ? [
                    {
                        subject: "source maps",
                        count: state.skippedMaps,
                        reason: "A source map exceeded the map count or byte allowance, could not be read, was a link that is not followed, was past the package entry cap or the HTML inline script limit, was declared but not found, or sat in a script that could not be fully decoded or examined as one; inline CSS source-map directives are not inspected.",
                    },
                ]
                : []),
            ...(state.skippedText > 0
                ? [
                    {
                        subject: "text members",
                        count: state.skippedText,
                        reason: "A text member exceeded the text byte allowance, could not be read or fully decoded, or was past the package entry cap.",
                    },
                ]
                : []),
            ...(skippedCompanions > 0
                ? [
                    {
                        subject: "debug companions",
                        count: skippedCompanions,
                        reason: "A .map file without a JavaScript name could not be classified, or the listing beside the selected file was incomplete.",
                    },
                ]
                : []),
            ...(state.packagedNative > 0
                ? [
                    {
                        subject: PACKAGED_NATIVE_IMAGES,
                        count: state.packagedNative,
                        reason: "Go, Rust, and Electron fuse readers run on files on disk, not on images stored inside a package.",
                    },
                ]
                : []),
            ...(state.unprobedImages > 0
                ? [
                    {
                        subject: "embedded package probes",
                        count: state.unprobedImages,
                        reason: `Only ${String(EMBEDDED_PROBE_LIMIT)} native images on disk, and packaged images up to the file byte allowance in total, are probed for an embedded package.`,
                    },
                ]
                : []),
        ],
    };
    const collected = state.limitations.toList();
    return {
        ...scan,
        ...boundedLimitations(scan, boundedList([...(input.inventory?.limitations ?? []), ...collected.items], LIMITATION_CAP, collected.omitted)),
    };
};
const createState = (visitText, asarHeaderAdmission, anchor) => ({
    asarHeaderAdmission,
    anchor,
    embedded: 0,
    withoutSources: 0,
    unparsedMaps: 0,
    skippedMaps: 0,
    mapSamples: [],
    embeddedPaths: [],
    plainPaths: [],
    formats: new Set(),
    readable: 0,
    unreadable: 0,
    memberSamples: [],
    companionPaths: new Set(),
    linkerMapGuesses: new Map(),
    uncertainLinkerMaps: new Map(),
    skippedCompanions: 0,
    pdbExamined: 0,
    pdbPaths: [],
    pdbImagePaths: [],
    pdbPathBytes: [],
    pdbFailed: 0,
    coverageUnknown: false,
    pdbAttempts: 0,
    packagedPeReads: 0,
    packagedNative: 0,
    scannedText: 0,
    skippedText: 0,
    textBytes: 0,
    memberBytesRead: 0,
    embeddedProbes: 0,
    packagedProbeBytes: 0,
    unprobedImages: 0,
    native: new Map(),
    nativeDigests: new Map(),
    limitations: new BoundedListCollector(LIMITATION_CAP),
    mapsRead: 0,
    mapTargets: new Map(),
    claimedMapTargets: new Set(),
    examinedMembers: new Map(),
    scriptTargets: new Map(),
    scriptTargetBytes: 0,
    mapTargetBytes: 0,
    mapTargetsDiscarded: false,
    visitText,
});
const isJavaScriptMember = (member) => member.kind === "javascript" || JAVASCRIPT_MEMBER_NAME.test(member.logical);
const isCssMember = (member) => member.logical.toLowerCase().endsWith(".css");
const isScriptPageMember = (member) => SCRIPT_PAGE_NAME.test(member.logical);
/** A member whose scripts can declare a map the directive parser reads. */
const holdsScripts = (member) => isJavaScriptMember(member) || isScriptPageMember(member);
/** A member that can declare a map, whether or not the parser reads it. */
const canDeclareMap = (member) => holdsScripts(member) || isCssMember(member);
/** Bun loaders whose module contents a compiled executable ships as JavaScript. */
const BUN_SCRIPT_LOADERS = new Set(["js", "jsx", "ts", "tsx"]);
const DENO_SCRIPT_MEDIA_TYPES = new Set([
    "JavaScript",
    "Jsx",
    "Mjs",
    "Cjs",
    "TypeScript",
    "Mts",
    "Cts",
    "Tsx",
]);
/**
 * The role a package reader states for its entry, or null when it states none.
 * A Bun sourcemap region is named `.bunmap`, a Bun module such as
 * `$bunfs/root/release` need not name a script, and a SEA entry's code path
 * need not either, so their names alone do not say what they are.
 */
const ownerStatedKind = (metadata) => {
    if (metadata?.kind === "bun-standalone-entry") {
        if (metadata.region === "sourcemap")
            return "source-map";
        if (metadata.region === "contents" &&
            BUN_SCRIPT_LOADERS.has(metadata.loader_name ?? ""))
            return "javascript";
        return null;
    }
    if (metadata?.kind === "deno-standalone-entry") {
        if (metadata.role === "remote-module") {
            if (metadata.media_type_name === "SourceMap")
                return "source-map";
            if (DENO_SCRIPT_MEDIA_TYPES.has(metadata.media_type_name ?? ""))
                return "javascript";
        }
        if (metadata.role === "vfs-source-map" ||
            metadata.role === "remote-source-map")
            return "source-map";
        if (metadata.role === "vfs-transpiled" ||
            metadata.role === "remote-transpiled")
            return "javascript";
    }
    if (metadata?.kind === "node-sea-entry" && metadata.role === "main-script")
        return "javascript";
    return null;
};
const asNativeFormat = (format) => format !== undefined && format !== null && NATIVE.has(format)
    ? format
    : null;
const nativeFormatOf = (occurrence, nodeFormat) => {
    // An embedded package keeps its container format. The host node may still
    // be pe or elf, and that native label must not hide the package.
    if (EXTRACTABLE.has(occurrence.artifact_format))
        return null;
    const fromNode = occurrence.artifact_id === null
        ? undefined
        : nodeFormat.get(occurrence.artifact_id);
    if (fromNode !== undefined && EXTRACTABLE.has(fromNode))
        return null;
    return asNativeFormat(occurrence.artifact_format) ?? asNativeFormat(fromNode);
};
const shaOf = (occurrence, nodeSha) => occurrence.artifact_id === null
    ? undefined
    : nodeSha.get(occurrence.artifact_id);
const examineSelectedFile = async (state, input, rootFormat, bytes) => {
    const nativeFormat = asNativeFormat(rootFormat) ?? sniffNativeFormat(bytes);
    if (nativeFormat !== null) {
        state.native.set(input.path, nativeFormat);
        if (input.sha256 !== null)
            state.nativeDigests.set(input.path, input.sha256);
    }
    if (nativeFormat === "pe")
        readPdb(state, bytes, input.path);
    else if (nativeFormat === null &&
        peHeaderState(bytes, bytes.length) === "malformed") {
        noteUnresolvedPe(state, input.path, "malformed");
        return;
    }
    await examineMember(state, input, {
        logical: basename(input.path),
        // A selected package executable keeps its native carrier here, so its
        // name cannot route it as a linker map.
        format: nativeFormat ?? rootFormat,
        kind: "file",
        kindStated: false,
        encrypted: false,
        declaredSize: bytes.length,
        location: input.path,
        packageFormat: null,
        read: (budget) => Promise.resolve(fitAllowance(bytes, budget)),
    });
};
/**
 * Examine one file member for the checks it can affect.
 * A listed, unencrypted package member is readable even when a read allowance
 * skips it, because the allowance belongs to this audit and not to the format.
 */
const examineMember = async (state, context, listed) => {
    const completion = { map: false, script: false };
    const source = { ...listed, completion };
    recordMemberCompletion(state, listed.location, completion);
    const { packageFormat } = listed;
    if (packageFormat !== null)
        state.formats.add(packageFormat);
    let readable = false;
    const map = isDeclaredMap(state, source);
    const member = !map &&
        asNativeFormat(listed.format) === null &&
        isScriptTarget(state, listed.location)
        ? { ...source, kind: "javascript" }
        : source;
    completion.map = map;
    completion.script = !map && isJavaScriptMember(member);
    // An owner's native format outranks anything the member's name suggests,
    // for a packaged member and for a selected or listed native image alike.
    const native = asNativeFormat(member.format) !== null;
    if (member.encrypted)
        noteUnreadMember(state, member);
    else if (native) {
        if (packageFormat !== null)
            readable = await examinePackagedBinary(state, member, context);
    }
    else if (map)
        readable = await examineMapMember(state, member, context);
    else if (isText(member.logical, member.kind))
        readable = await examineTextMember(state, member, context);
    else if (packageFormat !== null)
        readable = await examinePackagedBinary(state, member, context);
    else {
        const probe = await member.read(MAX_RELEASE_EXPOSURE_MEMBER_PROBE_BYTES);
        noteUnresolvedPeRead(state, member, probe);
        await examineProbedText(state, member, probe, context);
    }
    if (packageFormat === null)
        return;
    if (!readable) {
        state.unreadable += 1;
        return;
    }
    state.readable += 1;
    pushSample(state.memberSamples, member.location);
};
const noteUnreadMember = (state, member) => {
    if (canDeclareMap(member))
        state.skippedMaps += 1;
    if (member.packageFormat !== null &&
        !member.kindStated &&
        asNativeFormat(member.format) === null) {
        if (isDeclaredMap(state, member))
            noteUnreadMap(state, memberMapReference(member), null);
        noteUnreadBinary(state, member);
        return;
    }
    if (asNativeFormat(member.format) !== null)
        noteUnreadBinary(state, member);
    else if (isDeclaredMap(state, member)) {
        noteUnreadMap(state, memberMapReference(member), null);
        state.skippedText += 1;
    }
    else if (isText(member.logical, member.kind))
        state.skippedText += 1;
    else
        noteUnreadBinary(state, member);
};
/** A package owner's explicit source-map role takes precedence over its name. */
const memberMapReference = (member) => member.kindStated && member.kind === "source-map"
    ? {
        location: member.location,
        kind: "javascript-source-map",
        occurrence: member.completion,
    }
    : namedMapReference(member.logical, member.location, member.completion);
/**
 * A member whose bytes were not read. A native one may carry a package that
 * nothing here can clear, so member coverage stays unknown, as it does for a
 * packaged image the embedded-package probe could not read. An unclassified
 * one whose header was never read may be such an image too, so it leaves
 * coverage unknown as well. A caller that counts the failed read itself passes
 * `countUnreadable: false`, so the member is counted once.
 */
const noteUnreadBinary = (state, member, countUnreadable = true) => {
    const native = asNativeFormat(member.format);
    if (native !== null) {
        state.packagedNative += 1;
        if (countUnreadable)
            noteUnexaminedPackage(state);
        else
            state.coverageUnknown = true;
        pushLimitation(state, `Did not probe ${member.location} for an embedded package.`);
    }
    else {
        state.skippedText += 1;
        state.coverageUnknown = true;
        pushLimitation(state, `Could not read ${member.location} to rule out a native image or package.`);
    }
    if (native === "pe" || PE_MEMBER_NAME.test(member.logical))
        notePeNotExamined(state, member.location);
};
const notePeNotExamined = (state, location) => {
    state.pdbFailed += 1;
    pushLimitation(state, `Did not examine PE debug records in ${location}.`);
};
const examineMapMember = async (state, member, context) => {
    // A member a script names or an owner marks as a map is a JavaScript map
    // whatever it is called. Only an undeclared `.map` may be a linker map.
    // Another spelling of a declared target is undeclared until the scan ends.
    const undeclared = !(member.kindStated && member.kind === "source-map") &&
        member.logical.toLowerCase().endsWith(".map") &&
        !claimMapTarget(state, member.location);
    const declared = {
        ...(undeclared
            ? memberMapReference(member)
            : {
                location: member.location,
                kind: "javascript-source-map",
                genericName: !(member.kindStated && member.kind === "source-map") &&
                    member.logical.toLowerCase().endsWith(".map") &&
                    !isJavaScriptSourceMapName(member.logical),
                occurrence: member.completion,
            }),
        read: member.read,
    };
    const bytesReadBefore = state.memberBytesRead;
    const read = await readMap(state, declared);
    const header = read === null ? null : headerOfRead(read.loaded);
    if (undeclared && read !== null && header !== null && hasNodeShebang(header))
        return examineShebangMap(state, member, read.loaded, bytesReadBefore);
    // A shebang whose program an unresolved variable names may run Node, so the
    // member may be a script and is no linker-map evidence, as for a sibling.
    if (undeclared &&
        read !== null &&
        header !== null &&
        nodeShebang(header) === undefined) {
        state.skippedMaps += 1;
        state.skippedCompanions += 1;
        if (read.loaded.kind === "bytes")
            scanText(state, member, read.loaded.bytes.length, decodeMemberText(read.loaded.bytes));
        // A read the allowance stopped leaves the text unchecked.
        else
            state.skippedText += 1;
        return true;
    }
    const packaged = read === null ? null : packagedFormatOfRead(state, member, read.loaded);
    if (packaged === "asar") {
        noteNestedPackage(state, "asar", member.location);
        return true;
    }
    if (packaged !== null)
        return examinePackagedBinary(state, { ...member, format: packaged }, context);
    // A package member whose PE header is undecided may be native, so its `MZ`
    // prefix is no evidence of a linker map.
    if (read !== null &&
        member.packageFormat !== null &&
        !member.kindStated &&
        noteUnresolvedPeRead(state, member, read.loaded)) {
        // Bytes read in full are still text, so their credential markers count.
        if (read.loaded.kind === "bytes")
            scanText(state, member, read.loaded.bytes.length, decodeMemberText(read.loaded.bytes));
        else
            state.skippedText += 1;
        return true;
    }
    if (read !== null)
        settleMapRead(state, declared, read);
    const loaded = read?.loaded ?? null;
    if (loaded?.kind === "bytes")
        scanText(state, member, loaded.bytes.length, decodeMemberText(loaded.bytes));
    // A package member's name is not its format, so one whose header was never
    // read may be a native image or package, as on the text route.
    else if (header === null &&
        member.packageFormat !== null &&
        !member.kindStated)
        noteUnreadBinary(state, member);
    else
        state.skippedText += 1;
    return loaded?.kind !== "unread";
};
/**
 * An undeclared `.map` that starts with a Node shebang is a script, such as
 * `runner.map`, so it is not a linker map. Its completed map read keeps its
 * slot and its bytes are reused for the text and inline-map checks.
 */
const examineShebangMap = (state, member, loaded, bytesReadBefore) => {
    member.completion.map = false;
    member.completion.script = true;
    const remaining = MAX_RELEASE_EXPOSURE_TEXT_BYTES - state.textBytes;
    if (loaded.kind === "bytes" &&
        loaded.bytes.length <=
            Math.min(MAX_RELEASE_EXPOSURE_TEXT_MEMBER_BYTES, remaining))
        return examineLoadedText(state, { ...member, kind: "javascript" }, loaded, bytesReadBefore);
    state.textBytes += Math.min(Math.max(remaining, 0), state.memberBytesRead - bytesReadBefore);
    state.skippedText += 1;
    state.skippedMaps += 1;
    return loaded.kind !== "unread";
};
/** The first bytes a read returned, or null when it returned none. */
const headerOfRead = (loaded) => loaded.kind === "bytes"
    ? loaded.bytes
    : loaded.kind === "over_allowance"
        ? loaded.prefix
        : null;
/**
 * Take a slot from the map count and return the bytes this read may use. The
 * read is what the count bounds, so it is charged before the file is opened:
 * an oversized or unreadable map spends its slot like a parsed one. With no
 * slot left, only the probe is read, which can still settle a linker map.
 */
const chargeMapRead = (state) => {
    if (state.mapsRead >= MAX_RELEASE_EXPOSURE_SOURCE_MAPS)
        return { hasSlot: false, bytes: MAX_RELEASE_EXPOSURE_MEMBER_PROBE_BYTES };
    state.mapsRead += 1;
    return { hasSlot: true, bytes: MAX_RELEASE_EXPOSURE_SOURCE_MAP_BYTES };
};
/** The bytes a map read may use, or null when no read is allowed. */
const readMap = async (state, map) => {
    const { hasSlot, bytes } = chargeMapRead(state);
    if (!hasSlot && map.kind === "javascript-source-map") {
        state.skippedMaps += 1;
        return null;
    }
    return { hasSlot, loaded: await map.read(bytes) };
};
const settleMapRead = (state, map, { hasSlot, loaded }) => {
    if (loaded.kind === "unread")
        noteUnreadMap(state, map, null);
    else if (loaded.kind === "over_allowance")
        noteUnreadMap(state, map, loaded.prefix);
    else if (hasSlot)
        readSourceMap(state, map, loaded.bytes);
    else
        noteUnreadMap(state, map, loaded.bytes);
};
/**
 * Settle a .map whose body was not parsed. A JavaScript name, JSON prefix,
 * or whitespace-only prefix keeps it a possible source map. Other prefixes
 * cannot parse as one, which is the same evidence that classifies a small
 * linker map.
 */
const noteUnreadMap = (state, map, prefix) => {
    if (map.kind === "javascript-source-map") {
        state.skippedMaps += 1;
        if (map.genericName === true)
            noteUncertainLinkerMap(state, map);
        return;
    }
    if (prefix !== null && !mayHaveSourceMapPrefix(prefix)) {
        noteLinkerMapGuess(state, map.location);
        return;
    }
    state.skippedMaps += 1;
    noteUncertainLinkerMap(state, map);
};
const readSourceMap = (state, map, bytes) => {
    const text = mapText(bytes);
    if (text !== null) {
        readSourceMapText(state, map, text.text, text.complete);
        return;
    }
    pushSample(state.mapSamples, map.location);
    state.unparsedMaps += 1;
    if (map.kind === "possible-linker-map" || map.genericName === true)
        noteUncertainLinkerMap(state, map);
};
/** Read map text already decoded by the member's owner, such as a UTF-16 script. */
const readSourceMapText = (state, map, text, complete) => {
    const inspected = inspectSourceMapSourceContent(text, complete
        ? {}
        : { hasObservedContent: (content) => /[^\ufffd]/u.test(content) });
    if (inspected.embedded) {
        state.embedded += 1;
        pushSample(state.embeddedPaths, map.location);
    }
    if (complete && inspected.complete) {
        pushSample(state.mapSamples, map.location);
        if (!inspected.embedded) {
            state.withoutSources += 1;
            pushSample(state.plainPaths, map.location);
        }
        return;
    }
    // Linker maps share the suffix but are not JavaScript source maps.
    // JSON-looking maps remain unresolved when decoding fails or hits a limit.
    if (map.kind === "possible-linker-map" &&
        !mayHaveSourceMapText(text) &&
        (complete || hasVisibleNonMapPrefix(text))) {
        noteLinkerMapGuess(state, map.location);
        return;
    }
    if (!complete &&
        (map.kind === "possible-linker-map" || map.genericName === true))
        noteUncertainLinkerMap(state, map);
    pushSample(state.mapSamples, map.location);
    state.unparsedMaps += 1;
};
/**
 * A script role says how a member is loaded, not what its bytes are. A `.map`
 * or script target whose text parses as a source map is read as one, so a
 * page that loads `main.map` as a script cannot hide the sources it ships.
 */
const scriptHoldsMap = (state, member, text) => {
    if (!isJavaScriptMember(member))
        return false;
    if (!member.logical.toLowerCase().endsWith(".map") &&
        !isScriptTarget(state, member.location))
        return false;
    return isSourceMapJsonObject(text);
};
/**
 * Read a script member as the source map it holds, from the text that
 * recognized it, so a byte order mark decides the encoding for both reads.
 */
const readScriptAsMap = (state, member, bytes, text) => {
    const { hasSlot } = chargeMapRead(state);
    if (hasSlot && bytes.length <= MAX_RELEASE_EXPOSURE_SOURCE_MAP_BYTES)
        readSourceMapText(state, {
            location: member.location,
            kind: "javascript-source-map",
            occurrence: member.completion,
        }, text.text, text.complete);
    else
        state.skippedMaps += 1;
};
const examineTextMember = async (state, member, context) => {
    // CSS can declare inline maps, but the directive parser only handles JavaScript.
    if (isCssMember(member))
        state.skippedMaps += 1;
    const remaining = MAX_RELEASE_EXPOSURE_TEXT_BYTES - state.textBytes;
    if (remaining <= 0) {
        // A packaged member's name is not its format, so one whose header was
        // never read may be a native image or package, as an unread `.bin` may.
        if (member.packageFormat !== null && !member.kindStated) {
            state.coverageUnknown = true;
            pushLimitation(state, `Did not read ${member.location} past the text allowance to rule out a native image or package.`);
        }
        state.skippedText += 1;
        // A name is not a script's role: `runner.txt` may start with a Node
        // shebang, and the header that would say so is past the allowance too, so
        // any unread member that could hold a script leaves its maps unassessed.
        if (!isCssMember(member))
            state.skippedMaps += 1;
        return true;
    }
    const bytesReadBefore = state.memberBytesRead;
    const loaded = await member.read(Math.min(MAX_RELEASE_EXPOSURE_TEXT_MEMBER_BYTES, remaining));
    const packaged = packagedFormatOfRead(state, member, loaded);
    if (packaged !== null) {
        state.textBytes += state.memberBytesRead - bytesReadBefore;
        if (packaged !== "asar")
            return examinePackagedBinary(state, { ...member, format: packaged }, context);
        noteNestedPackage(state, "asar", member.location);
        return true;
    }
    if (member.packageFormat !== null && !member.kindStated) {
        const pe = peHeaderOfRead(member, loaded);
        // A complete text read beginning with MZ is not a PE claim without a
        // signature. A complete malformed PE still leaves debug records unknown.
        if (loaded.kind === "over_allowance" || pe === "malformed")
            noteUnresolvedPe(state, member.location, pe, true);
    }
    return examineLoadedText(state, scriptRoleOfRead(member, loaded), loaded, bytesReadBefore);
};
/**
 * A text member's name may not say it is a script: `runner.txt` can start
 * with a Node shebang. The bytes this read returned decide, so every route
 * into the text reader gives such a file its JavaScript role.
 */
const scriptRoleOfRead = (member, loaded) => {
    if (holdsScripts(member))
        return member;
    const header = headerOfRead(loaded);
    if (header === null || !hasNodeShebang(header))
        return member;
    member.completion.script = true;
    return { ...member, kind: "javascript" };
};
const examineLoadedText = (state, member, loaded, bytesReadBefore) => {
    if (loaded.kind === "bytes") {
        const text = decodeMemberText(loaded.bytes);
        scanText(state, member, loaded.bytes.length, text);
        if (holdsScripts(member)) {
            if (text === null)
                state.skippedMaps += 1;
            else if (scriptHoldsMap(state, member, text.text))
                readScriptAsMap(state, member, loaded.bytes, text);
            else {
                const skippedBefore = state.skippedMaps;
                if (isJavaScriptMember(member))
                    examineInlineMaps(state, member, text.text, member.logical, text.complete);
                // A page another page loads as a script still ships as a page.
                if (isScriptPageMember(member))
                    examineHtmlScripts(state, member, text.text, text.complete);
                if (!text.complete && state.skippedMaps === skippedBefore)
                    state.skippedMaps += 1;
            }
        }
        else if (!isCssMember(member) && nodeShebang(loaded.bytes) === undefined)
            // A program named by an unresolved variable may be Node, so the
            // member's maps stay unassessed rather than absent.
            state.skippedMaps += 1;
    }
    else {
        // The allowance bounds the read, so a read that yielded no text still spends it.
        state.textBytes += state.memberBytesRead - bytesReadBefore;
        // A packaged member's name is not its format, so one whose header was
        // never read may be a native image or package, as an unread `.bin` may.
        if (loaded.kind === "unread" &&
            member.packageFormat !== null &&
            !member.kindStated)
            noteUnreadBinary(state, member);
        else
            state.skippedText += 1;
        // A header cut short of its first line, or never read, cannot rule out a
        // Node shebang, so a text-named member's maps stay unassessed as well.
        if (holdsScripts(member) ||
            (!isCssMember(member) && shebangUndecided(headerOfRead(loaded))))
            state.skippedMaps += 1;
    }
    return loaded.kind !== "unread";
};
/**
 * Whether a header leaves a Node shebang undecided: none was read, it could
 * start one and ends before the shebang line does, or its program is named by
 * an environment variable.
 */
const shebangUndecided = (header) => header === null ||
    ("#!".startsWith(header.toString("latin1", 0, 2)) &&
        !header.includes(0x0a)) ||
    nodeShebang(header) === undefined;
/**
 * A shebang that runs Node makes a file a script whatever it is called. The
 * path classifier cannot see this, so the first bytes read establish it.
 */
const hasNodeShebang = (prefix) => nodeShebang(prefix) === true;
/**
 * Whether a shebang runs Node. An `env -S` program whose name comes from a
 * `${NAME}` the scan cannot resolve, such as `${NODE_BIN}`, may be Node, so
 * it is undefined rather than false.
 */
/**
 * A name is not a format: a package member called `payload.json` or
 * `payload.js.map` can be a PE or an ASAR, and a script or map declaration
 * names whatever is at its target, and inventory's role for a member is a
 * guess from that name. The route's own read decides, so real text and maps
 * cost no further read. Only a kind the package owner stated is kept.
 */
const packagedFormatOfRead = (state, member, loaded) => {
    if (member.packageFormat === null || member.kindStated)
        return null;
    if (loaded.kind === "unread")
        return null;
    const header = loaded.kind === "bytes" ? loaded.bytes : loaded.prefix;
    if (header === null)
        return null;
    const native = sniffNativeFormat(header, loaded.kind === "bytes" ? header.length : member.declaredSize);
    if (native !== null)
        return native;
    return probeNestedAsar(state, member.location, header, loaded.kind === "bytes")
        ? "asar"
        : null;
};
/**
 * Recognize text from bounded content. A name such as `.env.production`,
 * `server.key`, or `credentials` is not a complete statement of what a file is.
 * Content that could not be probed leaves text coverage undecided.
 */
const examineProbedText = async (state, member, probe, context) => {
    const prefix = probe.kind === "bytes"
        ? probe.bytes
        : probe.kind === "over_allowance"
            ? probe.prefix
            : null;
    if (prefix === null) {
        state.skippedText += 1;
        // The header that would give a Node shebang its script role was never
        // read, so the file's maps stay unassessed, as an unread `runner.js`'s do.
        state.skippedMaps += 1;
    }
    else if (hasNodeShebang(prefix)) {
        // The probe already read the header, so the role holds even when the
        // text allowance is spent before the text reader reads it again.
        member.completion.script = true;
        await examineTextMember(state, { ...member, kind: "javascript" }, context);
    }
    else if (prefix.length > 0 &&
        (!prefix.includes(0) || declaresTextEncoding(prefix)))
        await examineTextMember(state, member, context);
};
/**
 * A script element's body declares maps as a script file does. Bodies past the
 * HTML owner's retained limit were not read, so each counts as a skipped map.
 */
const examineHtmlScripts = (state, member, source, complete) => {
    const { baseHref, scripts, inlineScripts, inlineScriptCount } = htmlArtifactReferences(source);
    for (const { scriptPath, scriptType } of scripts)
        if (scriptType !== null)
            noteScriptReference(state, member, scriptPath, baseHref, complete);
    for (const script of inlineScripts)
        examineInlineMaps(state, member, script.text, script.scriptType === "module" ? "inline.mjs" : "inline.js", complete);
    state.skippedMaps += inlineScriptCount - inlineScripts.length;
};
/**
 * A script element loads its target whatever the file is called, and a remote
 * script is not shipped. Every local target is recorded so it is examined as a
 * script when it is reached, and one that is never reached, such as a sibling
 * of a selected file, stays unassessed rather than absent. A target that cannot
 * be placed on disk stays unassessed.
 */
const noteScriptReference = (state, member, scriptPath, baseHref, complete) => {
    const reference = htmlUrlText(scriptPath);
    // Two separators enter the file host state independently of the base.
    // Short forms such as file:script.js can still inherit the base directory.
    const hasFileAuthority = /^file:[/\\]{2}/iu.test(reference);
    const applicableBase = hasFileAuthority ? null : baseHref;
    if (!complete &&
        (stripQueryAndFragment(reference).includes("\ufffd") ||
            (applicableBase !== null &&
                stripQueryAndFragment(applicableBase).includes("\ufffd")))) {
        state.skippedMaps += 1;
        return;
    }
    try {
        const page = pathToFileURL(anchoredLocation(state, member.location));
        const url = new URL(reference, applicableBase === null ? page : new URL(applicableBase, page));
        if (url.protocol === "http:" || url.protocol === "https:")
            return;
        noteScriptTarget(state, fileURLToPath(url));
    }
    catch {
        state.skippedMaps += 1;
    }
};
/**
 * A base href is copied into every target it resolves, so a page's paths can
 * outgrow its text many times over. A target past the allowance stays unassessed.
 * A target already read is not a linker map, whatever its first read guessed,
 * and its script was not examined, so its source-map coverage stays unknown.
 */
const noteScriptTarget = (state, location) => {
    const target = memberLocationKey(state, location);
    const spellings = state.scriptTargets.get(target);
    const spelling = anchoredLocation(state, location);
    retractLinkerMapGuesses(state, location);
    if (spellings?.has(spelling))
        return;
    state.scriptTargetBytes += Buffer.byteLength(spelling);
    if (state.scriptTargetBytes > MAX_RELEASE_EXPOSURE_SCRIPT_TARGET_BYTES) {
        state.skippedMaps += 1;
        state.mapTargetsDiscarded = true;
    }
    else if (spellings === undefined)
        state.scriptTargets.set(target, new Set([spelling]));
    else
        spellings.add(spelling);
};
/**
 * Whether a page loaded this exact location as a script. Another spelling in
 * the same lookup bucket is a distinct file that keeps its own role.
 */
const isScriptTarget = (state, location) => state.scriptTargets
    .get(memberLocationKey(state, location))
    ?.has(anchoredLocation(state, location)) === true;
const examineInlineMaps = (state, member, source, sourcePath, complete) => {
    const parsed = parseJavaScriptSource(source, sourcePath);
    if (parsed === null) {
        state.skippedMaps += 1;
        return;
    }
    const directives = createJavaScriptAnalysisAccumulator(source.length);
    addSourceMapDirectives(source, parsed.comments ?? [], directives);
    for (const { declared_url: url } of directives.sourceMaps) {
        // URL schemes are case-insensitive (RFC 3986 section 3.1).
        if (!/^data:/iu.test(url)) {
            noteLocalMapReference(state, member, url, complete);
            continue;
        }
        if (state.mapsRead >= MAX_RELEASE_EXPOSURE_SOURCE_MAPS) {
            state.skippedMaps += 1;
            continue;
        }
        try {
            // Parse the full URL before removing the fragment so opaque path spaces
            // before it are preserved. The serialized body still includes the query.
            const dataUrl = new URL(url);
            dataUrl.hash = "";
            const serialized = dataUrl.href;
            const comma = serialized.indexOf(",");
            if (comma < 0) {
                state.skippedMaps += 1;
                continue;
            }
            if (!complete) {
                // Check the original body before URL serialization escapes replacement
                // characters. MIME parameters and the fragment supply no map bytes.
                const raw = url.split("#", 1)[0] ?? "";
                if (raw.slice(raw.indexOf(",") + 1).includes("\ufffd")) {
                    state.skippedMaps += 1;
                    continue;
                }
            }
            const metadata = serialized.slice(0, comma);
            const payload = decodeURIComponent(serialized.slice(comma + 1));
            // Data URLs use forgiving base64: ASCII whitespace and omitted padding
            // are valid, but other characters must not be silently dropped.
            const decoded = /;base64$/iu.test(metadata)
                ? Buffer.from(atob(payload), "latin1")
                : Buffer.from(payload, "utf8");
            if (decoded.length > MAX_RELEASE_EXPOSURE_SOURCE_MAP_BYTES) {
                state.skippedMaps += 1;
                continue;
            }
            state.mapsRead += 1;
            // An inline declaration is a JavaScript map even if its JSON is invalid.
            readSourceMap(state, { kind: "javascript-source-map", location: member.location }, decoded);
        }
        catch {
            state.unparsedMaps += 1;
        }
    }
};
/**
 * A declaration names its map by location, not by file name. Every local
 * target is recorded so it is examined as a map when it is reached, and one
 * that is never reached, such as a sibling of a selected file, stays
 * unassessed rather than absent. A target already
 * examined as ordinary text was not assessed as a map, so coverage is unknown.
 * A `file:` URL names one absolute location rather than a path beside the
 * script, so even a `.map` target stays unassessed until that location is
 * reached. Other schemes name external references. A native absolute path
 * may contain a Windows drive colon.
 */
const noteLocalMapReference = (state, member, url, complete) => {
    const path = stripQueryAndFragment(url);
    if (!complete && path.includes("\ufffd")) {
        state.skippedMaps += 1;
        return;
    }
    if (/^file:/iu.test(url)) {
        try {
            noteMapTarget(state, fileURLToPath(url));
        }
        catch {
            state.skippedMaps += 1;
        }
        return;
    }
    if (!isAbsolute(path) && hasScheme(url))
        return;
    if (path.length === 0)
        return;
    let decoded;
    try {
        decoded = decodeURIComponent(path);
    }
    catch {
        state.skippedMaps += 1;
        return;
    }
    noteMapTarget(state, resolve(dirname(anchoredLocation(state, member.location)), decoded));
};
/**
 * A short URL is expanded by the declaring member's directory, so declared
 * paths can outgrow their text many times over. A target past the allowance
 * stays unassessed.
 */
const noteMapTarget = (state, location) => {
    const target = memberLocationKey(state, location);
    const spellings = state.mapTargets.get(target);
    const spelling = anchoredLocation(state, location);
    // A late declaration can identify an exact occurrence already examined as
    // a linker-map candidate. Claim that identity before final target coverage
    // considers other spellings in the normalized bucket.
    if (state.examinedMembers.get(target)?.has(spelling) === true)
        state.claimedMapTargets.add(target);
    // Retract once per exact declaration; repeating it must not consume peers
    // that only share its normalized lookup key.
    state.skippedMaps += retractLinkerMapGuesses(state, location);
    if (spellings?.has(spelling))
        return;
    state.mapTargetBytes += Buffer.byteLength(spelling);
    if (state.mapTargetBytes > MAX_RELEASE_EXPOSURE_MAP_TARGET_BYTES) {
        state.skippedMaps += 1;
        state.mapTargetsDiscarded = true;
    }
    else if (spellings === undefined)
        state.mapTargets.set(target, new Set([spelling]));
    else
        spellings.add(spelling);
};
/**
 * Whether a declaration wrote this exact location. A lookup bucket alone
 * does not prove which of its occurrences a declaration means.
 */
const claimMapTarget = (state, location) => {
    const key = memberLocationKey(state, location);
    if (state.mapTargets.get(key)?.has(anchoredLocation(state, location)) !== true)
        return false;
    state.claimedMapTargets.add(key);
    return true;
};
/**
 * Lookup identity for a member location. Inventory reports logical paths in
 * NFC, so a declared target spelled in another normalization form still
 * names the same member. The declared URL itself is left as written.
 */
const memberLocationKey = (state, location) => logicalPathNfc(anchoredLocation(state, location));
/**
 * Where a member location lives. A disk location is already absolute; an
 * expanded package member's location is relative to the selected path.
 */
const anchoredLocation = (state, location) => resolve(state.anchor, location);
/** Retract one source occurrence; a normalized lookup bucket is not identity. */
const retractLinkerMapGuesses = (state, location) => {
    const key = memberLocationKey(state, location);
    const paths = state.linkerMapGuesses.get(key);
    if (paths === undefined)
        return 0;
    const spelling = anchoredLocation(state, location);
    const guess = [...paths].find((path) => anchoredLocation(state, path) === spelling);
    if (guess !== undefined) {
        paths.delete(guess);
        if (paths.size === 0)
            state.linkerMapGuesses.delete(key);
        return 1;
    }
    // A read can add an exact guess after an early declaration. Retract that
    // guess first; an admitted missing spelling cannot identify a peer source.
    if (state.examinedMembers.get(key)?.has(spelling) === true &&
        (state.mapTargets.get(key)?.has(spelling) === true ||
            state.scriptTargets.get(key)?.has(spelling) === true))
        return 0;
    // Without an exact source spelling, normalization cannot prove which
    // occurrence the declaration means. Keep companion coverage unresolved.
    state.skippedCompanions += paths.size;
    state.linkerMapGuesses.delete(key);
    return paths.size;
};
const noteLinkerMapGuess = (state, location) => {
    // Once a map or script declaration was discarded, this map may be its target.
    if (state.mapTargetsDiscarded) {
        state.skippedMaps += 1;
        state.skippedCompanions += 1;
        return;
    }
    const key = memberLocationKey(state, location);
    const paths = state.linkerMapGuesses.get(key) ?? new Set();
    state.linkerMapGuesses.set(key, paths.add(location));
};
/** Retain each unresolved occurrence until declarations and all members are known. */
const noteUncertainLinkerMap = (state, map) => {
    const key = memberLocationKey(state, map.location);
    const spelling = anchoredLocation(state, map.location);
    const paths = state.uncertainLinkerMaps.get(key) ?? new Map();
    const occurrences = paths.get(spelling) ?? new Set();
    paths.set(spelling, occurrences.add(map.occurrence ?? map));
    state.uncertainLinkerMaps.set(key, paths);
};
/**
 * An owner's stated role or a declaration outranks the member's name, and an
 * inventory path role is only that name: a `.map` that an owner marks as
 * JavaScript or a page loads as a script is not a map.
 */
const isDeclaredMap = (state, member) => {
    if (member.kindStated && member.kind === "source-map")
        return true;
    const key = memberLocationKey(state, member.location);
    if (state.mapTargets.has(key))
        return true;
    if (member.kind === "javascript" || isScriptTarget(state, member.location))
        return false;
    return isSourceMap(member.logical, member.kind);
};
/** Keep normalized lookup separate from exact spelling and source occurrence. */
const recordMemberCompletion = (state, location, completion) => {
    const key = memberLocationKey(state, location);
    const bucket = state.examinedMembers.get(key) ?? new Map();
    const spelling = anchoredLocation(state, location);
    const members = bucket.get(spelling) ?? new Set();
    members.add(completion);
    bucket.set(spelling, members);
    state.examinedMembers.set(key, bucket);
};
/** A path reference is complete only when every exact matching source occurrence was examined in that role. */
const completedTarget = (state, location, role) => {
    const bucket = state.examinedMembers.get(memberLocationKey(state, location));
    const exact = bucket?.get(anchoredLocation(state, location));
    // Inventory normalizes some package paths. Without an exact spelling,
    // completion holds only if every candidate in that lookup bucket has it.
    const candidates = exact === undefined
        ? [...(bucket?.values() ?? [])].flatMap((members) => [...members])
        : [...exact];
    return candidates.length > 0 && candidates.every((member) => member[role]);
};
/**
 * A declared map or script target that was never reached was not assessed.
 * When no declared spelling was reached, another spelling of the target may
 * be the declared map, so its linker-map guess is no companion evidence.
 */
const noteUnreachedTargets = (state) => {
    for (const [target, spellings] of state.mapTargets) {
        const examined = [...spellings].every((spelling) => completedTarget(state, spelling, "map"));
        if (!examined)
            state.skippedMaps += 1;
        if (state.claimedMapTargets.has(target))
            continue;
        const guesses = state.linkerMapGuesses.get(target);
        if (guesses === undefined)
            continue;
        state.linkerMapGuesses.delete(target);
        state.skippedCompanions += guesses.size;
        if (examined)
            state.skippedMaps += guesses.size;
    }
    for (const spellings of state.scriptTargets.values())
        if (![...spellings].every((spelling) => completedTarget(state, spelling, "script")))
            state.skippedMaps += 1;
};
const scanText = (state, member, byteLength, text) => {
    if (byteLength > MAX_RELEASE_EXPOSURE_TEXT_MEMBER_BYTES ||
        state.textBytes + byteLength > MAX_RELEASE_EXPOSURE_TEXT_BYTES) {
        state.skippedText += 1;
        return;
    }
    state.textBytes += byteLength;
    if (text === null) {
        state.skippedText += 1;
        return;
    }
    if (text.complete)
        state.scannedText += 1;
    else
        state.skippedText += 1;
    state.visitText(text.text, member.location);
};
/**
 * Probe a package member that is neither text nor a map. Only its header is
 * read unless the bytes declare a PE, so large binary members cost no budget
 * that a later source map or text member needs.
 */
const examinePackagedBinary = async (state, member, context) => {
    const probe = await member.read(MAX_RELEASE_EXPOSURE_MEMBER_PROBE_BYTES);
    if (probe.kind === "unread") {
        // `examineMember` counts this failed read.
        noteUnreadBinary(state, member, false);
        return false;
    }
    const header = probe.kind === "bytes" ? probe.bytes : probe.prefix;
    const native = asNativeFormat(member.format) ??
        (header === null
            ? null
            : sniffNativeFormat(header, probe.kind === "bytes" ? header.length : member.declaredSize));
    if (native === null)
        noteUnresolvedPeRead(state, member, probe);
    if (native === null &&
        header !== null &&
        probeNestedAsar(state, member.location, header, probe.kind === "bytes")) {
        noteNestedPackage(state, "asar", member.location);
        return true;
    }
    let probedImage = null;
    if (native !== null) {
        state.packagedNative += 1;
        probedImage = await probePackagedImage(state, member, native, context);
    }
    else
        await examineProbedText(state, member, probe, context);
    if (native !== "pe")
        return true;
    if (context.signal?.aborted)
        throw cancelledBy(OPERATION, context.signal);
    if (state.packagedPeReads >= MAX_RELEASE_EXPOSURE_PACKAGED_PE_READS) {
        notePeNotExamined(state, member.location);
        return true;
    }
    state.packagedPeReads += 1;
    const image = probe.kind === "bytes"
        ? probe
        : (probedImage ??
            (await member.read(MAX_RELEASE_EXPOSURE_PACKAGED_PE_BYTES)));
    if (image.kind === "bytes")
        readPdb(state, image.bytes, member.location);
    else
        notePeNotExamined(state, member.location);
    return image.kind !== "unread";
};
const peHeaderOfRead = (member, loaded) => {
    const header = headerOfRead(loaded);
    return header === null
        ? "other"
        : peHeaderState(header, loaded.kind === "bytes" ? header.length : member.declaredSize);
};
const noteUnresolvedPeRead = (state, member, loaded) => noteUnresolvedPe(state, member.location, peHeaderOfRead(member, loaded), member.packageFormat !== null);
const noteUnresolvedPe = (state, location, header, packaged = false) => {
    if (header === "malformed") {
        state.pdbFailed += 1;
        pushLimitation(state, `Could not decode the PE header in ${location} to inspect debug records.`);
        return true;
    }
    if (header !== "unexamined")
        return false;
    notePeNotExamined(state, location);
    if (packaged) {
        state.packagedNative += 1;
        noteUnexaminedPackage(state);
    }
    return true;
};
const recordPdbResult = (state, parsed, imagePath) => {
    if (!parsed.ok) {
        state.pdbFailed += 1;
        pushLimitation(state, `${imagePath}: ${parsed.error.message}`);
    }
    else if (parsed.value !== undefined) {
        const record = parsed.value;
        if (record.pdbPath !== null)
            pushSample(state.pdbPaths, record.pdbPath);
        else if (state.pdbPathBytes.length < MAX_RELEASE_EXPOSURE_SAMPLES &&
            !state.pdbPathBytes.some(({ image_path, bytes_hex }) => image_path === imagePath && bytes_hex === record.pdbPathBytesHex))
            state.pdbPathBytes.push({
                image_path: imagePath,
                bytes_hex: record.pdbPathBytesHex,
                encoding: "unknown",
            });
        pushSample(state.pdbImagePaths, imagePath);
    }
};
const readPdb = (state, bytes, imagePath) => {
    const header = observeMzWindowsHeader(bytes);
    if (header.state !== "declared" || header.signature !== "PE") {
        state.pdbFailed += 1;
        return;
    }
    state.pdbExamined += 1;
    try {
        recordPdbResult(state, inspectPeCodeViewFromBuffer(bytes, header.offset), imagePath);
    }
    catch {
        state.pdbFailed += 1;
    }
};
const readPdbFromHandle = async (state, handle, imagePath) => {
    const readRange = (offset, length) => offset >= 0 && length >= 0 && offset + length <= handle.prefix.length
        ? Promise.resolve(handle.prefix.subarray(offset, offset + length))
        : handle.readRange(offset, length);
    let header = observeMzWindowsHeader(handle.prefix, handle.size);
    if (header.state === "signature-needed") {
        const sigLength = Math.min(4, handle.size - header.offset);
        const sigBytes = sigLength > 0
            ? await readRange(header.offset, sigLength)
            : Buffer.alloc(0);
        header = observeMzWindowsHeader(handle.prefix, handle.size, {
            offset: header.offset,
            bytes: sigBytes,
        });
    }
    if (header.state !== "declared" || header.signature !== "PE") {
        state.pdbFailed += 1;
        return;
    }
    state.pdbExamined += 1;
    try {
        recordPdbResult(state, await inspectPeCodeViewFromReader({ size: handle.size, readRange }, header.offset), imagePath);
    }
    catch {
        state.pdbFailed += 1;
    }
};
const examinePdb = async (filePath, expectedSha256, state, { signal, resources, maxFileBytes }) => {
    if (state.pdbAttempts >= PDB_READ_LIMIT) {
        state.pdbFailed += 1;
        return;
    }
    state.pdbAttempts += 1;
    try {
        await withStableArtifactHandle(filePath, maxFileBytes, {
            retainBytes: (size) => Math.min(size, 4096),
            signal,
            resourceScope: resources,
        }, async (handle) => {
            if (expectedSha256 !== undefined && handle.sha256 !== expectedSha256)
                throw new ArtifactReaderFailure("integrity", `Member changed during acquisition: ${filePath}`, { integrityCheck: "member-identity" });
            await readPdbFromHandle(state, handle, filePath);
        });
    }
    catch (cause) {
        rethrowReadFailure(cause);
        state.pdbFailed += 1;
        pushLimitation(state, `Could not read PE debug records from ${filePath}.`);
    }
};
const readOccurrence = async (input, occurrence, ordinals, containers, byId, formatOf, nodeSha, state, budget) => {
    const parent = occurrence.parent_occurrence_id === null
        ? undefined
        : byId.get(occurrence.parent_occurrence_id);
    const packaged = packageAncestor(occurrence, byId, formatOf);
    const container = packaged ?? parent;
    const containerFormat = container === undefined ? null : formatOf(container);
    const extractable = containerFormat !== null && EXTRACTABLE.has(containerFormat);
    const compressed = occurrence.compressed_size !== null && occurrence.compressed_size > 0;
    const located = occurrence.source_location;
    if (extractable &&
        container !== undefined &&
        containerFormat !== null &&
        (compressed || located === null)) {
        const containerPath = diskPath(input, container, byId, formatOf);
        if (containerPath === null)
            return { kind: "unread" };
        return readContainerMember(input, container, containerPath, containerFormat, shaOf(container, nodeSha), shaOf(occurrence, nodeSha), occurrence, ordinals, containers, budget, state);
    }
    if (located !== null && !compressed && parent !== undefined) {
        if (input.snapshot !== null &&
            parent.parent_occurrence_id === null &&
            located.offset >= 0 &&
            located.offset + located.length <= input.snapshot.length)
            return fitAllowance(input.snapshot.subarray(located.offset, located.offset + located.length), budget);
        const parentPath = diskPath(input, parent, byId, formatOf);
        if (parentPath !== null) {
            const bytes = await readSpan(parentPath, located.offset, Math.min(located.length, budget), state, input, (message) => pushLimitation(state, message));
            if (bytes === null)
                return { kind: "unread" };
            return located.length > budget
                ? overAllowance(bytes)
                : { kind: "bytes", bytes };
        }
    }
    const filePath = diskPath(input, occurrence, byId, formatOf);
    if (filePath === null)
        return { kind: "unread" };
    if (input.snapshot !== null && filePath === input.path)
        return fitAllowance(input.snapshot, budget);
    return readDiskMember(filePath, budget, shaOf(occurrence, nodeSha), state, input, (message) => pushLimitation(state, message));
};
const embeddedPackageFormat = async (filePath, nativeFormat, state, context, location, expectedSha256) => {
    try {
        return await withMemberDescriptor(filePath, context, async (source) => {
            if (source.initial.size > context.maxFileBytes) {
                pushLimitation(state, `Did not probe ${location} for an embedded package because it exceeds ${String(context.maxFileBytes)} bytes.`);
                return { kind: "unreadable" };
            }
            const probes = new ArtifactEmbeddedFormatProbes(filePath, source, context.signal);
            const classified = await classifyEmbeddedExecutablePackage(probes, nativeFormat, context.signal);
            if (classified.status === "present")
                return { kind: "package", format: classified.package.format };
            if (classified.status === "unknown") {
                for (const limitation of classified.limitations)
                    pushLimitation(state, `${location}: ${limitation}`);
                return { kind: "unreadable" };
            }
            // A negative probe clears member coverage, so it only stands for the
            // image inventory hashed: a replacement is a changed member, not an
            // image without a package.
            if (expectedSha256 !== undefined) {
                const digest = await hashStableRootArtifactHandle(filePath, source.handle, source.initial, context.signal);
                if (digest.sha256 !== expectedSha256)
                    throw new ArtifactReaderFailure("integrity", `Member changed during acquisition: ${filePath}`, { integrityCheck: "member-identity" });
            }
            return { kind: "absent" };
        });
    }
    catch (cause) {
        rethrowReadFailure(cause);
        pushLimitation(state, `Could not probe ${location} for an embedded package.`);
        return { kind: "unreadable" };
    }
};
/**
 * The embedded-package probes read carrier offsets from a file, and a package
 * member has no file of its own, so its bytes stay on disk for the probe alone.
 */
const embeddedPackageFormatOfBytes = async (bytes, member, nativeFormat, state, context) => {
    try {
        const root = await mkdtemp(join(tmpdir(), "rea-release-member-"));
        const owner = {
            kind: "lease",
            resource: root,
            lease: { release: () => rm(root, { force: true, recursive: true }) },
        };
        let settled;
        try {
            const filePath = join(root, "member");
            await writeFile(filePath, bytes, { flag: "wx", mode: 0o600 });
            settled = ok(await embeddedPackageFormat(filePath, nativeFormat, state, context, member.location));
        }
        catch (cause) {
            settled = err(cause);
        }
        // The directory holds the member's bytes, so a failed removal stays owned.
        const removal = await context.resources.release(owner);
        if (removal.kind === "failed")
            throw context.resources.cleanupFailure(settled.ok
                ? { kind: "completed" }
                : { kind: "failed", cause: settled.error }, [removal]);
        if (!settled.ok)
            throw settled.error;
        return settled.value;
    }
    catch (cause) {
        rethrowReadFailure(cause);
        pushLimitation(state, `Could not probe ${member.location} for an embedded package.`);
        return { kind: "unreadable" };
    }
};
/**
 * A packaged executable can carry its own package, whose members this scan does
 * not expand. Only an image the embedded-package owner cleared leaves member
 * coverage intact. All members share one file's byte allowance.
 */
const probePackagedImage = async (state, member, nativeFormat, context) => {
    const bytesReadBefore = state.memberBytesRead;
    const allowance = context.maxFileBytes - state.packagedProbeBytes;
    const image = allowance > 0 ? await member.read(allowance) : null;
    if (image?.kind !== "bytes") {
        state.packagedProbeBytes += Math.min(Math.max(allowance, 0), state.memberBytesRead - bytesReadBefore);
        state.unprobedImages += 1;
        noteUnexaminedPackage(state);
        pushLimitation(state, `Did not probe ${member.location} for an embedded package.`);
        return null;
    }
    state.packagedProbeBytes += image.bytes.length;
    const probe = await embeddedPackageFormatOfBytes(image.bytes, member, nativeFormat, state, context);
    if (probe.kind === "unreadable")
        noteUnexaminedPackage(state);
    else if (probe.kind === "package")
        noteNestedPackage(state, probe.format, member.location);
    return nativeFormat === "pe" &&
        image.bytes.length <= MAX_RELEASE_EXPOSURE_PACKAGED_PE_BYTES
        ? image
        : null;
};
const scanEmbeddedPackage = async (input, occurrence, filePath, nativeFormat, containers, state) => {
    if (state.embeddedProbes >= EMBEDDED_PROBE_LIMIT) {
        noteUnexaminedPackage(state);
        state.unprobedImages += 1;
        pushLimitation(state, `Stopped probing native images for embedded packages after ${String(EMBEDDED_PROBE_LIMIT)} files.`);
        return;
    }
    state.embeddedProbes += 1;
    const probe = await embeddedPackageFormat(filePath, nativeFormat, state, input, filePath, state.nativeDigests.get(filePath));
    if (probe.kind === "unreadable") {
        noteUnexaminedPackage(state);
        return;
    }
    if (probe.kind === "absent")
        return;
    state.formats.add(probe.format);
    await scanUnexpandedContainer(input, occurrence, filePath, probe.format, containers, state, state.nativeDigests.get(filePath));
};
const scanUnexpandedContainer = async (input, occurrence, filePath, format, containers, state, expectedSha256) => {
    let listing;
    try {
        const container = await openContainer(containers, occurrence.occurrence_id, filePath, format, expectedSha256 ??
            input.inventory?.nodes.find((node) => node.artifact_id === occurrence.artifact_id)?.sha256, state, input.signal);
        if (container === null) {
            noteUnexaminedPackage(state);
            return;
        }
        listing = await listContainer(container, state, input.signal, (entry) => noteUnlistedEntry(state, entry));
    }
    catch (cause) {
        rethrowReadFailure(cause);
        noteUnexaminedPackage(state);
        pushLimitation(state, `Could not list ${filePath}.`);
        return;
    }
    for (const entry of listing.entries) {
        if (input.signal?.aborted)
            throw cancelledBy(OPERATION, input.signal);
        const location = `${filePath}/${entry.path}`;
        if (hasCompanionName(entry.path))
            state.companionPaths.add(location);
        noteUnfollowedMapLink(state, entry.kind, entry.path, location);
        if (entry.kind !== "file")
            continue;
        const stated = ownerStatedKind(entry.formatMetadata);
        await examineMember(state, input, {
            logical: entry.path,
            format: stated === "javascript" ? "javascript-bundle" : "file",
            kind: stated ?? "file",
            kindStated: stated !== null,
            encrypted: entry.encrypted,
            declaredSize: entry.declaredSize,
            location,
            packageFormat: format,
            read: (budget) => readListedEntry(containers.get(occurrence.occurrence_id), entry, filePath, budget, state, input.signal),
        });
    }
};
/** An unlisted package leaves every member-based check undecided. */
const noteUnexaminedPackage = (state) => {
    state.unreadable += 1;
    state.coverageUnknown = true;
};
const noteNestedPackage = (state, format, location) => {
    state.formats.add(format);
    noteUnexaminedPackage(state);
    pushLimitation(state, `Nested package ${location} was not expanded.`);
};
/**
 * The ASAR owner's signature test. A match does not establish a valid archive.
 * A probe that stops at the header admission, or runs out of a prefix read
 * before it decides, leaves the member undecided rather than not an ASAR: the
 * member may still carry a package nothing here reads, so coverage becomes
 * unknown while the member is examined as whatever else it may be.
 */
const probeNestedAsar = (state, location, bytes, complete) => {
    const observed = createAsarHeaderSignatureProbe(state.asarHeaderAdmission).write(bytes);
    if (observed.state === "matched")
        return true;
    if (observed.state === "limit" ||
        (observed.state === "pending" &&
            !complete &&
            observed.extents !== undefined)) {
        noteUnexaminedPackage(state);
        pushLimitation(state, `Could not decide whether ${location} holds an ASAR within the header admission.`);
    }
    return false;
};
const readListedEntry = async (container, entry, filePath, budget, state, signal) => {
    if (container === undefined)
        return { kind: "unread" };
    try {
        return await readEntryBytes(container.reader, entry, budget, state, signal);
    }
    catch (cause) {
        rethrowReadFailure(cause);
        pushLimitation(state, `Could not read ${entry.path} from ${filePath}.`);
        return { kind: "unread" };
    }
};
const readContainerMember = async (input, parent, parentPath, parentFormat, expectedSha256, memberSha256, occurrence, ordinals, containers, budget, state) => {
    const format = asPackageFormat(parentFormat);
    if (format === null)
        return { kind: "unread" };
    try {
        const container = await openContainer(containers, parent.occurrence_id, parentPath, format, expectedSha256, state, input.signal);
        if (container === null)
            return { kind: "unread" };
        const { byPath } = await listContainer(container, state, input.signal);
        const entry = byPath.get(entryPath(occurrence, parent))?.[ordinals.get(occurrence.occurrence_id) ?? 0];
        if (entry === undefined || entry.kind !== "file")
            return { kind: "unread" };
        // The container digest binds packed members to the captured snapshot. An
        // unpacked member is read from its companion on disk, so it is bound to
        // the digest inventory recorded for that member instead.
        return await readEntryBytes(container.reader, entry, budget, state, input.signal, entry.unpacked === true && memberSha256 !== undefined
            ? {
                sha256: memberSha256,
                changed: `ASAR member changed before interpretation: ${occurrence.logical_path}`,
            }
            : undefined);
    }
    catch (cause) {
        rethrowReadFailure(cause);
        pushLimitation(state, `Could not read ${occurrence.logical_path}.`);
        return { kind: "unread" };
    }
};
const openContainer = async (containers, id, filePath, format, expectedSha256, state, signal) => {
    let container = containers.get(id);
    if (container === undefined) {
        if (containers.size >= OPEN_CONTAINER_LIMIT) {
            pushLimitation(state, `Stopped opening package readers after ${String(OPEN_CONTAINER_LIMIT)} containers.`);
            return null;
        }
        if (signal?.aborted)
            throw cancelledBy(OPERATION, signal);
        const reader = createArtifactReader(filePath, format, {
            environment: process.env,
            unreadableDirectories: "omit",
            asarHeaderAdmission: state.asarHeaderAdmission,
        });
        if (reader === undefined)
            return null;
        container = {
            path: filePath,
            reader,
            unverifiedSha256: expectedSha256,
            listing: null,
        };
        containers.set(id, container);
    }
    if (container.unverifiedSha256 !== undefined) {
        await container.reader.prepareContainer?.(container.unverifiedSha256, signal);
        container.unverifiedSha256 = undefined;
    }
    return container;
};
const listContainer = async (container, state, signal, onPastCap) => {
    if (container.listing !== null)
        return container.listing;
    const listed = [];
    const byPath = new Map();
    const traversal = new ArtifactTraversalObservation();
    let count = 0;
    let truncated = false;
    for await (const entry of traversal.entries(container.reader, signal)) {
        count += 1;
        if (count > CONTAINER_LIST_LIMIT) {
            if (!truncated) {
                truncated = true;
                state.coverageUnknown = true;
                pushLimitation(state, `Stopped listing a package after ${String(CONTAINER_LIST_LIMIT)} entries.`);
            }
            onPastCap?.(entry);
            continue;
        }
        listed.push(entry);
        const key = logicalPathNfc(entry.path).replace(/\/+$/u, "");
        appendToMapList(byPath, key, entry);
    }
    const coverage = traversal.snapshot();
    if (coverage.status === "unknown")
        state.coverageUnknown = true;
    for (const limitation of coverage.limitations)
        pushLimitation(state, limitation);
    const listing = { entries: listed, byPath };
    container.listing = listing;
    return listing;
};
const readEntryBytes = async (reader, entry, budget, state, signal, expected) => {
    const stream = await reader.open(entry, signal);
    return readStreamBounded(stream, budget, state, signal, expected);
};
/**
 * List the parent directory up to the sibling allowance. The stream stops at
 * the allowance, so a very large directory costs no more than the limit.
 */
const listSiblings = async (directory, state, { signal, resources, siblingCleanup }) => {
    let owner;
    try {
        owner = new OwnedDirectoryHandle(await opendir(directory));
    }
    catch {
        noteIncompleteSiblings(state);
        return [];
    }
    const entries = [];
    let listed;
    try {
        let truncated = false;
        for (;;) {
            if (signal?.aborted)
                throw cancelledBy(OPERATION, signal);
            const entry = await owner.handle.read();
            if (entry === null)
                break;
            if (entries.length >= SIBLING_LIST_LIMIT) {
                truncated = true;
                break;
            }
            entries.push(entry);
        }
        listed = ok(truncated);
    }
    catch (cause) {
        listed = err(cause);
    }
    const attempt = await resources.release({
        kind: "directory-handle",
        resource: `directory beside the selected file: ${directory}`,
        handle: owner,
    });
    if (attempt.kind === "failed")
        siblingCleanup.push(attempt);
    if (!listed.ok && listed.error instanceof AnalysisError)
        throw listed.error;
    if (!listed.ok || listed.value)
        noteIncompleteSiblings(state);
    return entries;
};
const noteIncompleteSiblings = (state) => {
    state.skippedCompanions += 1;
    pushLimitation(state, "The directory beside the selected file could not be listed completely.");
};
const scanSiblings = async (input, state) => {
    const directory = dirname(input.path);
    const own = basename(input.path);
    for (const entry of await listSiblings(directory, state, input)) {
        if (input.signal?.aborted)
            throw cancelledBy(OPERATION, input.signal);
        if (entry.name === own)
            continue;
        const sibling = appendCallerPath(directory, entry.name);
        if (hasCompanionName(entry.name)) {
            state.companionPaths.add(sibling);
            continue;
        }
        if (!entry.name.toLowerCase().endsWith(".map"))
            continue;
        if (isJavaScriptSourceMapName(entry.name))
            continue;
        // A declared map stays a source map and a loaded script stays a script,
        // and `noteUnreachedTargets` counts either one.
        if (claimMapTarget(state, sibling) || isScriptTarget(state, sibling))
            continue;
        // A link is not followed, so a linker map it names stays unread, not absent.
        if (entry.isSymbolicLink()) {
            state.skippedCompanions += 1;
            continue;
        }
        if (!entry.isFile())
            continue;
        await classifySiblingMap(sibling, state, input);
    }
};
/**
 * Siblings are in scope only for debug-companion discovery, so a sibling map
 * never reaches the selected artifact's source-map counts. Its read still
 * spends the same map count, or a directory of .map files would multiply the
 * byte allowance by the listing allowance.
 */
const classifySiblingMap = async (sibling, state, input) => {
    const { hasSlot, bytes } = chargeMapRead(state);
    const loaded = await readDiskMember(sibling, bytes, undefined, state, input, (message) => pushLimitation(state, message));
    if (loaded.kind === "unread") {
        state.skippedCompanions += 1;
        return;
    }
    const prefix = loaded.kind === "bytes" ? loaded.bytes : loaded.prefix;
    if (loaded.kind === "bytes" && hasSlot && parsesAsSourceMap(loaded.bytes))
        return;
    // A native header outranks the name, as it does for a member.
    if (prefix !== null &&
        sniffNativeFormat(prefix, loaded.kind === "bytes" ? prefix.length : null) !== null)
        return;
    // A Node shebang names a script, as it does for a member's `.map`.
    if (prefix !== null && hasNodeShebang(prefix))
        return;
    // An undecided PE header may be native, so it is no linker-map evidence,
    // nor is a shebang whose program an unresolved variable names.
    const pe = prefix === null
        ? "other"
        : peHeaderState(prefix, loaded.kind === "bytes" ? prefix.length : null);
    if (prefix === null ||
        pe === "unexamined" ||
        pe === "malformed" ||
        mayHaveSourceMapPrefix(prefix) ||
        nodeShebang(prefix) === undefined)
        state.skippedCompanions += 1;
    else
        noteLinkerMapGuess(state, sibling);
};
/**
 * Readers do not follow links, so a map one names, or a map a script or page
 * it names could hold, stays unread, not absent. The link is one omission
 * however many declarations reach it.
 */
const noteUnfollowedMapLink = (state, kind, logical, location) => {
    if (kind !== "symlink")
        return;
    if (!isSourceMap(logical, "file") &&
        !canDeclareMap({ kind: "file", logical }))
        return;
    recordMemberCompletion(state, location, { map: true, script: true });
    state.skippedMaps += 1;
    // A generic `.map` link may name a linker map, as an unread map may.
    if (isSourceMap(logical, "file") && !isJavaScriptSourceMapName(logical))
        state.skippedCompanions += 1;
};
const noteUnlistedEntry = (state, entry) => {
    noteUnfollowedMapLink(state, entry.kind, entry.path, entry.path);
    if (entry.kind !== "file")
        return;
    if (entry.encrypted)
        state.unreadable += 1;
    if (isSourceMap(entry.path, "file")) {
        noteUnreadMap(state, namedMapReference(entry.path, entry.path), null);
        state.skippedText += 1;
    }
    else if (isText(entry.path, "file"))
        state.skippedText += 1;
};
const pushSample = (samples, value) => {
    if (value.length === 0 ||
        samples.includes(value) ||
        samples.length >= MAX_RELEASE_EXPOSURE_SAMPLES)
        return;
    samples.push(value);
};
const pushLimitation = (state, message) => {
    if (!state.limitations.retains(message))
        state.limitations.push(message);
};
