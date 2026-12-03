import { createEvidence, } from "../domain/evidence.js";
/** Bind a file inspection to its reported bytes and ordered source locations. */
export const observedFileEvidence = (report, provider, operation, parameters, additionalLocations = [], subject = {
    format: "file",
}) => createEvidence({
    ...subject,
    path: report.artifact.path,
    sha256: report.artifact.sha256,
}, provider, {
    operation,
    parameters,
    result: report,
    confidence: "observed",
    limitations: report.limitations,
    locations: [
        { kind: "artifact-path", path: report.artifact.path },
        ...additionalLocations,
    ],
});
