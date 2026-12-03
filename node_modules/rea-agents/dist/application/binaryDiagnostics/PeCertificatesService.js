import { insideArtifact } from "./artifactRange.js";
import { inspectPeCertificatesInputSchema, peCertificatesSchema, } from "../../domain/native/peCertificates.js";
import { observedPeEvidence } from "./observedPeEvidence.js";
import { executeArtifactInspection } from "../ArtifactInspectionExecution.js";
const OPERATION = "inspect_pe_certificates";
/** Shared caller validation, output parsing and Evidence provenance for CLI/MCP. */
export class PeCertificatesService {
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
            inputSchema: inspectPeCertificatesInputSchema,
            outputSchema: peCertificatesSchema,
            provider: this.provider,
            invalidOutputMessage: "PE certificate provider returned malformed output or changed artifact identity.",
            toParameters: (input) => input,
            validateReport: (report, parameters) => report.artifact.path === parameters.path &&
                validReport(report, parameters.max_entries),
            buildEvidence: (value, identity, parameters) => observedPeEvidence(value, identity, OPERATION, parameters, value.table === null
                ? []
                : [
                    {
                        kind: "file-offset-range",
                        start: value.table.location.offset,
                        end: value.table.location.offset + value.table.location.bytes,
                    },
                ]),
        }, rawInput, options);
    }
}
const validReport = (report, maxEntries) => {
    const inside = insideArtifact(report.artifact.bytes);
    if (report.coverage.examined_entries > maxEntries ||
        report.coverage.examined_entries !== report.entries.length ||
        report.coverage.certificates !==
            report.entries.reduce((count, entry) => count + (entry.pkcs7?.certificates.length ?? 0), 0))
        return false;
    if (report.coverage.status === "complete" &&
        report.entries.some((entry) => entry.pkcs7?.signers.some((signer) => Array.isArray(signer.unsigned_attribute_oids))))
        return false;
    if (report.table === null)
        return report.entries.length === 0;
    if (!inside(report.table.location) ||
        !inside(report.table.data_directory_location))
        return false;
    const table = report.table;
    const contains = (outer, inner) => inner.offset >= outer.offset &&
        inner.offset - outer.offset <= outer.bytes - inner.bytes;
    return report.entries.every((entry) => contains(table.location, entry.location) &&
        contains(entry.location, entry.payload.location) &&
        (entry.pkcs7?.certificates.every((certificate) => contains(entry.payload.location, certificate.location)) ??
            true));
};
