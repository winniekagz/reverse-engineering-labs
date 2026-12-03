import { ArtifactPreparation } from "./ArtifactPreparation.js";
import { Readable, Transform } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { ArtifactReaderFailure, copyArtifactEntry, assertProducedEntry, ArtifactResourceScope, assertArtifactReadActive, ArtifactFileSource, } from "../resources/index.js";
import { ArtifactStreamLifecycle, ownArtifactStream, } from "./OwnedArtifactStream.js";
import { readFileHandleChunks } from "../filesystem/readFileHandleChunks.js";
import { invariantViolation } from "../domain/internalInvariant.js";
/** Describe a named, uncompressed file region with the adapter's metadata and key prefix. */
export const positionalRegionEntry = (region, keyPrefix, formatMetadata) => ({
    path: region.path,
    kind: "file",
    declaredSize: region.length,
    compressedSize: null,
    executable: false,
    encrypted: false,
    byteOffset: region.offset,
    declaredIntegrity: null,
    unpacked: false,
    limitations: [],
    adapterKey: `${keyPrefix}:${region.path}`,
    formatMetadata,
});
/**
 * Serve entries that are byte ranges of one carrier file. Preparation runs
 * once; every traversal, open and completed entry stream rechecks the
 * carrier's identity, and close retires open streams before the carrier.
 * Encrypted entries, and any a subclass refuses, are listed but never opened.
 */
