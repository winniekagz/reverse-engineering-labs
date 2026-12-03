import { z } from "zod";
import { err, ok } from "../domain/result.js";
import { declaredOptionType, isCountOption, optionFlagName, } from "./optionFields.js";
const parseFailure = (message) => err({ kind: "parse", message });
const fieldOf = (schema, name) => schema === undefined
    ? undefined
    : schema.shape[name];
const isBoolean = (schema, name) => {
    const field = fieldOf(schema, name);
    return (field !== undefined && declaredOptionType(field) instanceof z.ZodBoolean);
};
/** A count option (`.meta({ count: true })`) adds one per occurrence. */
const isCount = (schema, name) => {
    const field = fieldOf(schema, name);
    return field !== undefined && isCountOption(field);
};
const isArray = (schema, name) => {
    const field = fieldOf(schema, name);
    return field !== undefined && declaredOptionType(field) instanceof z.ZodArray;
};
/**
 * Number and boolean options arrive as text; the schema validates the result.
 * Text that is not a literal of the declared type stays text, so the schema
 * reports it instead of it silently becoming `false` or `0`.
 */
const coerce = (value, schema, name) => {
    const field = fieldOf(schema, name);
    if (field === undefined || typeof value !== "string")
        return value;
    const type = declaredOptionType(field);
    if (type instanceof z.ZodNumber)
        return value.trim() === "" ? value : Number(value);
    if (type instanceof z.ZodBoolean)
        return value === "true" ? true : value === "false" ? false : value;
    return value;
};
/** Decimal options are a union of a number and a token pipe, not a bare number. */
const isNumericOptionType = (type) => {
    if (type instanceof z.ZodNumber)
        return true;
    if (!(type instanceof z.ZodUnion))
        return false;
    return type.options.some((option) => option instanceof z.ZodType && isNumericOptionType(option));
};
/**
 * Boolean and number text is a schema fact. A literal the field rejects must
 * stay bound: a later valid occurrence would otherwise replace it before
 * validation, and the caller's text would never be reported.
 */
