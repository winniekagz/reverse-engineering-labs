import { MACHO_FUNCTION_STARTS_LIMITATIONS, inspectMachoFunctionStartsInputSchema, machoDataInCodeKind, machoFunctionStartsHasIssues, machoFunctionStartsSchema, } from "../../domain/native/machoFunctionStarts.js";
import { metadataReportSubjectFormat } from "../../domain/apple/machoTargetSelection.js";
import { observedFileEvidence } from "../observedFileEvidence.js";
import { executeArtifactInspection } from "../ArtifactInspectionExecution.js";
const OPERATION = "inspect_macho_function_starts";
/** Shared caller validation, output parsing and Evidence provenance for CLI/MCP. */
export class MachoFunctionStartsService {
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
            inputSchema: inspectMachoFunctionStartsInputSchema,
            outputSchema: machoFunctionStartsSchema,
            provider: this.provider,
            retainCompletedReport: true,
            invalidOutputMessage: "Mach-O function-start provider returned malformed output or changed artifact identity.",
            toParameters: (input) => input,
            validateReport: (report, parameters) => report.artifact.path === parameters.path &&
                validReport(report, parameters),
            buildEvidence: (value, identity, parameters) => observedFileEvidence(value, identity, OPERATION, parameters, locations(value), {
                format: metadataReportSubjectFormat({
                    format: value.format,
                    ...(value.selected_slice === undefined
                        ? {}
                        : { selected_slice: value.selected_slice }),
                }),
                ...(value.architecture === null
                    ? {}
                    : { architecture: value.architecture }),
            }),
        }, rawInput, options);
    }
}
/**
 * Observed file ranges of the two LINKEDIT tables, intersected with the
 * selected slice. A table that a malformed slice declares past its own end is
 * not evidence in the next slice's bytes; the command fields keep the declared
 * offsets.
 */
const locations = (report) => {
    const sliceStart = report.selected_slice?.offset ?? 0;
    const sliceEnd = Math.min(report.artifact.bytes, report.selected_slice === undefined
        ? report.artifact.bytes
        : report.selected_slice.offset + report.selected_slice.byte_length);
    const ranges = [];
    for (const command of [report.function_starts, report.data_in_code]) {
        if (command.file_offset === null || command.datasize === null)
            continue;
        const start = Math.max(command.file_offset, sliceStart);
        const end = Math.min(sliceEnd, command.file_offset + command.datasize);
        if (start >= end)
            continue;
        ranges.push({ kind: "file-offset-range", start, end });
    }
    return ranges;
};
const pageLength = (total, offset, limit) => Math.min(limit, Math.max(0, total - offset));
const commandAgrees = (command, total) => command.status === "absent"
    ? total === 0 &&
        command.dataoff === null &&
        command.datasize === null &&
        command.file_offset === null &&
        command.in_linkedit === null
    : (command.dataoff === null) === (command.datasize === null) &&
        (command.dataoff === null || typeof command.in_linkedit === "boolean");
/** A numeric kind must be one the shared table leaves unnamed. */
const kindAgrees = (kind) => typeof kind === "string" || machoDataInCodeKind(kind) === kind;
/** The counts and page the reader reports must agree with each other. */
const validReport = (report, input) => {
    const { coverage, page, starts, data_in_code_entries: data } = report;
    const startsIncluded = input.kind !== "data";
    const dataIncluded = input.kind !== "starts";
    const startCount = startsIncluded
        ? pageLength(coverage.total_starts, input.offset, input.limit)
        : 0;
    const dataCount = dataIncluded
        ? pageLength(coverage.total_data_in_code, input.offset, input.limit)
        : 0;
    if (machoFunctionStartsHasIssues(coverage) ===
        (coverage.status === "complete") ||
        page.kind !== input.kind ||
        page.offset !== input.offset ||
        page.limit !== input.limit ||
        page.total_starts !== coverage.total_starts ||
        page.total_data !== coverage.total_data_in_code ||
        page.returned_starts !== starts.length ||
        page.returned_data !== data.length ||
        starts.length !== startCount ||
        data.length !== dataCount ||
        page.next_starts_offset !==
            (startsIncluded && input.offset + starts.length < coverage.total_starts
                ? input.offset + starts.length
                : null) ||
        page.next_data_offset !==
            (dataIncluded && input.offset + data.length < coverage.total_data_in_code
                ? input.offset + data.length
                : null) ||
        !commandAgrees(report.function_starts, coverage.total_starts) ||
        !commandAgrees(report.data_in_code, coverage.total_data_in_code) ||
        !report.limitations.includes(MACHO_FUNCTION_STARTS_LIMITATIONS.missingStarts) ||
        !report.limitations.includes(MACHO_FUNCTION_STARTS_LIMITATIONS.missingData) ||
        !report.limitations.includes(MACHO_FUNCTION_STARTS_LIMITATIONS.static))
        return false;
    return (starts.every((entry, index) => entry.index === input.offset + index) &&
        data.every((entry, index) => entry.index === input.offset + index &&
            kindAgrees(entry.kind) &&
            (entry.owner === null || entry.owner.index < coverage.total_starts)));
};
