import { DEFAULT_ANDROID_VBMETA_READER_LIMITS, } from "../domain/artifactReaderLimits.js";
import { ANDROID_VBMETA_LIMIT_SETTINGS, AVB_HEADER_SIZE, androidVbmetaImageExtent, parseAndroidVbmeta, } from "../domain/firmware/androidVbmeta.js";
import { artifactParseFailure, artifactReaderLimitFailure, } from "../resources/index.js";
import { readArtifactFileBytes } from "./ArtifactFileRange.js";
import { PositionalArtifactReader, } from "./PositionalArtifactReader.js";
/** Read a standalone vbmeta image without verifying or modifying it. */
export class AndroidVbmetaArtifactReader extends PositionalArtifactReader {
    format = "android-vbmeta";
    #limits;
    constructor(path, admitted, limits = DEFAULT_ANDROID_VBMETA_READER_LIMITS) {
        super(path, "Android vbmeta", admitted);
        this.#limits = limits;
    }
    formatMetadata() {
        const metadata = this.preparedFormatMetadata;
        return metadata === undefined ? undefined : structuredClone(metadata);
    }
    async prepareEntries(signal) {
        const { handle, initial } = await this.verifyCarrier(signal);
        const headerBytes = await readArtifactFileBytes(this.format, handle, 0, Math.min(initial.size, AVB_HEADER_SIZE), initial.size, signal);
        this.assertOpen(signal);
        const extent = androidVbmetaImageExtent(headerBytes, initial.size, this.#limits);
        if (!extent.ok)
            throw parseFailure(extent.error);
        const imageBytes = await readArtifactFileBytes(this.format, handle, 0, extent.value.imageSize, initial.size, signal);
        this.assertOpen(signal);
        const parsed = parseAndroidVbmeta(imageBytes, initial.size, this.#limits);
        if (!parsed.ok)
            throw parseFailure(parsed.error);
        return {
            entries: parsed.value.children.map(entryFor),
            formatMetadata: {
                kind: "android-vbmeta",
                ...parsed.value.metadata,
            },
            coverage: {
                status: parsed.value.layoutSupported &&
                    parsed.value.metadata.descriptor_failure === null
                    ? "complete"
                    : "unknown",
                limitations: [...parsed.value.limitations],
            },
        };
    }
}
const parseFailure = (failure) => {
    const facts = failure.failure;
    if (facts.kind === "limit") {
        const selected = ANDROID_VBMETA_LIMIT_SETTINGS.get(facts.limit.name);
        if (selected !== undefined)
            return artifactReaderLimitFailure(`artifact_limits.android_vbmeta.${selected.setting}`, facts.limit.maximum, selected.unit, facts.limit.required, "capacity");
    }
    return artifactParseFailure(failure, undefined, () => "capacity");
};
const entryFor = (child) => ({
    path: child.path,
    kind: "file",
    declaredSize: child.size,
    compressedSize: null,
    executable: false,
    encrypted: false,
    byteOffset: child.offset,
    declaredIntegrity: null,
    unpacked: false,
    limitations: [],
    adapterKey: `android-vbmeta:${child.path}`,
    formatMetadata: child.role === "descriptor"
        ? {
            kind: "android-vbmeta-descriptor",
            index: child.index,
            tag: String(child.descriptor.tag),
            tag_name: child.descriptor.tag_name,
            descriptor_size: child.size,
        }
        : { kind: "android-vbmeta-entry", role: child.role },
    sourcePath: child.path,
});