export class PositionalArtifactReader {
    #scope = new ArtifactResourceScope();
    #lifecycle;
    #label;
    #source;
    #verifySelectedPath;
    #preparation = new ArtifactPreparation();
    #prepared;
    constructor(path, label, admitted, sourceOptions = label) {
        this.#label = label;
        this.#lifecycle = new ArtifactStreamLifecycle(label);
        const sourceLabel = typeof sourceOptions === "string"
            ? sourceOptions
            : (sourceOptions.sourceLabel ?? label);
        this.#verifySelectedPath =
            typeof sourceOptions === "string"
                ? false
                : (sourceOptions.verifySelectedPath ?? false);
        this.#source = new ArtifactFileSource(path, sourceLabel, admitted);
    }
    /** Metadata from the same validated preparation that established entries and coverage. */
    get preparedFormatMetadata() {
        return this.#prepared?.formatMetadata;
    }
    containerIntegrity() {
        const integrity = this.#prepared?.containerIntegrity;
        return integrity === undefined ? undefined : { ...integrity };
    }
    async prepareContainer(expectedSha256, signal) {
        await this.#scope.run(async () => {
            this.assertOpen(signal);
            if (this.#verifySelectedPath)
                await this.#source.bindSelectedPathSha256(expectedSha256, signal);
            else
                await this.#source.bindSha256(expectedSha256, signal);
        });
    }
    async *entries(signal, options) {
        await this.#scope.run(async () => {
            this.assertOpen(signal);
            // The first preparation validates before publishing; cached traversals
            // still need their own freshness admission.
            if (this.#prepared !== undefined)
                await this.verifyCarrier(signal);
            await this.#preparation.run(signal, () => this.#prepare(signal), () => this.assertOpen(signal));
        });
        this.assertOpen(signal);
        const prepared = this.#prepared;
        if (prepared === undefined)
            throw invariantViolation("Positional artifact preparation did not complete");
        options?.onCoverage?.({
            ...prepared.coverage,
            limitations: [...prepared.coverage.limitations],
        });
        let index = 0;
        for (const entry of prepared.entries.values()) {
            // Yield between batches so a large inventory does not hold the loop.
            if (index++ % 256 === 0)
                await setImmediate();
            this.assertOpen(signal);
            yield copyArtifactEntry(entry);
        }
        this.assertOpen(signal);
    }
    async open(entry, signal) {
        return this.#scope.run(async () => {
            this.assertOpen(signal);
            const stored = this.#prepared?.entries.get(entry.adapterKey);
            assertProducedEntry(entry, stored, `${this.#label} entry does not match its owning inventory`);
            // A changed carrier is reported as changed before cached facts refuse
            // the entry's content.
            const carrier = await this.verifyCarrier(signal);
            this.assertOpen(signal);
            const refusal = this.contentRefusal(stored);
            if (refusal !== undefined)
                throw refusal;
            if (stored.byteOffset === null || stored.declaredSize === null)
                throw this.noPhysicalRange(stored);
            const lifecycle = this.#lifecycle.member(signal);
            const { signal: streamSignal, cancellationFailure } = lifecycle;
            const source = this.entrySource(stored, carrier, lifecycle) ??
                (stored.declaredSize === 0
                    ? Readable.from([])
                    : readFileHandleChunks(carrier.handle, {
                        start: stored.byteOffset,
                        end: stored.byteOffset + stored.declaredSize - 1,
                        signal: streamSignal,
                        cancellationFailure,
                    }));
            const output = this.#entryStream(stored, lifecycle);
            ownArtifactStream(source, output, {
                scope: this.#scope,
                signal: streamSignal,
                cancellationFailure,
                label: this.#label,
            });
            return output;
        });
    }
    async close() {
        this.#lifecycle.close();
        await this.#scope.close();
        await this.#source.close();
        this.#prepared = undefined;
        this.#preparation.clear();
    }
    provenance() {
        return [];
    }
    /**
     * Why a listed entry's bytes cannot be served as one carrier range, decided
     * from its prepared facts after the carrier's identity is rechecked.
     */
    contentRefusal(entry) {
        return entry.encrypted
            ? new ArtifactReaderFailure("unavailable", `Encrypted ${this.#label} member is unsupported: ${entry.path}`)
            : undefined;
    }
    /**
     * The bytes to serve for an entry that is not one stored carrier range,
     * such as a decoded segment; undefined serves the stored range. The source
     * must honor the member's signal and report cancellation through its
     * `cancellationFailure`. The base reader owns the returned stream like any
     * other member: close waits for it, and its length is checked against the
     * entry's `declaredSize` after the carrier is rechecked.
     */
    entrySource(_entry, _carrier, _member) {
        return undefined;
    }
    /** Recheck the carrier's identity and borrow its descriptor. */
    verifyCarrier(signal) {
        return this.#verifySelectedPath
            ? this.#source.readSelectedPath(signal)
            : this.#source.read(signal);
    }
    /** Refuse work once the caller cancels or close begins. */
    assertOpen(signal) {
        assertArtifactReadActive(signal);
        if (this.#lifecycle.closed)
            throw new ArtifactReaderFailure("unavailable", `${this.#label} reader is closed`);
    }
    async #prepare(signal) {
        const prepared = await this.prepareEntries(signal);
        const entries = new Map(prepared.entries.map((entry) => [entry.adapterKey, entry]));
        await this.verifyCarrier(signal);
        this.assertOpen(signal);
        this.#prepared = {
            entries,
            coverage: prepared.coverage,
            formatMetadata: prepared.formatMetadata,
            containerIntegrity: prepared.containerIntegrity,
        };
    }
    /** Format-specific failure when an entry without a physical byte range is opened. */
    noPhysicalRange(entry) {
        return new ArtifactReaderFailure("path", `${this.#label} member has no physical byte range: ${entry.path}`);
    }
    /** Format-specific failure when a member stream ends before its declared byte count. */
    entryEndedEarly(entry) {
        return new ArtifactReaderFailure("integrity", `${this.#label} entry ended early: ${entry.path}`, { integrityCheck: "declared-size" });
    }
    #entryStream(entry, lifecycle) {
        const label = this.#label;
        let bytes = 0;
        const check = async () => {
            // A carrier that changed during the read reports that change; only a
            // stable carrier's short member is the format's fault.
            await lifecycle.verify((signal) => this.verifyCarrier(signal));
            if (bytes !== entry.declaredSize)
                throw this.entryEndedEarly(entry);
        };
        return new Transform({
            transform(chunk, _encoding, callback) {
                bytes += chunk.length;
                callback(null, chunk);
            },
            flush(callback) {
                void check().then(() => callback(), (cause) => callback(cause instanceof Error
                    ? cause
                    : new Error(`${label} read failed`, { cause })));
            },
        });
    }
}
