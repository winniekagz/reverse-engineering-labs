import { createBfltDecoder, } from "../domain/bfltExecutable.js";
import { DecodedRegionArtifactReader, } from "./DecodedRegionArtifactReader.js";
const bfltRegions = (expandedBytes) => ({
    label: "bFLT",
    keyPrefix: "bflt",
    createDecoder: (fileBytes) => createBfltDecoder(fileBytes, expandedBytes),
    describe: (executable) => ({
        metadata: executable.metadata,
        regions: executable.segments.map((segment) => ({
            path: segment.path,
            byteOffset: segment.fileOffset,
            formatMetadata: segment.metadata,
            bytes: segment.bytes,
        })),
        coverage: {
            status: executable.complete ? "complete" : "unknown",
            limitations: executable.limitations,
        },
    }),
});
/** Inventory a uClinux flat executable's segments without running it. */
export class BfltArtifactReader extends DecodedRegionArtifactReader {
    /** `expandedBytes` is `artifact_limits.expanded_bytes` for gzip bodies. */
    constructor(path, admitted, expandedBytes) {
        super(path, "bflt", bfltRegions(expandedBytes), admitted);
    }
}
