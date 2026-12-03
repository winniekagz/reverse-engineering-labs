import { ntfsMftMetadataSchema } from "../domain/formatMetadata/androidAndSystemMetadata.js";
import { createMftDecoder, } from "../domain/windows/ntfsMft.js";
import { ArtifactReaderFailure, malformedArtifact, } from "../resources/index.js";
import { PositionalArtifactReader, } from "./PositionalArtifactReader.js";
import { readFileHandleChunks } from "../filesystem/readFileHandleChunks.js";
import { readFileHandleRange } from "../filesystem/readFileHandleRange.js";
/**
 * An MFT stream is its own content: the FILE records describe the source
 * volume, not members inside the stream, so header facts are attached to
 * the root occurrence.
 */
export class NtfsMftArtifactReader extends PositionalArtifactReader {
    format = "ntfs-mft";
    constructor(path, admitted) {
        super(path, "$MFT stream", admitted);
    }
    formatMetadata() {
        const metadata = this.preparedFormatMetadata;
        return metadata === undefined ? undefined : structuredClone(metadata);
    }
    async open(entry, _signal) {
        throw new ArtifactReaderFailure("unavailable", `$MFT stream declares no member to open for ${entry.path}`);
    }
    async prepareEntries(signal) {
        const image = await this.#decode(signal);
        return {
            entries: [],
            coverage: coverageOf(image.limitations),
            formatMetadata: ntfsMftMetadataSchema.parse(image.metadata),
        };
    }
    async #decode(signal) {
        const { handle, initial } = await this.verifyCarrier(signal);
        const decoder = createMftDecoder(initial.size);
        if (!decoder.ok)
            throw this.#failure(decoder.error);
        if (initial.size > 0)
            for await (const chunk of readFileHandleChunks(handle, {
                end: initial.size - 1,
                signal,
                cancellationFailure: (reason) => new ArtifactReaderFailure("cancelled", "$MFT stream read cancelled", {
                    cause: reason,
                }),
            })) {
                this.assertOpen(signal);
                const written = decoder.value.write(chunk);
                if (!written.ok)
                    throw await this.#stableFailure(written.error, signal);
            }
        const image = await decoder.value.finish((offset, length) => readFileHandleRange(handle, offset, length, () => this.assertOpen(signal)));
        if (!image.ok)
            throw await this.#stableFailure(image.error, signal);
        return image.value;
    }
    /**
     * A decoder failure blames the bytes only once the carrier is shown to be
     * unchanged; a carrier that shrank or changed reports that instead.
     */
    async #stableFailure(failure, signal) {
        await this.verifyCarrier(signal);
        return this.#failure(failure);
    }
    #failure(failure) {
        return failure.kind === "malformed"
            ? malformedArtifact("ntfs-mft", `$MFT stream is malformed: ${failure.message}`)
            : new ArtifactReaderFailure("limit", `$MFT stream exceeds a fixed limit: ${failure.message}`, failure.boundary === undefined ? {} : { boundary: failure.boundary });
    }
}
const coverageOf = (limitations) => limitations.length === 0
    ? { status: "complete", limitations: [] }
    : { status: "unknown", limitations };
