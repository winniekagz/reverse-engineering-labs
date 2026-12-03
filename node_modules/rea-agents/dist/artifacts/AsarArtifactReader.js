import { appendCallerPath } from "../filesystem/callerPath.js";
import { localPathStringSchema } from "../domain/localPath.js";
import { DEFAULT_ASAR_HEADER_ADMISSION, } from "../config/asarHeaderAdmission.js";
import { artifactIntegrityDetails } from "../domain/artifactIntegrity.js";
import { AnalysisError } from "../domain/analysisErrorBase.js";
import { assertStableRegularFileIdentity, RegularFileChangedError, } from "../filesystem/RegularFile.js";
import { constants } from "node:fs";
import { lstat, mkdtemp, open, realpath, rm, } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { isAbsolute, join, relative, sep } from "node:path";
import { Readable } from "node:stream";
import { ArtifactEntryContentUnavailable, ArtifactReaderFailure, artifactFormatFailure, malformedArtifact, truncatedArtifact, copyArtifactEntry, sameArtifactEntry, readArtifactFileChunks, assertArtifactSelectedSource, admitAsarHeader, readAsarHeader, } from "../resources/index.js";
import { readValidatedAsarEntry, readValidatedAsarRange, } from "./AsarEntryStream.js";
import { OwnedFileHandle } from "../filesystem/OwnedFileHandle.js";
import { assertAsarReadActive, asarCancellationFailure, asarFailure, } from "./AsarFailure.js";
import { readAsarListing } from "./AsarListing.js";
const SNAPSHOT_CHUNK_BYTES = 256 * 1024;
/**
 * Electron ASAR reader with strict header decoding and range-streamed member reads.
 *
 * An entry marked `unpacked` is metadata, not an integrity exemption: Electron
 * stores its bytes beside the archive in `<archive>.unpacked`, and callers must
 * hash those companion bytes against the archive's declared integrity value.
 */
