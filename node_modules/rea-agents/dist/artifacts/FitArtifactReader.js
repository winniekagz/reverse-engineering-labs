import { setImmediate } from "node:timers/promises";
import { BinaryFormatFailure } from "../domain/binaryContainer.js";
import { FDT_MAX_HEADER_BYTES, readDevicetreeHeader, } from "../domain/firmware/devicetreeHeader.js";
import { MAX_DEVICETREE_FILE_BYTES } from "../domain/firmware/devicetree.js";
import { ArtifactReaderFailure, malformedArtifact, truncatedArtifact, } from "../resources/index.js";
import { PositionalArtifactReader, } from "./PositionalArtifactReader.js";
import { createFitDigest, readFitStructure, } from "./fit/FitStructure.js";
import { readFileHandleChunks } from "../filesystem/readFileHandleChunks.js";
import { readFileHandleRange } from "../filesystem/readFileHandleRange.js";
/** Inventory U-Boot FIT /images nodes as stored byte ranges without loading them. */
export class FitArtifactReader extends PositionalArtifactReader {
    format = "fit";
    #path;
    #integrity;
    constructor(path, admitted, integrity = "fail") {
        super(path, "FIT", admitted);
        this.#path = path;
        this.#integrity = integrity;
    }
    formatMetadata() {
        const metadata = this.preparedFormatMetadata;
        return metadata === undefined ? undefined : structuredClone(metadata);
    }
    entryEndedEarly(entry) {
        return malformedArtifact("fit", `FIT image ended early: ${entry.path}`);
    }
    async prepareEntries(signal) {
        const { handle, initial } = await this.verifyCarrier(signal);
        const assertActive = () => this.assertOpen(signal);
        const prefix = await readFileHandleRange(handle, 0, FDT_MAX_HEADER_BYTES, assertActive);
        let totalsize;
        try {
            ({ totalsize } = readDevicetreeHeader(prefix).header);
        }
        catch (cause) {
            if (cause instanceof BinaryFormatFailure)
                throw malformedArtifact("fit", `FIT devicetree header: ${cause.message}`, {
                    cause,
                    offset: 0,
                    field: "devicetree-header",
                });
            throw cause;
        }
        if (totalsize > initial.size)
            throw truncatedArtifact("fit", `FIT devicetree is truncated: totalsize ${String(totalsize)} exceeds the ${String(initial.size)}-byte file`, {
                offset: 0,
                field: "totalsize",
                availableBytes: initial.size,
                requiredBytes: totalsize,
            });
        if (totalsize > MAX_DEVICETREE_FILE_BYTES)
            throw new ArtifactReaderFailure("limit", `FIT devicetree is ${String(totalsize)} bytes, above the fixed 16 MiB devicetree allowance; embedded image data this large is not supported (mkimage -E stores data externally). No runtime override.`, { boundary: "memory" });
        // Only the devicetree is read; external image data stays on disk.
        const structure = readFitStructure(await readFileHandleRange(handle, 0, totalsize, assertActive), this.#path, initial.size);
        const entries = [];
        const limitations = [...structure.limitations];
        let index = 0;
        for (const image of structure.images) {
            if (index % 256 === 0)
                await setImmediate();
            index += 1;
            this.assertOpen(signal);
            const hashResult = await this.#verifyHashes(image, signal);
            limitations.push(...hashResult.limitations);
            entries.push({
                path: `images/${image.name}.bin`,
                sourcePath: `/images/${image.name}`,
                kind: "file",
                declaredSize: image.size,
                compressedSize: null,
                executable: false,
                encrypted: false,
                byteOffset: image.start,
                declaredIntegrity: hashResult.declaredIntegrity,
                unpacked: false,
                limitations: [...image.limitations, ...hashResult.limitations],
                adapterKey: `fit:${String(image.index)}`,
                formatMetadata: hashResult.mismatches === 0
                    ? image.metadata
                    : {
                        ...image.metadata,
                        hashes_verified: Math.max(0, image.metadata.hashes_verified - hashResult.mismatches),
                    },
            });
        }
        // A field the structure reader could not decode leaves the image description
        // incomplete, and the reason travels with the status so a coverage consumer
        // can name the field instead of only reporting that something is missing.
        const undecodable = structure.images.filter((image) => image.metadata.unreadable_fields.length > 0);
        for (const image of undecodable)
            for (const limitation of image.limitations)
                if (!limitations.includes(limitation))
                    limitations.push(limitation);
        return {
            entries,
            coverage: {
                status: undecodable.length === 0 ? "complete" : "unknown",
                limitations,
            },
            formatMetadata: structure.metadata,
        };
    }
    /** One streamed pass per image feeds every supported digest. */
    async #verifyHashes(image, signal) {
        const digests = image.hashes.flatMap((hash) => {
            const digest = createFitDigest(hash.algo);
            return digest === undefined ? [] : [{ hash, digest }];
        });
        if (digests.length === 0)
            return { mismatches: 0, limitations: [], declaredIntegrity: null };
        const { handle } = await this.verifyCarrier(signal);
        if (image.size > 0)
            for await (const chunk of readFileHandleChunks(handle, {
                start: image.start,
                end: image.start + image.size - 1,
                signal,
                cancellationFailure: hashReadCancelled,
            })) {
                this.assertOpen(signal);
                for (const { digest } of digests)
                    digest.update(chunk);
            }
        const limitations = [];
        let mismatches = 0;
        let declaredIntegrity = null;
        for (const { hash, digest } of digests) {
            const computed = digest.digest();
            if (!computed.equals(hash.value)) {
                const message = `FIT image ${image.name} ${hash.node} ${hash.algo} does not match: declared ${hash.value.toString("hex")}, computed ${computed.toString("hex")}`;
                if (this.#integrity === "fail")
                    throw new ArtifactReaderFailure("integrity", message, {
                        integrityCheck: "declared-digest",
                    });
                mismatches += 1;
                limitations.push(message);
                if (declaredIntegrity === null &&
                    (hash.algo === "sha256" || hash.algo === "md5")) {
                    declaredIntegrity = {
                        algorithm: hash.algo,
                        digest: hash.value.toString("hex"),
                    };
                }
            }
        }
        return { mismatches, limitations, declaredIntegrity };
    }
}
const hashReadCancelled = (reason) => new ArtifactReaderFailure("cancelled", "FIT read cancelled", {
    cause: reason,
});
