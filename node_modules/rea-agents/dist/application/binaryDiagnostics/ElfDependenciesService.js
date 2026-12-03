import { isAbsolute } from "node:path";
import { AnalysisInputError, AnalysisOutputError, } from "../../domain/analysisErrorCore.js";
import { createEvidence } from "../../domain/evidence.js";
import { elfDependenciesSchema, inspectElfDependenciesInputSchema, } from "../../domain/native/elfDependencies.js";
import { BINARY_ARCHITECTURES } from "../../domain/binaryTargetTypes.js";
import { elfArchitecture } from "../../domain/elfFixedHeader.js";
import { err } from "../../domain/result.js";
import { completeProviderEvidence, retainCompletedArtifactEvidence, } from "../ProviderOperationExecution.js";
import { callerAnalysisParameters, parseAnalysisInput, } from "../AnalysisInput.js";
const OPERATION = "inspect_elf_dependencies";
/** Shared caller validation, output parsing and Evidence provenance for CLI/MCP. */
export class ElfDependenciesService {
    provider;
    constructor(provider) {
        this.provider = provider;
    }
    close() {
        return this.provider.close?.() ?? Promise.resolve();
    }
    async inspect(rawInput, options) {
        const input = parseAnalysisInput(OPERATION, rawInput, inspectElfDependenciesInputSchema, options?.signal);
        if (!input.ok)
            return input;
        if (!isAbsolute(input.value.path))
            return err(new AnalysisInputError(OPERATION, undefined, [
                {
                    path: ["path"],
                    reason: "invalid_format",
                    message: "Expected an absolute filesystem path on this host.",
                },
            ]));
        const parameters = callerAnalysisParameters(rawInput)(input.value);
        const result = await this.provider.inspect(input.value, options);
        const source = result.ok ? result.value : result.error.partialObservation;
        if (!result.ok && source === undefined)
            return result;
        const report = elfDependenciesSchema.safeParse(source);
        if (!report.success ||
            report.data.artifact.path !== input.value.path ||
            !validReport(report.data, input.value))
            return result.ok
                ? err(new AnalysisOutputError(OPERATION, "ELF dependency provider returned malformed output or changed artifact identity."))
                : result;
        const value = report.data;
        const mapped = elfArchitecture(value.machine);
        const architecture = BINARY_ARCHITECTURES.find((supported) => supported === mapped);
        const evidence = createEvidence({
            path: value.artifact.path,
            format: "elf",
            sha256: value.artifact.sha256,
            ...(architecture === undefined ? {} : { architecture }),
        }, this.provider.identity, {
            operation: OPERATION,
            parameters,
            result: value,
            confidence: "observed",
            limitations: value.limitations,
            locations: [
                { kind: "artifact-path", path: value.artifact.path },
                ...rangesOf(value).map((range) => ({
                    kind: "file-offset-range",
                    start: range.offset,
                    end: range.offset + range.bytes,
                })),
            ],
        });
        if (!result.ok) {
            retainCompletedArtifactEvidence(result.error, evidence);
            return result;
        }
        return completeProviderEvidence(evidence, options?.signal);
    }
}
const rangesOf = (report) => {
    const found = [];
    const add = (range) => {
        if (range !== null && range !== undefined)
            found.push(range);
    };
    add(report.interpreter.location);
    add(report.dynamic.location);
    add(report.version_requirements.location);
    add(report.version_definitions.location);
    return found;
};
const validReport = (report, input) => {
    if (report.artifact.bytes > input.max_file_bytes ||
        report.needed.length > input.max_needed ||
        report.imports.length > input.max_imports ||
        report.coverage.examined_versions > input.max_versions)
        return false;
    const fileBytes = report.artifact.bytes;
    return rangesOf(report).every((range) => range.bytes <= fileBytes && range.offset <= fileBytes - range.bytes);
};
