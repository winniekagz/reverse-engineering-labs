import { peSubjectArchitecture } from "../../domain/peMachine.js";
import { observedFileEvidence, } from "../observedFileEvidence.js";
/** Bind a PE observation to the architecture supported by its machine and optional header. */
export const observedPeEvidence = (report, provider, operation, parameters, locations = []) => {
    const architecture = peSubjectArchitecture(report.machine, report.format);
    return observedFileEvidence(report, provider, operation, parameters, locations, {
        format: "pe",
        ...(architecture === undefined ? {} : { architecture }),
    });
};
