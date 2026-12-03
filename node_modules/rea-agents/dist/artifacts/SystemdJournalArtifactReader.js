import { systemdJournalMetadataSchema } from "../domain/formatMetadata/androidAndSystemMetadata.js";
import { createJournalDecoder, hasSystemdJournalHeader, } from "../domain/linux/systemdJournal.js";
import { ArtifactReaderFailure, ArtifactResourceScope, assertArtifactReadActive, ArtifactFileSource, artifactParseFailure, } from "../resources/index.js";
import { malformedInput, truncatedInput, unsupportedInput, } from "../domain/parseFailure.js";
import { ArtifactPreparation } from "./ArtifactPreparation.js";
import { readFileHandleChunks } from "../filesystem/readFileHandleChunks.js";
import { readFileHandleRange } from "../filesystem/readFileHandleRange.js";
/**
 * A journal file is its own content: entries and fields describe the source
 * system, not members inside the file, so header facts are attached to the
 * root occurrence.
 */
export class SystemdJournalArtifactReader {
    format = "systemd-journal";
    #scope = new ArtifactResourceScope();
    #source;
    #preparation = new ArtifactPreparation();
    /** True when the file starts with the journal signature, even if it is short. */
    #signatureSeen = false;
    #metadata;
    #limitations = [];
    #closing = false;
    /** First object header the inventory window retains. */
    #objectHeaderStart;
    /**
     * `objectHeaderStart` selects the object-header window; a page of the
     * `format_record_headers` view reads from the page's offset.
     */
    constructor(path, admitted, options = {}) {
        this.#source = new ArtifactFileSource(path, "systemd journal file", admitted);
        this.#objectHeaderStart = options.objectHeaderStart ?? 0;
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
        // A journal declares no members, so the root occurrence is the whole
        // inventory; the coverage callback reports what its parse did not establish.
        options?.onCoverage?.(coverageOf(this.#limitations));
    }
    async open(entry, _signal) {
        return this.#scope.run(async () => {
            throw new ArtifactReaderFailure("unavailable", `systemd journal file declares no member to open for ${entry.path}`);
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
            throw new ArtifactReaderFailure("unavailable", "systemd journal reader is closed");
    }
    async #prepare(signal) {
        const image = await this.#decode(signal);
        await this.#source.read(signal);
        this.#metadata = systemdJournalMetadataSchema.parse(image.metadata);
        this.#limitations = image.limitations;
    }
    async #decode(signal) {
        const { handle, initial } = await this.#source.read(signal);
        // The signature is all a truncated file needs to be recognized as a
        // journal, so it is read before the decoder's header requirement applies.
        this.#signatureSeen = hasSystemdJournalHeader(initial.size === 0
            ? new Uint8Array()
            : await readFileHandleRange(handle, 0, 8, () => assertArtifactReadActive(signal)));
        const decoder = createJournalDecoder(initial.size, this.#objectHeaderStart);
        if (!decoder.ok)
            throw this.#failure(decoder.error);
        if (initial.size > 0)
            for await (const chunk of readFileHandleChunks(handle, {
                end: initial.size - 1,
                signal,
                cancellationFailure: (reason) => new ArtifactReaderFailure("cancelled", "systemd journal read cancelled", { cause: reason }),
            })) {
                this.#assertOpen(signal);
                // The decoder discards payload bytes as they stream past, so each
                // chunk's work is bounded and cancellation is never blocked on a
                // whole-file buffer.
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
     * unchanged: a file that shrank or changed mid-read reports that identity
     * failure from the re-read instead of damage to a stable capture.
     */
    async #stableFailure(failure, signal) {
        await this.#source.read(signal);
        return this.#failure(failure);
    }
    #failure(failure) {
        // The signature established the format and the header names a layout this
        // reader does not implement, so the file is complete and a fresh copy
        // cannot help: truncated stays reserved for short structures.
        //
        // Without the signature the bytes are simply not a journal, so malformed
        // covers that and any structural damage in a file that carries it. A file
        // that carries it and stops short is truncated rather than malformed.
        const cause = failure.kind === "unsupported"
            ? unsupportedInput("systemd-journal", failure.message, {
                undecodedContent: true,
            })
            : this.#signatureSeen
                ? truncatedInput("systemd-journal", failure.message)
                : malformedInput("systemd-journal", failure.message);
        const mapped = artifactParseFailure(cause, undefined);
        if (mapped instanceof ArtifactReaderFailure)
            return mapped;
        throw mapped;
    }
}
const coverageOf = (limitations) => limitations.length === 0
    ? { status: "complete", limitations: [] }
    : { status: "unknown", limitations };
