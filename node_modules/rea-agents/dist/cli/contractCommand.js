import { z } from "zod";
import { invariantViolation } from "../domain/internalInvariant.js";
import { logCliCommand } from "../cliLogging.js";
import { AnalysisInputError } from "../domain/analysisErrorCore.js";
import { projectAnalysisError } from "../domain/analysisErrorProjection.js";
import { analysisInputErrorFromIssues } from "../domain/inputIssueProjection.js";
import { err, ok } from "../domain/result.js";
import { withCommandCancellation } from "./commandCancellation.js";
import { parseCliJsonInput } from "./cliJsonInput.js";
import { describeContractCommand, describeOperationChoices, } from "./contractCliDescription.js";
import { cliDeliveredEvidence, recordCliResultControls, } from "./cliResultControls.js";
import { cliResultControlsIn, failurePartialObservation, projectCliInputFields, } from "./projectCliAnalysisResult.js";
import { contractDescriptionOperations, distinctOperations, registerCliCommand, } from "./commandRegistry.js";
import { isRecord } from "../kernel/isRecord.js";
import { optionFlagName } from "./optionFields.js";
/**
 * The contract's parse of a projection whose admission parses the whole
 * input, or its refusal. Neither means the projection supplies part of the
 * input elsewhere, which is a defect in that command's registration.
 */
export const admittedContractInput = (context) => {
    if (context.parsed !== undefined)
        return ok(context.parsed);
    if (context.parseWholeInput === undefined)
        throw invariantViolation(`${context.operation} does not admit its whole contract input on the CLI`);
    return context.parseWholeInput();
};
/** The caller's spelling of the selected target `path`. */
export const callerTargetPath = ({ operation, callerInputs, }) => {
    const { path } = callerInputs;
    if (typeof path !== "string")
        throw new Error(`${operation} has no caller path field named path`);
    return path;
};
/**
 * A command's output named for the CLI: renamed issue paths and failure
 * flags (`projectCliInputFields`), and the flags of controls its result
 * records, which the CLI renders in its own envelope.
 */
export const projectCliResult = (output, outputSchema, binding) => {
    // A command without flags, or without a result schema that declares
    // recorded controls, has no control to render.
    if (outputSchema !== undefined && Object.keys(binding.flags).length > 0)
        recordCliResultControls(() => 
        // A wrapped delivery recorded its complete Evidence, which the
        // contract's output schema describes; so does a failure's partial
        // Evidence of the same operation.
        cliResultControlsIn(cliDeliveredEvidence() ??
            failurePartialObservation(output, binding.operation) ??
            output, outputSchema, binding));
    return projectCliInputFields(output, binding);
};
/**
 * The session target's opening fields, or the Evidence targets' source
 * fields, when the command declares any.
 */
export const admitOpening = (description, values) => description.sessionTarget !== undefined
    ? description.sessionTarget.admitOpening(description.contract.name, values)
    : description.evidenceTargets !== undefined
        ? description.evidenceTargets.admitSource(description.contract.name, values)
        : { ok: true, value: {} };
/** Target positionals, the contract's own, then CLI-only ones, in argv order. */
export const commandPositionals = (description) => [
    ...(description.sessionTarget === undefined
        ? []
        : [description.sessionTarget]),
    ...(description.evidenceTargets?.targets ?? []),
    ...description.parameters.filter(({ positional }) => positional),
    ...description.cliPositionals,
];
export const commandOptions = (description) => {
    const object = z.object(Object.fromEntries([
        ...description.parameters
            .filter(({ positional }) => !positional)
            .map(({ key, schema }) => [key, schema]),
        ...[
            ...(description.sessionTarget?.options ?? []),
            ...(description.evidenceTargets?.options ?? []),
        ].map(({ key, schema }) => [key, schema]),
        ...description.cliOnlyOptions.map(({ key, schema }) => [key, schema]),
        ...description.parameters.flatMap(({ selectorOption }) => [selectorOption, selectorOption?.alternative].flatMap((option) => option === undefined ? [] : [[option.key, option.schema]])),
    ]));
    const constrained = description.optionConstraints === undefined
        ? object
        : object.meta(description.optionConstraints);
    const { checkOptions } = description;
    return checkOptions === undefined
        ? constrained
        : constrained.superRefine((parsed, context) => {
            for (const { path, issue } of checkOptions(parsed))
                context.addIssue({ ...issue, path: [...path] });
        });
};
/**
 * Register one CLI command described from a tool contract. The handler
 * receives the contract input, with caller paths made absolute.
 */
