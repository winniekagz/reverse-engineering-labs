import { z } from "zod";
import { getEvidenceInputContract } from "../domain/evidenceInputContract.js";
import { analysisInputErrorFromIssues } from "../domain/inputIssueProjection.js";
import { err, ok } from "../domain/result.js";
import { analysisEvidenceDeliveryOptions, cliEvidenceDeliveryInputError, } from "./analysisEvidenceDeliveryOptions.js";
import { cliJsonCallerPathSchema } from "./cliJsonInput.js";
import { parseCliJsonOption } from "./cliJsonOption.js";
import { admitsOmission, core, describeCliOnlyOption, describeSessionTarget, projectedCommand, selectCliOptionValues, viewOptionHelp, } from "./contractCliSchemaProjection.js";
/**
 * The document field at `path` as the CLI admits it: a caller path the
 * command resolves against the working directory, so a relative spelling is
 * admitted where the contract requires an absolute one. Unions and wrappers
 * keep their other branches; clones keep the source's registry metadata.
 */
const admitDocumentCallerPath = (schema, path) => {
    const [head, ...tail] = path;
    if (head === undefined) {
        const admitted = core(schema) instanceof z.ZodArray
            ? z.array(cliJsonCallerPathSchema)
            : cliJsonCallerPathSchema;
        const field = admitsOmission(schema) ? admitted.optional() : admitted;
        return schema.description === undefined
            ? field
            : field.describe(schema.description);
    }
    if (schema instanceof z.ZodOptional ||
        schema instanceof z.ZodExactOptional ||
        schema instanceof z.ZodDefault ||
        schema instanceof z.ZodPrefault ||
        schema instanceof z.ZodNullable ||
        schema instanceof z.ZodReadonly)
        return z.clone(schema, {
            ...schema.def,
            innerType: admitDocumentCallerPath(schema.unwrap(), path),
        }, { parent: true });
    if (schema instanceof z.ZodUnion)
        return z.clone(schema, {
            ...schema.def,
            options: schema.options.map((option) => admitDocumentCallerPath(option, path)),
        }, { parent: true });
    if (schema instanceof z.ZodObject && Object.hasOwn(schema.shape, head))
        return z.clone(schema, {
            ...schema.def,
            shape: {
                ...schema.shape,
                [head]: admitDocumentCallerPath(schema.shape[head], tail),
            },
        }, { parent: true });
    return schema;
};
/** The CLI key of a JSON input document. */
const DOCUMENT_KEY = "inputJson";
/**
 * The delivery `--detail`, `--evidence_output` and `--view` select beside a
 * JSON document. The view is admitted by the contract's own `view` field; a
 * page is selected from a retained summary, so it needs summary delivery.
 */
const admitDocumentDelivery = (contract, viewDelivery, values) => {
    const operation = contract.name;
    let view;
    if (viewDelivery !== undefined) {
        const decoded = parseCliJsonOption(operation, "view", values.view, viewDelivery.invalidJson);
        if (!decoded.ok)
            return decoded;
        if (decoded.value !== undefined) {
            const candidate = { view: decoded.value };
            const parsed = z
                .object({ view: viewDelivery.schema })
                .safeParse(candidate);
            if (!parsed.success)
                return err(analysisInputErrorFromIssues(operation, parsed.error.issues, candidate));
            const selected = parsed.data.view;
            view = (viewDelivery.kind === undefined
                ? selected
                : { kind: viewDelivery.kind, ...selected });
        }
    }
    const detail = values.detail ??
        (view === undefined ? undefined : "summary");
    const delivery = {
        detail,
        evidenceOutput: values.evidence_output,
        rerunRecoversResult: contract.effects?.idempotent !== false,
        ...(view === undefined ? {} : { view }),
    };
    const refused = cliEvidenceDeliveryInputError({ ...delivery, operation });
    return refused === undefined ? ok(delivery) : err(refused);
};
/**
 * Describe a contract command that takes its whole input as one JSON
 * document. The handler admits the decoded document with the contract's
 * owner, which borrows Evidence carriers rather than parsing them here.
 */
