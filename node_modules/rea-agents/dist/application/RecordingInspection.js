import { AnalysisOutputError } from "../domain/analysisErrorCore.js";
import { createAnalysisExecutionEvidence } from "../domain/analysisObservation.js";
import { err } from "../domain/result.js";
import { parseAnalysisInput } from "./AnalysisInput.js";
import { completeProviderEvidence } from "./ProviderOperationExecution.js";
/** Select the reported artifact only when it names the caller's recording. */
export const selectedRecording = (report, input) => report.artifact.path === input.path ? report.artifact : undefined;
/** Validate the decoder's selection and subject before committing its original execution as Evidence. */
export const executeRecordingInspection = async (raw, options, spec) => {
    const input = parseAnalysisInput(spec.operation, raw, spec.input, options?.signal);
    if (!input.ok)
        return input;
    const decoded = await spec.run(input.value);
    if (!decoded.ok)
        return decoded;
    const execution = decoded.value;
    const report = spec.report.safeParse(execution.result);
    if (report.success) {
        const subject = spec.subject(report.data, input.value);
        if (subject !== undefined &&
            execution.subject?.path === subject.path &&
            execution.subject.sha256 === subject.sha256 &&
            JSON.stringify(report.data.selection) === JSON.stringify(input.value))
            return completeProviderEvidence(createAnalysisExecutionEvidence(spec.operation, input.value, execution, "observed"), options?.signal);
    }
    return err(new AnalysisOutputError(spec.operation, spec.invalidOutput));
};
