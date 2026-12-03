import { artifactParseFailure } from "../../resources/index.js";
import { ParseFailureError } from "../../domain/parseFailure.js";
import { readArtifactFileBytes } from "../ArtifactFileRange.js";
import { PositionalArtifactReader, positionalRegionEntry, } from "../PositionalArtifactReader.js";
import { ddsLayout, glbLayout, ktx2Layout, ktxLayout, } from "./GpuAssetLayouts.js";
/** Header bytes read before a layout asks for more. */
const HEADER_BYTES = 4096;
const LAYOUTS = {
    dds: (header, fileSize) => ddsLayout(header, fileSize),
    glb: glbLayout,
    ktx: ktxLayout,
    ktx2: ktx2Layout,
};
const LABELS = {
    dds: "DDS texture",
    glb: "GLB model",
    ktx: "KTX texture",
    ktx2: "KTX2 texture",
};
/**
 * Declared header facts and regions of a GPU asset container. Payloads are
 * listed as stored byte ranges and never decoded or decompressed.
 */
export class GpuAssetArtifactReader extends PositionalArtifactReader {
    format;
    constructor(path, format, admitted) {
        super(path, LABELS[format], admitted);
        this.format = format;
    }
    formatMetadata() {
        const metadata = this.preparedFormatMetadata;
        return metadata === undefined ? undefined : structuredClone(metadata);
    }
    async prepareEntries(signal) {
        const { handle, initial } = await this.verifyCarrier(signal);
        const read = (offset, length) => offset >= initial.size
            ? Promise.resolve(Buffer.alloc(0))
            : readArtifactFileBytes(this.format, handle, offset, Math.min(length, initial.size - offset), initial.size, signal);
        const header = await read(0, HEADER_BYTES);
        let layout;
        try {
            layout = await LAYOUTS[this.format](header, initial.size, read);
        }
        catch (cause) {
            if (cause instanceof ParseFailureError)
                throw artifactParseFailure(cause, signal);
            throw cause;
        }
        const entries = layout.regions.map((region) => positionalRegionEntry(region, this.format, {
            kind: "gpu-asset-region",
            role: region.role,
            index: region.index,
        }));
        return {
            entries,
            coverage: {
                status: layout.metadata.extent_check === "consistent" &&
                    layout.regionsExamined === "complete"
                    ? "complete"
                    : "unknown",
                limitations: [...layout.limitations],
            },
            formatMetadata: layout.metadata,
        };
    }
}