export const describeContractDocumentCommand = (contract, projection) => {
    const omitted = Object.fromEntries(Object.entries(projection.omit ?? {}).filter((entry) => typeof entry[1] === "string"));
    const evidenceDelivery = projection.evidenceDelivery === true;
    const { viewDelivery } = projection;
    if (viewDelivery !== undefined && !evidenceDelivery)
        throw new Error(`${contract.name} view delivery requires evidenceDelivery`);
    // Delivery fields keep their contract names as CLI keys.
    const flagged = Object.fromEntries((evidenceDelivery
        ? viewDelivery === undefined
            ? ["detail"]
            : ["detail", "view"]
        : []).map((field) => [field, field]));
    for (const field of Object.keys(flagged))
        if (Object.hasOwn(omitted, field))
            throw new Error(`${contract.name}.${field} is both omitted and an option`);
    const removed = [...Object.keys(omitted), ...Object.keys(flagged)];
    let admitted = contract.inputSchema;
    let viewSchema = z.never();
    if (removed.length > 0) {
        const schema = contract.inputSchema;
        if (!(schema instanceof z.ZodObject))
            throw new Error(`${contract.name} omits fields from a union input`);
        const shape = schema.shape;
        for (const field of removed)
            if (!Object.hasOwn(shape, field) || !admitsOmission(shape[field]))
                throw new Error(`${contract.name}.${field} is not an optional field`);
        if (viewDelivery !== undefined)
            viewSchema = shape.view;
        admitted = schema.omit(Object.fromEntries(removed.map((field) => [field, true])));
    }
    const callerPaths = projection.callerPaths ?? [];
    for (const path of callerPaths)
        admitted = admitDocumentCallerPath(admitted, path);
    const cliOptions = projection.cliOptions ?? {};
    const deliveryOptions = Object.entries({
        ...(evidenceDelivery
            ? {
                detail: viewDelivery?.viewSelectsSummary === true
                    ? analysisEvidenceDeliveryOptions.detail.unwrap().optional()
                    : analysisEvidenceDeliveryOptions.detail,
                evidence_output: analysisEvidenceDeliveryOptions.evidence_output,
            }
            : {}),
        ...(viewDelivery === undefined
            ? {}
            : {
                view: z.string().optional().describe(viewOptionHelp(viewDelivery)),
            }),
    }).map(describeCliOnlyOption);
    const sessionTarget = describeSessionTarget(projection.sessionTarget);
    const keys = [
        DOCUMENT_KEY,
        ...(sessionTarget === undefined
            ? []
            : [sessionTarget.key, ...sessionTarget.options.map(({ key }) => key)]),
        ...Object.keys(cliOptions),
        ...deliveryOptions.map(({ key }) => key),
    ];
    if (new Set(keys).size !== keys.length)
        throw new Error(`${contract.name} projects two fields to one CLI key`);
    const documentRefusals = {
        ...Object.fromEntries(Object.entries(omitted).map(([field, reason]) => [
            field,
            `${field} is not accepted by this command: ${reason}`,
        ])),
        ...Object.fromEntries(Object.entries(flagged).map(([field, key]) => [
            field,
            `${field} is not accepted in the document: pass --${key} beside it`,
        ])),
    };
    return {
        command: projectedCommand(contract, projection.command),
        description: projection.description,
        contract,
        key: DOCUMENT_KEY,
        documentDescription: projection.document,
        content: getEvidenceInputContract(admitted).frameSchema,
        callerPaths,
        omitted,
        flagged,
        documentRefusals,
        deliveryOptions,
        admitDelivery: (values) => evidenceDelivery
            ? admitDocumentDelivery(contract, viewDelivery === undefined
                ? undefined
                : { ...viewDelivery, schema: viewSchema }, values)
            : ok(undefined),
        sessionTarget,
        cliOnlyOptions: Object.entries(cliOptions).map(describeCliOnlyOption),
        cliOptionValues: (values) => selectCliOptionValues(cliOptions, values),
    };
};