export const registerContractCommand = (cli, logger, contract, projection, run) => {
    const description = describeContractCommand(contract, projection);
    const chosen = describeOperationChoices(description, projection);
    const positionals = commandPositionals(description);
    const alias = Object.fromEntries(description.parameters.flatMap(({ key, alias: short, positional }) => short === undefined || positional ? [] : [[key, short]]));
    registerCliCommand(cli, description.command, {
        description: description.description,
        ...(positionals.length === 0
            ? {}
            : {
                args: z.object(Object.fromEntries(positionals.map(({ key, schema }) => [key, schema]))),
            }),
        options: commandOptions(description),
        ...(Object.keys(alias).length === 0 ? {} : { alias }),
        run: ({ args, options, }) => {
            const values = { ...options, ...args };
            // A selector's positional and named option may share one key.
            for (const { key, selectorOption } of description.parameters)
                if (selectorOption !== undefined) {
                    values[key] = args?.[key];
                    for (const option of [selectorOption, selectorOption.alternative])
                        if (option !== undefined)
                            values[option.valueKey] = options[option.key];
                }
            const selected = projection.operationBy === undefined
                ? description
                : (chosen.get(values[projection.operationBy.option]) ??
                    description);
            return withCommandCancellation((signal) => logCliCommand(logger, description.command, async () => {
                const options = selected.admitDeliveryOptions(values);
                if (!options.ok)
                    return projectAnalysisError(options.error);
                const read = await readJsonInputs(selected, options.value, signal);
                if (!read.ok)
                    return read.error;
                const admitted = selected.admit(read.value);
                // Admission and handler issues alike name renamed fields by CLI key.
                if (!admitted.ok)
                    return projectCliInputFields(projectAnalysisError(admitted.error), selected.inputBinding);
                const opening = admitOpening(selected, values);
                if (!opening.ok)
                    return projectAnalysisError(opening.error);
                // A composed command also takes its sources' options; a control
                // its result records from a source is set by that option.
                const operations = contractDescriptionOperations(selected);
                const resultBinding = description.evidenceTargets === undefined
                    ? { ...selected.inputBinding, operations }
                    : {
                        ...selected.inputBinding,
                        operations,
                        flags: {
                            ...description.evidenceTargets.sourceFlags,
                            ...selected.inputBinding.flags,
                        },
                    };
                return projectCliResult(await run(admitted.value.input, {
                    signal,
                    operation: selected.contract.name,
                    callerInputs: selected.callerInputs(values),
                    sessionTarget: description.sessionTarget === undefined
                        ? undefined
                        : values[description.sessionTarget.key],
                    evidenceTargets: description.evidenceTargets === undefined
                        ? undefined
                        : {
                            source: description.evidenceTargets.source,
                            sourceFlags: description.evidenceTargets.sourceFlags,
                            targets: description.evidenceTargets.targets.map(({ field, key }) => ({
                                field,
                                key,
                                target: values[key],
                            })),
                        },
                    opening: opening.value,
                    delivery: admitted.value.delivery,
                    parsed: admitted.value.parsed,
                    parseWholeInput: admitted.value.parseWholeInput,
                    checked: read.checked,
                    cliOptions: selected.cliOptionValues(values),
                }), selected.contract.outputSchema, resultBinding);
            }));
        },
    }, {
        operations: distinctOperations([
            ...contractDescriptionOperations(description),
            ...[...chosen.entries()].flatMap(([value, choice]) => contractDescriptionOperations(choice, {
                selector: `--${optionFlagName(projection.operationBy.option)} ${String(value)}`,
            })),
        ]),
        source: { kind: "contract", description },
    });
};
/** The CLI keys of a description's JSON inputs. */
export const jsonInputKeys = (description) => new Set(description.parameters
    .filter(({ jsonInput }) => jsonInput)
    .map(({ key }) => key));
/**
 * Read and decode each JSON input the caller gave, inline or from a file,
 * before the parameters are admitted; `keys` limits which are read. A file
 * that cannot be read keeps its own failure; inline text that is not JSON is
 * refused under its CLI key.
 */
export const readJsonInputs = async (description, values, signal, keys = jsonInputKeys(description)) => {
    const decoded = { ...values };
    const checked = {};
    for (const { field, key, runtimeJson, checkJsonInput, } of description.parameters) {
        const text = values[key];
        if (!keys.has(key) || typeof text !== "string")
            continue;
        const parsed = await parseCliJsonInput(text, description.contract.name, signal);
        if (!parsed.ok)
            return {
                ok: false,
                error: keepsOwnFailure(parsed.error)
                    ? parsed.error
                    : projectAnalysisError(new AnalysisInputError(description.contract.name, undefined, [
                        {
                            path: [key],
                            reason: "invalid_format",
                            expected: "JSON",
                            ...(runtimeJson === undefined
                                ? {}
                                : { message: runtimeJson }),
                        },
                    ])),
            };
        decoded[key] = parsed.value;
        if (checkJsonInput === undefined)
            continue;
        // Refuse this input before the next one is read.
        const admitted = checkJsonInput(parsed.value);
        if (!admitted.ok)
            return {
                ok: false,
                error: projectCliInputFields(projectAnalysisError(admitted.error), description.inputBinding),
            };
        checked[field] = admitted.value;
    }
    return { ok: true, value: decoded, checked };
};
/** A file failure names the selected path, and a cancellation is its own. */
const keepsOwnFailure = (error) => isRecord(error) &&
    ("input_path" in error ||
        error.code === "cancelled");