export class AsarArtifactReader {
    path;
    options;
    format = "asar";
    #extents;
    #selectedCanonicalSource;
    #entries = new Map();
    #ownedHandles = new Map();
    #snapshot;
    #snapshotHandle;
    #snapshotStatsChecked = false;
    #snapshotRoot;
    #snapshotOperation = Promise.resolve();
    #snapshotGeneration = 0;
    constructor(path, options = {}) {
        this.path = path;
        this.options = options;
    }
    async *entries(signal, options) {
        const generation = this.#snapshotGeneration;
        let paths;
        try {
            await this.prepareContainer(undefined, signal);
            paths = await this.#withSnapshotOperation(async () => {
                const snapshotPath = this.#snapshotPath();
                this.#resetArchiveState();
                this.#entries.clear();
                const admitted = await this.#admitHeader(snapshotPath, signal);
                this.#extents = {
                    archiveBytes: admitted.archiveBytes,
                    headerBytes: admitted.headerBytes,
                    jsonBytes: admitted.jsonBytes,
                };
                assertAsarReadActive(signal);
                try {
                    return await readAsarListing(admitted.header, signal, this.options.headerAdmission?.listing);
                }
                catch (cause) {
                    // Listing names members relative to this archive; keep which archive.
                    if (!(cause instanceof ArtifactReaderFailure))
                        throw cause;
                    if (cause.parseFailure !== undefined)
                        throw artifactFormatFailure({
                            ...cause.parseFailure,
                            detail: `${cause.parseFailure.detail} in ${this.path}`,
                        }, { cause });
                    if (cause.reason === "path")
                        throw new ArtifactReaderFailure("path", `${cause.message} in ${this.path}`, { cause });
                    throw cause;
                }
            }, signal);
        }
        catch (cause) {
            // A typed analysis failure already owns its public classification.
            if (cause instanceof AnalysisError)
                throw cause;
            throw asarFailure(this.path, "inventory", cause);
        }
        for (const facts of paths) {
            this.#assertInventoryActive(generation, signal);
            const { path, kind } = facts;
            const providerPath = path.split("/").join(sep);
            const entry = {
                path,
                kind,
                declaredSize: facts.size,
                compressedSize: null,
                executable: facts.executable,
                encrypted: false,
                byteOffset: null,
                declaredIntegrity: facts.declaredIntegrity,
                unpacked: facts.unpacked,
                limitations: [
                    ...facts.limitations,
                    ...(kind === "symlink"
                        ? ["ASAR symlink target was not followed or disclosed."]
                        : []),
                ],
                adapterKey: providerPath,
            };
            if (facts.kind === "file")
                this.#entries.set(providerPath, {
                    facts,
                    entry: copyArtifactEntry(entry),
                });
            yield entry;
        }
        this.#assertInventoryActive(generation, signal);
        // The listing names every member record the header declares.
        options?.onCoverage?.({ status: "complete", limitations: [] });
    }
    #assertInventoryActive(generation, signal) {
        assertAsarReadActive(signal);
        if (generation !== this.#snapshotGeneration)
            throw new ArtifactReaderFailure("unavailable", "ASAR inventory snapshot was closed");
    }
    async #admitHeader(snapshotPath, signal) {
        const headerHandle = await this.#ensureSnapshotHandle(signal);
        let admission;
        try {
            const extents = this.#reusableAdmittedExtents() ??
                (await admitAsarHeader(headerHandle, signal, this.options.headerAdmission));
            admission = {
                ok: true,
                value: {
                    ...extents,
                    header: await readAsarHeader(headerHandle, extents, signal),
                },
            };
        }
        catch (cause) {
            admission = { ok: false, cause };
        }
        if (!admission.ok) {
            try {
                await this.#closeOwnedHandle(headerHandle);
            }
            catch (cleanupCause) {
                throw ArtifactReaderFailure.withCleanup(admission.cause, ArtifactReaderFailure.cleanupObservation(cleanupCause, snapshotPath));
            }
            throw admission.cause;
        }
        this.#snapshotStatsChecked = true;
        return admission.value;
    }
    async open(entry, signal) {
        return this.#withSnapshotOperation(() => this.#openEntry(entry, signal), signal);
    }
    async #openEntry(entry, signal) {
        assertAsarReadActive(signal);
        const state = this.#entries.get(entry.adapterKey);
        if (state === undefined && entry.kind !== "file")
            throw new ArtifactReaderFailure("path", "ASAR entry is not a regular file");
        if (state === undefined)
            throw new ArtifactReaderFailure("integrity", `ASAR entry was not produced by this reader: ${entry.path}`, { integrityCheck: "foreign-entry" });
        if (!sameArtifactEntry(entry, state.entry))
            throw new ArtifactReaderFailure("integrity", `ASAR entry metadata changed since inventory: ${state.entry.path}`, { integrityCheck: "entry-metadata" });
        if (state.entry.unpacked)
            return this.#openUnpackedStream(state.entry, signal);
        return this.#openPackedStream(state, signal);
    }
    async #openPackedStream(state, signal) {
        const { facts, entry: producedEntry } = state;
        const archiveSize = this.#extents?.archiveBytes;
        const headerSize = this.#extents?.headerBytes;
        const offset = facts.packedOffset;
        const start = offset === undefined || headerSize === undefined
            ? undefined
            : 8 + headerSize + offset;
        if (facts.size === null)
            throw new ArtifactEntryContentUnavailable(`ASAR entry declares no readable size: ${producedEntry.path}`, "ASAR packed entry bytes were not read because its declared size cannot bound them; no content hash or child artifact was produced.", undefined, artifactIntegrityDetails(producedEntry.path, producedEntry.declaredIntegrity, null, false));
        // An absent, negative, padded or unsafe offset declaration is malformed;
        // only a valid range that runs past the archive is truncated.
        if (archiveSize === undefined ||
            start === undefined ||
            !Number.isSafeInteger(start))
            throw malformedArtifact("asar", `ASAR entry declares an invalid offset: ${producedEntry.path}`, { field: "offset" });
        if (start > archiveSize || facts.size > archiveSize - start)
            throw truncatedArtifact("asar", `ASAR entry range is outside its container: ${producedEntry.path}`, {
                offset: start,
                field: "offset",
                availableBytes: Math.max(0, archiveSize - start),
                requiredBytes: facts.size,
            });
        const snapshotPath = this.#snapshotPath();
        if (facts.size === 0)
            return Readable.from([]);
        let openedNew = false;
        let handle;
        try {
            const needsOpen = this.#snapshotHandle === undefined ||
                !this.#ownedHandles.has(this.#snapshotHandle);
            const openedHandle = await this.#ensureSnapshotHandle(signal);
            openedNew = needsOpen;
            handle = openedHandle;
            if (!this.#snapshotStatsChecked) {
                const observed = await openedHandle.stat();
                assertAsarReadActive(signal);
                if (!observed.isFile() || observed.size !== archiveSize)
                    throw new ArtifactReaderFailure("integrity", `ASAR container changed before read: ${producedEntry.path}`, { integrityCheck: "container-identity" });
                this.#snapshotStatsChecked = true;
            }
            const output = readValidatedAsarRange(openedHandle, start, facts.size, producedEntry.path, this.path, signal);
            this.#trackOwnedStream(openedHandle, output);
            handle = undefined;
            return output;
        }
        catch (cause) {
            const failure = asarFailure(this.path, `read ${producedEntry.path}`, cause);
            if (handle !== undefined && openedNew) {
                try {
                    await this.#closeOwnedHandle(handle);
                }
                catch (cleanupCause) {
                    throw ArtifactReaderFailure.withCleanup(failure, ArtifactReaderFailure.cleanupObservation(cleanupCause, snapshotPath));
                }
            }
            throw failure;
        }
    }
    /** Capture once per reader lifetime; bind all interpretation to these exact bytes. */
    async prepareContainer(expectedSha256, signal, expectedBytes) {
        await this.#withSnapshotOperation(async () => {
            assertAsarReadActive(signal);
            await this.#validateSelectedArchive();
            if (this.#snapshot === undefined && this.#snapshotRoot !== undefined)
                await this.#closeSnapshot();
            if (this.#snapshot === undefined)
                await this.#captureSnapshot(signal);
            if ((expectedSha256 !== undefined &&
                this.#snapshot?.sha256 !== expectedSha256) ||
                (expectedBytes !== undefined && this.#snapshot?.bytes !== expectedBytes))
                throw new ArtifactReaderFailure("integrity", `ASAR container changed before interpretation: ${this.path}`, { integrityCheck: "container-identity" });
        }, signal);
    }
    /** Read the same captured container that supplies headers and packed members. */
    async openContainer(signal) {
        await this.prepareContainer(undefined, signal);
        return this.#withSnapshotOperation(async () => {
            assertAsarReadActive(signal);
            const handle = await this.#ensureSnapshotHandle(signal);
            return this.#ownedReadStream(handle, { signal, releaseOnClose: false });
        }, signal);
    }
    async close() {
        this.#snapshotGeneration += 1;
        await this.#withSnapshotOperation(() => this.#closeSnapshot());
    }
    async #captureSnapshot(signal) {
        const admitted = this.options.openFile === undefined ? this.options.admitted : undefined;
        let inputHandle;
        let snapshotWriteHandle;
        let snapshotPath;
        try {
            this.#snapshotRoot = await mkdtemp(join(tmpdir(), "rea-asar-snapshot-"));
            snapshotPath = join(this.#snapshotRoot, "container.asar");
            const hash = createHash("sha256");
            const readHandle = admitted !== undefined
                ? admitted.handle
                : (inputHandle = await this.#openOwned(this.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK));
            snapshotWriteHandle = await open(snapshotPath, constants.O_WRONLY |
                constants.O_CREAT |
                constants.O_EXCL |
                constants.O_NOFOLLOW, 0o600);
            this.#adoptHandle(snapshotWriteHandle, snapshotPath);
            const bytes = await this.#copyToSnapshot(readHandle, snapshotWriteHandle, hash, admitted, signal);
            const completedWrite = snapshotWriteHandle;
            snapshotWriteHandle = undefined;
            await this.#closeOwnedHandle(completedWrite);
            if (inputHandle !== undefined) {
                const completedInput = inputHandle;
                inputHandle = undefined;
                await this.#closeOwnedHandle(completedInput);
            }
            assertAsarReadActive(signal);
            this.#snapshot = {
                path: snapshotPath,
                sha256: hash.digest("hex"),
                bytes,
            };
        }
        catch (cause) {
            let failure = asarFailure(this.path, "snapshot", cause);
            for (const [pending, label] of [
                [snapshotWriteHandle, snapshotPath ?? this.path],
                [inputHandle, this.path],
            ]) {
                if (pending === undefined)
                    continue;
                try {
                    await this.#closeOwnedHandle(pending);
                }
                catch (cleanupCause) {
                    failure = ArtifactReaderFailure.withCleanup(failure, ArtifactReaderFailure.cleanupObservation(cleanupCause, label));
                }
            }
            try {
                if (this.#ownedHandles.size === 0)
                    await this.#closeSnapshot();
            }
            catch (cleanupCause) {
                throw ArtifactReaderFailure.withCleanup(failure, ArtifactReaderFailure.cleanupObservation(cleanupCause, this.#snapshotRoot ?? this.path));
            }
            throw failure;
        }
    }
    async #copyToSnapshot(readHandle, writeHandle, hash, admitted, signal) {
        const buffer = Buffer.allocUnsafe(SNAPSHOT_CHUNK_BYTES);
        let position = 0;
        const limit = admitted?.initial.size;
        for (;;) {
            assertAsarReadActive(signal);
            const toRead = limit === undefined
                ? buffer.length
                : Math.min(buffer.length, limit - position + 1);
            if (toRead <= 0)
                break;
            const { bytesRead } = await readHandle.read(buffer, 0, toRead, position);
            if (limit !== undefined && position + bytesRead > limit)
                throw new ArtifactReaderFailure("integrity", `ASAR container changed before interpretation: ${this.path}`, { integrityCheck: "container-identity" });
            assertAsarReadActive(signal);
            if (bytesRead === 0)
                break;
            const chunk = bytesRead === buffer.length ? buffer : buffer.subarray(0, bytesRead);
            hash.update(chunk);
            await writeHandleAll(writeHandle, chunk);
            position += bytesRead;
        }
        if (admitted !== undefined) {
            if (position !== admitted.initial.size)
                throw new ArtifactReaderFailure("integrity", `ASAR container changed before interpretation: ${this.path}`, { integrityCheck: "container-identity" });
            try {
                await assertStableRegularFileIdentity(admitted.handle, this.path, admitted.initial, {
                    symlinks: "reject",
                    ...(signal === undefined ? {} : { signal }),
                });
            }
            catch (cause) {
                if (cause instanceof RegularFileChangedError)
                    throw new ArtifactReaderFailure("integrity", `ASAR container changed before interpretation: ${this.path}`, {
                        cause: cause.cause ?? cause,
                        integrityCheck: "container-identity",
                    });
                throw cause;
            }
        }
        return position;
    }
    async #closeSnapshot() {
        await this.#closeOwnedHandles();
        const root = this.#snapshotRoot;
        if (root !== undefined) {
            try {
                await (this.options.removeSnapshot ?? defaultRemoveSnapshot)(root);
                if (this.#snapshotRoot === root)
                    this.#snapshotRoot = undefined;
            }
            catch (cause) {
                throw ArtifactReaderFailure.withCleanup(cause, {
                    reason: `Could not remove ASAR snapshot: ${root}`,
                    resources: [root],
                });
            }
        }
        if (root === undefined || this.#snapshotRoot === undefined) {
            this.#snapshot = undefined;
            this.#snapshotHandle = undefined;
            this.#snapshotStatsChecked = false;
            this.#resetArchiveState();
            this.#entries.clear();
        }
    }
    async #withSnapshotOperation(operation, signal) {
        const previous = this.#snapshotOperation;
        let release;
        this.#snapshotOperation = new Promise((resolve) => {
            release = resolve;
        });
        try {
            await waitForOperation(previous, signal);
        }
        catch (cause) {
            void previous.then(release, release);
            throw cause;
        }
        try {
            assertAsarReadActive(signal);
            return await operation();
        }
        finally {
            release();
        }
    }
    #snapshotPath() {
        // Preparation captured a snapshot; only a close queued between preparation
        // and this operation removes it, as `#assertInventoryActive` reports.
        if (this.#snapshot === undefined)
            throw new ArtifactReaderFailure("unavailable", "ASAR snapshot was closed");
        return this.#snapshot.path;
    }
    provenance() {
        return [];
    }
    /** A selected companion cannot silently migrate to another packed target. */
    async #validateSelectedArchive() {
        const selected = this.options.selectedPath;
        if (selected === undefined)
            return;
        // The packed pathname is fixed for this reader; member checks only need
        // to re-observe the caller's independently selected alias.
        this.#selectedCanonicalSource ??= await realpath(this.path);
        await assertArtifactSelectedSource(this.#selectedCanonicalSource, selected);
    }
    async #openUnpackedStream(entry, signal) {
        // Header names retain UTF-16 identity; filesystem encoding may replace
        // unpaired surrogates and select a different companion. Packed members
        // need no filesystem name and remain readable under their original names.
        if (!localPathStringSchema.safeParse(entry.adapterKey).success)
            throw new ArtifactEntryContentUnavailable(`ASAR unpacked member path cannot be represented without replacement: ${JSON.stringify(entry.path)}`, "ASAR unpacked member path cannot be represented without replacement on the local filesystem; companion bytes were not read and no content hash or child artifact was produced.");
        const unpackedRoot = `${this.options.selectedPath ?? this.path}.unpacked`;
        let handle;
        try {
            await this.#validateSelectedArchive();
            const rootMetadata = await lstat(unpackedRoot);
            if (!rootMetadata.isDirectory() || rootMetadata.isSymbolicLink())
                throw new ArtifactReaderFailure("path", "ASAR unpacked companion is not a regular directory");
            const canonicalRoot = await realpath(unpackedRoot);
            const candidate = appendCallerPath(unpackedRoot, entry.adapterKey);
            const canonical = await realpath(candidate);
            const relativePath = relative(canonicalRoot, canonical);
            if (relativePath === ".." ||
                relativePath.startsWith(`..${sep}`) ||
                isAbsolute(relativePath))
                throw new ArtifactReaderFailure("path", `ASAR unpacked entry escaped its companion directory: ${entry.path}`);
            const pathMetadata = await lstat(candidate);
            if (!pathMetadata.isFile() || pathMetadata.isSymbolicLink())
                throw new ArtifactReaderFailure("path", `ASAR unpacked entry is not a regular file: ${entry.path}`);
            handle = await (this.options.openUnpackedFile ?? open)(canonical, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
            const openedHandle = handle;
            this.#adoptHandle(openedHandle, canonical);
            const openedMetadata = await openedHandle.stat();
            if (!openedMetadata.isFile() ||
                openedMetadata.dev !== pathMetadata.dev ||
                openedMetadata.ino !== pathMetadata.ino) {
                throw new ArtifactReaderFailure("integrity", `ASAR unpacked entry changed before read: ${entry.path}`, { integrityCheck: "unpacked-entry-identity" }, artifactIntegrityDetails(entry.path, entry.declaredIntegrity, null, true));
            }
            assertAsarReadActive(signal);
            const source = this.#ownedReadStream(openedHandle, { start: 0, signal });
            handle = undefined;
            const output = readValidatedAsarEntry(source, undefined, entry.path, this.path, signal);
            this.#trackOwnedStream(openedHandle, output);
            return output;
        }
        catch (cause) {
            let failure = asarUnpackedEntryFailure(this.path, entry, cause);
            if (handle !== undefined && this.#ownedHandles.has(handle)) {
                try {
                    await this.#closeOwnedHandle(handle);
                }
                catch (cleanupCause) {
                    failure = ArtifactReaderFailure.withCleanup(failure, ArtifactReaderFailure.cleanupObservation(cleanupCause, this.#ownedHandles.get(handle)?.path ?? entry.path));
                }
            }
            throw failure;
        }
    }
    async #ensureSnapshotHandle(signal) {
        assertAsarReadActive(signal);
        if (this.#snapshotHandle !== undefined &&
            this.#ownedHandles.has(this.#snapshotHandle)) {
            return this.#snapshotHandle;
        }
        // The snapshot operation queue admits one acquisition at a time. Publish
        // the handle only after cancellation is ruled out, and close it first so
        // a cancelled open does not leave the descriptor owned.
        const snapshotPath = this.#snapshotPath();
        const handle = await this.#openOwned(snapshotPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
            assertAsarReadActive(signal);
        }
        catch (cause) {
            try {
                await this.#closeOwnedHandle(handle);
            }
            catch (cleanupCause) {
                throw ArtifactReaderFailure.withCleanup(asarFailure(this.path, "read", cause), ArtifactReaderFailure.cleanupObservation(cleanupCause, snapshotPath));
            }
            throw cause;
        }
        this.#snapshotHandle = handle;
        this.#snapshotStatsChecked = false;
        return handle;
    }
    async #closeOwnedHandle(handle) {
        const owned = this.#ownedHandles.get(handle);
        if (owned === undefined)
            return;
        for (const stream of [...owned.streams]) {
            if (!stream.destroyed)
                stream.destroy();
        }
        try {
            await owned.owner.close();
        }
        catch (cause) {
            throw ArtifactReaderFailure.withCleanup(cause, ArtifactReaderFailure.cleanupObservation(cause, owned.path));
        }
        this.#ownedHandles.delete(handle);
        if (this.#snapshotHandle === handle) {
            this.#snapshotHandle = undefined;
            this.#snapshotStatsChecked = false;
        }
    }
    async #closeOwnedHandles() {
        let failure;
        for (const [handle, owned] of [...this.#ownedHandles]) {
            try {
                await this.#closeOwnedHandle(handle);
            }
            catch (cause) {
                failure = ArtifactReaderFailure.withCleanup(failure ?? cause, ArtifactReaderFailure.cleanupObservation(cause, owned.path));
            }
        }
        if (failure !== undefined)
            throw failure;
    }
    async #openOwned(path, flags) {
        const handle = await (this.options.openFile ?? open)(path, flags);
        this.#adoptHandle(handle, path);
        return handle;
    }
    #adoptHandle(handle, path) {
        this.#ownedHandles.set(handle, {
            path,
            owner: new OwnedFileHandle(handle),
            streams: new Set(),
        });
    }
    #ownedReadStream(handle, options) {
        const { releaseOnClose, ...readOptions } = options;
        const source = readArtifactFileChunks(handle, readOptions);
        this.#trackOwnedStream(handle, source);
        if (releaseOnClose !== false)
            source.once("close", () => {
                void this.#closeOwnedHandle(handle).catch(() => undefined);
            });
        return source;
    }
    #trackOwnedStream(handle, stream) {
        const owned = this.#ownedHandles.get(handle);
        if (owned === undefined)
            throw new ArtifactReaderFailure("integrity", "ASAR handle has no owner", {
                integrityCheck: "reader-ownership",
            });
        owned.streams.add(stream);
        stream.once("close", () => {
            owned.streams.delete(stream);
        });
    }
    #reusableAdmittedExtents() {
        const admitted = this.options.admittedExtents;
        if (admitted === undefined || this.options.openFile !== undefined)
            return undefined;
        const effective = this.options.headerAdmission ?? DEFAULT_ASAR_HEADER_ADMISSION;
        if (admitted.headerAdmission.maximumBytes !== effective.maximumBytes ||
            this.#snapshot?.bytes !== admitted.extents.archiveBytes)
            return undefined;
        return admitted.extents;
    }
    #resetArchiveState() {
        this.#extents = undefined;
    }
}
const writeHandleAll = async (handle, chunk) => {
    let offset = 0;
    while (offset < chunk.length) {
        const { bytesWritten } = await handle.write(chunk, offset, chunk.length - offset);
        if (bytesWritten <= 0)
            throw new ArtifactReaderFailure("io", "Short write while capturing ASAR snapshot");
        offset += bytesWritten;
    }
};
const defaultRemoveSnapshot = (path) => rm(path, { recursive: true, force: true });
const asarUnpackedEntryFailure = (archivePath, entry, cause) => {
    if (cause instanceof ArtifactReaderFailure)
        return cause;
    if (entry.unpacked && isMissingFile(cause))
        return new ArtifactEntryContentUnavailable(`ASAR unpacked entry bytes are unavailable: ${entry.path}`, "ASAR unpacked companion bytes were unavailable; no content hash or child artifact was produced.", { cause }, artifactIntegrityDetails(entry.path, entry.declaredIntegrity, null, true));
    return asarFailure(archivePath, `read ${entry.path}`, cause);
};
const waitForOperation = async (operation, signal) => {
    if (signal === undefined)
        return operation;
    assertAsarReadActive(signal);
    await new Promise((resolve, reject) => {
        const removeAbortListener = () => signal.removeEventListener("abort", onAbort);
        const onAbort = () => {
            removeAbortListener();
            reject(asarCancellationFailure(signal.reason));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        operation.then(() => {
            removeAbortListener();
            resolve();
        }, (cause) => {
            removeAbortListener();
            reject(cause);
        });
    });
};
const isMissingFile = (cause) => typeof cause === "object" &&
    cause !== null &&
    "code" in cause &&
    cause.code === "ENOENT";
