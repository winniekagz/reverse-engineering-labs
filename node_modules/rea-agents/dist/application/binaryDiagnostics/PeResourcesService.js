import { insideArtifact } from "./artifactRange.js";
import { inspectPeResourcesInputSchema, peResourcesSchema, } from "../../domain/native/peResources.js";
import { observedPeEvidence } from "./observedPeEvidence.js";
import { executeArtifactInspection } from "../ArtifactInspectionExecution.js";
const OPERATION = "inspect_pe_resources";
/** Shared caller validation, output parsing and Evidence provenance for CLI/MCP. */
export class PeResourcesService {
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
            inputSchema: inspectPeResourcesInputSchema,
            outputSchema: peResourcesSchema,
            provider: this.provider,
            invalidOutputMessage: "PE resource provider returned malformed output or changed artifact identity.",
            toParameters: (input) => input,
            validateReport: (report, parameters) => report.artifact.path === parameters.path &&
                validReport(report, parameters.max_entries),
            buildEvidence: (value, identity, parameters) => observedPeEvidence(value, identity, OPERATION, parameters),
        }, rawInput, options);
    }
}
/** Check cross-field invariants before provider output becomes public Evidence. */
const validReport = (report, maxEntries) => {
    const inside = insideArtifact(report.artifact.bytes);
    const identityInside = (identity) => identity.kind === "id" || inside(identity.location);
    if (report.coverage.resources !== report.resources.length ||
        report.coverage.examined_entries > maxEntries ||
        report.coverage.examined_entries !==
            report.directories.reduce((sum, item) => sum + item.named_entries + item.id_entries, 0))
        return false;
    if (report.directory === null &&
        (report.directories.length > 0 || report.resources.length > 0))
        return false;
    if (report.directory !== null &&
        (!inside(report.directory.location) ||
            !inside(report.directory.data_directory_location)))
        return false;
    if (!report.directories.every((item) => inside(item.location) &&
        item.path.length === item.entry_locations.length &&
        item.entry_locations.every(inside) &&
        item.path.every(identityInside)))
        return false;
    if (!report.resources.every((item, index) => item.index === index &&
        inside(item.data_entry_location) &&
        inside(item.payload.location) &&
        item.entry_locations.every(inside) &&
        [item.type, item.name, item.language].every(identityInside)))
        return false;
    return report.icon_groups.every((group) => {
        const resource = report.resources[group.resource_index];
        if (resource === undefined ||
            resource.type.kind !== "id" ||
            resource.type.id !== 14)
            return false;
        return group.images.every((image) => inside(image.location) &&
            image.location.offset >= resource.payload.location.offset &&
            image.location.offset + image.location.bytes <=
                resource.payload.location.offset + resource.payload.location.bytes &&
            image.candidate_resource_indices.every((index) => {
                const icon = report.resources[index];
                return (icon !== undefined &&
                    icon.type.kind === "id" &&
                    icon.type.id === 3 &&
                    icon.name.kind === "id" &&
                    icon.name.id === image.resource_id);
            }) &&
            (image.same_language_resource_index === null
                ? image.size_matches === null
                : image.candidate_resource_indices.includes(image.same_language_resource_index) &&
                    sameIdentity(report.resources[image.same_language_resource_index]?.language, resource.language) &&
                    image.size_matches ===
                        (report.resources[image.same_language_resource_index]?.payload
                            .location.bytes ===
                            image.declared_bytes)));
    });
};
const sameIdentity = (left, right) => left?.kind === "id" && right.kind === "id"
    ? left.id === right.id
    : left?.kind === "name" &&
        right.kind === "name" &&
        left.utf16le_hex === right.utf16le_hex;
