import { auditdLogMetadataSchema } from "../domain/formatMetadata/androidAndSystemMetadata.js";
import { AUDITD_LOG_MAX_FILE_BYTES, createAuditdLogDecoder, } from "../domain/linux/auditdLog.js";
import { artifactFixedLimitFailure, ArtifactReaderFailure, malformedArtifact, ArtifactResourceScope, assertArtifactReadActive, ArtifactFileSource, yieldArtifactRead, } from "../resources/index.js";
import { ArtifactPreparation } from "./ArtifactPreparation.js";
import { readFileHandleChunks } from "../filesystem/readFileHandleChunks.js";
/**
 * An auditd log is its own content: records describe events on the source
 * host, not members inside the file, so the inventory is attached to the root
 * occurrence and there is nothing to open.
 */
export class AuditdLogArtifactReader {
    format = "auditd-log";
    #scope = new ArtifactResourceScope();
    #source;
    #preparation = new ArtifactPreparation();
    #metadata;
    #limitations = [];
    #closing = false;
    constructor(path, admitted) {
        this.#source = new ArtifactFileSource(path, "auditd log", admitted);
    }
    formatMetadata() {
        return this.#metadata === undefined
            ? undefined
            : structuredClone(this.#metadata);
    }
    async prepareContainer(expectedSha256, signal) {
        await this.#scope.run(async () => {
            this.#assertOpen(signal);
            await this.#source.bindSha256(expectedSha256, signal);
        });
    }
    async *entries(signal, options) {
        await this.#scope.run(async () => {
            this.#assertOpen(signal);
            await this.#preparation.run(signal, () => this.#prepare(signal), () => this.#assertOpen(signal));
            this.#assertOpen(signal);
            await this.#source.read(signal);
        });
        // The log declares no members, so the root occurrence is the whole
        // inventory; the coverage callback reports what the parse did not establish.
        const coverage = this.#limitations.length === 0
            ? { status: "complete", limitations: [] }
            : { status: "unknown", limitations: [...this.#limitations] };
        options?.onCoverage?.(coverage);
        // onCoverage may abort the supplied signal; cancellation queued during the
        // await must resolve as cancelled rather than as a completed traversal.
        await yieldArtifactRead(signal);
    }
    async open(entry, _signal) {
        return this.#scope.run(async () => {
            throw new ArtifactReaderFailure("unavailable", `auditd log declares no member to open for ${entry.path}`);
        });
    }
    async close() {
        this.#closing = true;
        await this.#scope.close();
        await this.#source.close();
        this.#metadata = undefined;
    }
    provenance() {
        return [];
    }
    #assertOpen(signal) {
        assertArtifactReadActive(signal);
        if (this.#closing)
            throw new ArtifactReaderFailure("unavailable", "auditd log reader is closed");
    }
    async #prepare(signal) {
        const image = await this.#decode(signal);
        const metadata = auditdLogMetadataSchema.parse(image.metadata);
        // The final read re-verifies the source; publishing the inventory before it
        // succeeds would leave `formatMetadata()` returning facts whose source
        // identity was never confirmed.
        await this.#source.read(signal);
        this.#metadata = metadata;
        this.#limitations = image.limitations;
    }
    async #decode(signal) {
        const { handle, initial } = await this.#source.read(signal);
        const decoder = createAuditdLogDecoder(initial.size);
        if (!decoder.ok)
            throw this.#failure(decoder.error);
        if (initial.size > 0)
            for await (const chunk of readFileHandleChunks(handle, {
                end: initial.size - 1,
                signal,
                cancellationFailure: (reason) => new ArtifactReaderFailure("cancelled", "auditd log read cancelled", {
                    cause: reason,
                }),
            })) {
                this.#assertOpen(signal);
                // The scanner joins records line by line and keeps only aggregate
                // facts, so each chunk's work is bounded and cancellation is never
                // blocked on a whole-file buffer.
                const written = decoder.value.write(chunk);
                if (!written.ok)
                    throw await this.#stableFailure(written.error, signal);
            }
        const image = decoder.value.finish();
        if (!image.ok)
            throw await this.#stableFailure(image.error, signal);
        return image.value;
    }
    /**
     * A decoder failure blames the bytes only once the source is shown to be
     * unchanged; a source that shrank or was replaced reports that instead, so an
     * analyst does not read "malformed" for a file that changed mid-read.
     */
    async #stableFailure(failure, signal) {
        await this.#source.read(signal);
        return this.#failure(failure);
    }
    #failure(failure) {
        if (failure.kind === "limit")
            return artifactFixedLimitFailure({
                name: "The auditd log file-size ceiling",
                kind: "input",
                limit: AUDITD_LOG_MAX_FILE_BYTES,
                unit: "bytes",
            }, `auditd log exceeds a fixed limit: ${failure.message}`, failure.boundary ?? "capacity");
        return failure.kind === "malformed"
            ? malformedArtifact(this.format, `auditd log is malformed: ${failure.message}`)
            : new ArtifactReaderFailure("limit", `auditd log exceeds a fixed limit: ${failure.message}`, failure.boundary === undefined ? {} : { boundary: failure.boundary });
    }
}
