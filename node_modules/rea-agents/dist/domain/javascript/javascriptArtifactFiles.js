import { z } from "zod";
import { digestSchema } from "../digests.js";
/** One physical file occurrence, independent of its graph representations. */
export const javaScriptFileOccurrenceSchema = z.strictObject({
    container_sha256: digestSchema,
    path: z.string().min(1),
    sha256: digestSchema,
});
/** Whether an inventoried path has a source extension read by the analyzer. */
export const isJavaScriptSourcePath = (path) => /\.(?:cjs|cts|mjs|mts|js|jsx|ts|tsx)$/iu.test(path);
/** Producer text exclusions shared by full and incremental source projections. */
export const javaScriptArtifactTextExclusion = (file) => {
    if (file.text.included || file.text.reason === "not-applicable")
        return null;
    if (file.text.reason === "invalid-utf8" && file.kind !== "javascript")
        return null;
    return file.text.reason === "outside-analysis-scope"
        ? "Source was not analyzed because it is outside the caller-selected source_paths."
        : "Source bytes are not valid UTF-8; JavaScript semantics were not analyzed.";
};
/** Source availability shared by semantic consumers of parsed artifact facts. */
export const javaScriptSemanticSourceExclusion = (file, parseStatus) => {
    if (file.kind !== "javascript")
        return null;
    return (javaScriptArtifactTextExclusion(file) ??
        (parseStatus === "failed"
            ? "JavaScript syntax could not be parsed; JavaScript semantics were not analyzed."
            : null));
};
/** Relevant file kinds that make a target a JavaScript application input. */
const APPLICATION_INPUT_KINDS = new Set(["javascript", "html", "package-json", "source-map"]);
/** A non-directory entry beneath the selected root; the root itself is excluded. */
const isContainedEntry = ({ parent_occurrence_id: parent, entry_kind: kind, }) => parent !== null && kind !== "directory";
/** Classify application-input presence from the lane's own inventory facts. */
export const javaScriptApplicationInputPresence = (files, snapshot) => {
    if (files.containers.length > 0 ||
        files.files.some(({ kind }) => APPLICATION_INPUT_KINDS.has(kind)) ||
        files.unavailable_relevant_files.some(({ kind }) => kind !== undefined && APPLICATION_INPUT_KINDS.has(kind)))
        return "present";
    if (snapshot.coverage.status !== "complete" ||
        files.unavailable_relevant_files.some(({ kind }) => kind === undefined))
        return "unknown";
    return snapshot.occurrences.some(isContainedEntry) ? "absent" : "empty";
};
/**
 * Bounded routing facts for a target without application inputs: entry
 * counts by inventoried format and the JSON and native-addon files the lane
 * classified. No paths are retained.
 */
export const javaScriptAbsentInputDiagnostics = (files, snapshot) => {
    const byFormat = new Map();
    let entries = 0;
    for (const occurrence of snapshot.occurrences) {
        if (!isContainedEntry(occurrence))
            continue;
        entries += 1;
        const format = occurrence.artifact_format;
        byFormat.set(format, (byFormat.get(format) ?? 0) + 1);
    }
    return {
        inventoried_entries: entries,
        entries_by_format: Object.fromEntries([...byFormat].sort(([left], [right]) => (left < right ? -1 : 1))),
        json_files: files.files.filter(({ kind }) => kind === "json").length,
        native_addon_files: files.files.filter(({ kind }) => kind === "native-addon").length,
    };
};
/** Directory-capable and per-file operations for a target the lane does not analyze. */
export const JAVASCRIPT_ABSENT_INPUT_OPERATIONS = [
    "inspect_desktop_application",
    "audit_release_exposure",
    "inspect_artifact",
    "open_binary",
];
