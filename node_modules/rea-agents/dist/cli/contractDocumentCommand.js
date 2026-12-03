import { z } from "zod";
import { logCliCommand } from "../cliLogging.js";
import { projectAnalysisError } from "../domain/analysisErrorProjection.js";
import { analysisInputErrorFromIssues } from "../domain/inputIssueProjection.js";
import { err, ok } from "../domain/result.js";
import { withCommandCancellation } from "./commandCancellation.js";
import { parseCliJsonInput, resolveCliJsonPaths } from "./cliJsonInput.js";
import { jsonInputArgument } from "./jsonInputArgument.js";
import { describeContractDocumentCommand, } from "./contractCliDocumentDescription.js";
import { contractDescriptionOperations, registerCliCommand, } from "./commandRegistry.js";
/**
 * A document field the projection omits or takes as an option is refused
 * with its reason rather than passed to an owner that would act on it.
 */
const refusedDocumentFieldError = (operation, refusals, document) => {
    const issues = Object.entries(refusals)
        .filter(([field]) => Object.hasOwn(document, field))
        .map(([field, message]) => ({
        code: "custom",
        path: [field],
        message,
        input: document[field],
    }));
    return issues.length === 0
        ? undefined
        : analysisInputErrorFromIssues(operation, issues, document);
};
/**
 * Register one CLI command whose whole contract input is one JSON document.
 * The handler receives the decoded document with its caller paths made
 * absolute, and admits it with the contract's owner.
 */
export const registerContractDocumentCommand = (cli, logger, contract, projection, run) => {
    const description = describeContractDocumentCommand(contract, projection);
    const options = Object.fromEntries([
        ...(description.sessionTarget?.options ?? []),
        ...description.deliveryOptions,
        ...description.cliOnlyOptions,
    ].map(({ key, schema }) => [key, schema]));
    registerCliCommand(cli, description.command, {
        description: description.description,
        args: z.object({
            ...(description.sessionTarget === undefined
                ? {}
                : {
                    [description.sessionTarget.key]: description.sessionTarget.schema,
                }),
            [description.key]: jsonInputArgument(description.documentDescription, description.content),
        }),
        ...(Object.keys(options).length === 0
            ? {}
            : { options: z.object(options) }),
        run: ({ args, options: values, }) => withCommandCancellation((signal) => logCliCommand(logger, description.command, async () => {
            // Delivery options are checked before the document is read.
            const delivery = description.admitDelivery(values);
            if (!delivery.ok)
                return projectAnalysisError(delivery.error);
            const opening = description.sessionTarget === undefined
                ? ok({})
                : description.sessionTarget.admitOpening(description.contract.name, { ...values, ...args });
            if (!opening.ok)
                return projectAnalysisError(opening.error);
            const decoded = await parseCliJsonInput(args[description.key], contract.name, signal);
            if (!decoded.ok)
                return decoded.error;
            // A document that is not an object has no fields to refuse; the
            // contract refuses it.
            const refused = typeof decoded.value === "object" && decoded.value !== null
                ? refusedDocumentFieldError(contract.name, description.documentRefusals, decoded.value)
                : undefined;
            if (refused !== undefined)
                return projectAnalysisError(refused);
            const document = resolveCliJsonPaths(decoded.value, description.callerPaths);
            let admitted;
            const parseWholeInput = () => (admitted ??= (() => {
                const parsed = contract.inputSchema.safeParse(document);
                return parsed.success
                    ? ok(parsed.data)
                    : err(analysisInputErrorFromIssues(contract.name, parsed.error.issues, decoded.value));
            })());
            return run(document, {
                signal,
                operation: contract.name,
                spelled: decoded.value,
                parsed: undefined,
                parseWholeInput,
                frame: description.content,
                delivery: delivery.value,
                opening: opening.value,
                sessionTarget: description.sessionTarget === undefined
                    ? undefined
                    : args[description.sessionTarget.key],
                cliOptions: description.cliOptionValues(values),
            });
        })),
    }, {
        // A document's fields are set in the document, not by flags.
        operations: contractDescriptionOperations({
            contract: description.contract,
            sessionTarget: description.sessionTarget,
        }),
        source: { kind: "document", description },
    });
};
