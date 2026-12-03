import { insideArtifact } from "./artifactRange.js";
import { createEvidence } from "../../domain/evidence.js";
import { inspectElfNotesInputSchema, elfNotesSchema, } from "../../domain/native/elfNotes.js";
import { elfArchitecture } from "../../domain/elfFixedHeader.js";
import { executeArtifactInspection } from "../ArtifactInspectionExecution.js";
const OPERATION = "inspect_elf_notes";
/** Shared caller validation, output parsing and Evidence provenance for CLI/MCP. */
export class ElfNotesService {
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
            inputSchema: inspectElfNotesInputSchema,
            outputSchema: elfNotesSchema,
            provider: this.provider,
            retainCompletedReport: true,
            invalidOutputMessage: "ELF note provider returned malformed output or changed artifact identity.",
            toParameters: (input) => input,
            validateReport: (report, input) => report.artifact.path === input.path &&
                validReport(report, input.max_entries, input.max_file_bytes),
            buildEvidence: (value, identity, parameters) => {
                const architecture = elfArchitecture(value.machine);
                return createEvidence({
                    path: value.artifact.path,
                    format: "elf",
                    sha256: value.artifact.sha256,
                    ...(architecture === undefined ? {} : { architecture }),
                }, identity, {
                    operation: OPERATION,
                    parameters,
                    result: value,
                    confidence: "observed",
                    limitations: value.limitations,
                    locations: [
                        { kind: "artifact-path", path: value.artifact.path },
                        ...value.tables.map((table) => ({
                            kind: "file-offset-range",
                            start: table.location.offset,
                            end: table.location.offset + table.location.bytes,
                        })),
                    ],
                });
            },
        }, rawInput, options);
    }
}
const validReport = (report, maxEntries, maxBytes) => {
    const inside = insideArtifact(report.artifact.bytes);
    if (report.artifact.bytes > maxBytes ||
        report.coverage.examined_entries > maxEntries ||
        report.entries.length !== report.coverage.examined_entries ||
        report.tables.length !== report.coverage.examined_tables)
        return false;
    return (report.tables.every((table) => inside(table.location)) &&
        report.entries.every((entry) => inside(entry.location) && inside(entry.descriptor.location)));
};
