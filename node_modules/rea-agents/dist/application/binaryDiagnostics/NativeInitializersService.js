import { insideArtifact } from "./artifactRange.js";
import { createEvidence } from "../../domain/evidence.js";
import { inspectNativeInitializersInputSchema, nativeInitializersSchema, } from "../../domain/native/nativeInitializers.js";
import { executeArtifactInspection } from "../ArtifactInspectionExecution.js";
import { machoSelectionAnswersArchitecture, machoSliceFamily, } from "../../domain/apple/machoTargetSelection.js";
const OPERATION = "inspect_native_initializers";
/** Shared caller validation, output parsing and Evidence provenance for CLI/MCP. */
export class NativeInitializersService {
    provider;
    constructor(provider) {
        this.provider = provider;
    }
    close() {
        return this.provider.close?.() ?? Promise.resolve();
    }
    inspect(rawInput, options) {
        return executeArtifactInspection({
            operation: OPERATION,
            inputSchema: inspectNativeInitializersInputSchema,
            outputSchema: nativeInitializersSchema,
            provider: this.provider,
            invalidOutputMessage: "Native initializer provider returned malformed output or changed artifact identity.",
            toParameters: (input) => input,
            validateReport: (report, input) => report.artifact.path === input.path && validReport(report, input),
            buildEvidence: (value, identity, parameters) => createEvidence({
                path: value.artifact.path,
                format: value.slice === null ? value.format : "mach-o-universal",
                sha256: value.artifact.sha256,
                ...(value.architecture === null
                    ? {}
                    : { architecture: value.architecture }),
            }, identity, {
                operation: OPERATION,
                parameters,
                result: value,
                confidence: "observed",
                limitations: value.limitations,
                locations: [
                    { kind: "artifact-path", path: value.artifact.path },
                    ...value.entries.flatMap((entry) => entry.slot_file_offset === null
                        ? []
                        : [
                            {
                                kind: "file-offset-range",
                                start: entry.slot_file_offset,
                                end: entry.slot_file_offset + entry.slot_bytes,
                            },
                        ]),
                ],
            }),
        }, rawInput, options);
    }
}
const validReport = (report, input) => {
    const { coverage } = report;
    const slice = report.slice;
    if (!machoSelectionAnswersArchitecture(slice, input.architecture))
        return false;
    // Slice and report labels name the CPU family; arm64e and arm64e.x1 select arm64 slices.
    if (slice !== null &&
        input.architecture !== undefined &&
        (report.format !== "mach-o" ||
            slice.architecture !== machoSliceFamily(input.architecture) ||
            report.machine !== slice.cpu_type ||
            report.architecture !== machoSliceFamily(input.architecture)))
        return false;
    const inside = insideArtifact(report.artifact.bytes);
    // Entry file offsets name the selected image, not another slice in the container.
    const imageStart = slice?.file_offset ?? 0;
    const imageEnd = slice === null ? report.artifact.bytes : slice.file_offset + slice.size;
    const insideImage = (offset, bytes) => offset === null || (offset >= imageStart && bytes <= imageEnd - offset);
    if ((slice !== null &&
        !inside({ offset: slice.file_offset, bytes: slice.size })) ||
        report.artifact.bytes > input.max_file_bytes ||
        coverage.offset !== input.offset ||
        coverage.limit !== input.limit ||
        report.entries.length !== coverage.returned_entries ||
        report.entries.length > input.limit ||
        coverage.returned_entries + coverage.offset >
            Math.max(coverage.examined_entries, coverage.offset) ||
        (coverage.status === "complete") !== (report.status === "parsed"))
        return false;
    return report.entries.every((entry, position) => entry.index === coverage.offset + position &&
        insideImage(entry.slot_file_offset, entry.slot_bytes) &&
        insideImage(entry.value_file_offset, 1));
};