const rejectedScalarLiteral = (schema, name, value) => {
    const field = fieldOf(schema, name);
    if (field === undefined)
        return false;
    const type = declaredOptionType(field);
    if (!(type instanceof z.ZodBoolean) && !isNumericOptionType(type))
        return false;
    return !field.safeParse(coerce(value, schema, name)).success;
};
/** Whether the raw input holds the issue's whole path. */
const hasPath = (data, path) => {
    let current = data;
    for (const part of path) {
        if (typeof current !== "object" || current === null)
            return false;
        if (!(part in current))
            return false;
        current = current[part];
    }
    return true;
};
/** Validate with `schema`, reporting each issue as a field error. */
export const validateCliInputs = (schema, data) => {
    const parsed = schema.safeParse(data);
    if (parsed.success)
        return ok(parsed.data);
    const { issues } = parsed.error;
    return err({
        kind: "validation",
        issues,
        message: issues.map(({ message }) => message).join("; ") || "Validation failed",
        fieldErrors: issues.map((issue) => ({
            code: issue.code,
            missing: !hasPath(data, issue.path),
            path: issue.path.join("."),
            expected: stringField(issue, "expected"),
            received: stringField(issue, "received"),
            message: issue.message,
        })),
    });
};
/** Zod reports `expected` (and older issues `received`) as text when present. */
const stringField = (issue, key) => Reflect.get(issue, key) ?? "";
/** Refuse an unknown flag, naming the documented one for a schema key. */
const unknownFlagFailure = (known, prefix, raw) => {
    const flag = `${prefix}${raw}`;
    if (!known.has(raw))
        return parseFailure(`Unknown flag: ${flag}`);
    const documented = `${prefix}${optionFlagName(raw)}`;
    return err({
        kind: "flag_spelling",
        message: `Unknown flag: ${flag}. Did you mean ${documented}?`,
        flag,
        documented,
    });
};
/** Bind and validate one command's argv. */
export const parseCliArgv = (argv, schemas) => {
    const { args: argsSchema, options: optionsSchema, alias } = schemas;
    const known = new Set(optionsSchema === undefined ? [] : Object.keys(optionsSchema.shape));
    /** The documented `--flag` name for each option key. */
    const keyOf = new Map([...known].map((name) => [optionFlagName(name), name]));
    const optionName = (raw) => keyOf.get(raw);
    const unknownFlag = (prefix, raw) => unknownFlagFailure(known, prefix, raw);
    const aliasName = new Map(Object.entries(alias ?? {}).map(([name, short]) => [short, name]));
    const positionals = [];
    const options = {};
    let invalidDryRun = false;
    /** Names whose rejected literal must survive a later occurrence. */
    const retainedInvalidLiteral = new Set();
    const assignScalar = (name, value) => {
        if (retainedInvalidLiteral.has(name))
            return;
        options[name] = value;
    };
    const set = (name, value) => {
        if (name === "dryRun" && isBoolean(optionsSchema, name))
            invalidDryRun ||= value !== "true" && value !== "false";
        if (isArray(optionsSchema, name)) {
            const existing = options[name];
            if (Array.isArray(existing))
                existing.push(value);
            else
                options[name] = [value];
            return;
        }
        if (retainedInvalidLiteral.has(name))
            return;
        if (optionsSchema !== undefined &&
            rejectedScalarLiteral(optionsSchema, name, value)) {
            retainedInvalidLiteral.add(name);
            options[name] = value;
            return;
        }
        options[name] = value;
    };
    for (let index = 0; index < argv.length; index += 1) {
        const token = argv[index];
        if (token.startsWith("--no-") && token.length > 5) {
            const raw = token.slice(5);
            const name = optionName(raw);
            if (name === undefined)
                return unknownFlag("--no-", raw);
            assignScalar(name, false);
        }
        else if (token.startsWith("--")) {
            const equals = token.indexOf("=");
            if (equals !== -1) {
                const raw = token.slice(2, equals);
                const name = optionName(raw);
                if (name === undefined)
                    return unknownFlag("--", raw);
                set(name, token.slice(equals + 1));
                continue;
            }
            const name = optionName(token.slice(2));
            if (name === undefined)
                return unknownFlag("--", token.slice(2));
            if (isCount(optionsSchema, name)) {
                if (!retainedInvalidLiteral.has(name))
                    options[name] = (options[name] ?? 0) + 1;
                continue;
            }
            if (isBoolean(optionsSchema, name)) {
                assignScalar(name, true);
                continue;
            }
            const value = argv[index + 1];
            if (value === undefined)
                return parseFailure(`Missing value for flag: ${token}`);
            set(name, value);
            index += 1;
        }
        else if (token.startsWith("-") && token.length >= 2) {
            const shorts = token.slice(1);
            for (const [position, short] of [...shorts].entries()) {
                const name = aliasName.get(short);
                if (name === undefined)
                    return parseFailure(`Unknown flag: -${short}`);
                if (isCount(optionsSchema, name)) {
                    if (!retainedInvalidLiteral.has(name))
                        options[name] = (options[name] ?? 0) + 1;
                    continue;
                }
                if (isBoolean(optionsSchema, name)) {
                    assignScalar(name, true);
                    continue;
                }
                if (position !== shorts.length - 1)
                    return parseFailure(`Non-boolean flag -${short} must be last in a stacked alias`);
                const value = argv[index + 1];
                if (value === undefined)
                    return parseFailure(`Missing value for flag: -${short}`);
                set(name, value);
                index += 1;
            }
        }
        else {
            positionals.push(token);
        }
    }
    // `--dry-run` has its own error, reported before defaults or transforms.
    // Other rejected boolean and number literals stay bound at assignment.
    if (invalidDryRun)
        return err({
            kind: "dry_run",
            message: "Invalid --dry-run value; use true or false.",
        });
    const keys = Object.keys(argsSchema?.shape ?? {});
    const last = keys.at(-1);
    const variadic = last !== undefined && isArray(argsSchema, last);
    if (!variadic && positionals.length > keys.length)
        return err({
            kind: "surplus",
            message: `Unexpected positional arguments: ${positionals
                .slice(keys.length)
                .map((value) => JSON.stringify(value))
                .join(" ")}.`,
        });
    const rawArgs = {};
    if (argsSchema !== undefined) {
        for (const [position, key] of keys.entries()) {
            if (isArray(argsSchema, key)) {
                if (position !== keys.length - 1)
                    throw new Error(`Variadic arg "${key}" must be the last key in the args schema`);
                const rest = positionals.slice(position);
                if (rest.length > 0)
                    rawArgs[key] = rest;
            }
            else if (positionals[position] !== undefined)
                rawArgs[key] = positionals[position];
        }
    }
    // Positionals are validated first; their failure is reported alone.
    const parsedArgs = argsSchema === undefined ? ok({}) : validateCliInputs(argsSchema, rawArgs);
    if (!parsedArgs.ok)
        return parsedArgs;
    if (optionsSchema === undefined)
        return ok({ args: parsedArgs.value, options: {} });
    for (const [name, value] of Object.entries(options))
        options[name] = coerce(value, optionsSchema, name);
    const parsedOptions = validateCliInputs(optionsSchema, options);
    return parsedOptions.ok
        ? ok({ args: parsedArgs.value, options: parsedOptions.value })
        : parsedOptions;
};
