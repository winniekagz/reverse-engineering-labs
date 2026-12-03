import { ConfigurationError } from "../domain/configurationErrors.js";
import { err, ok } from "../domain/result.js";
/** Parse an optional launch setting with its owner's schema and diagnostic. */
export const optionalSettingParser = (setting, schema, constraint) => (value) => {
    if (value === undefined)
        return ok(undefined);
    const parsed = schema.safeParse(value);
    return parsed.success
        ? ok(parsed.data)
        : err(new ConfigurationError(constraint, {
            settings: [{ setting, constraint }],
        }));
};
/** Resolve a numeric setting and keep the owner's default and source metadata. */
export const defaultedNumberSettingParser = (setting, schema, constraint, fallback, fromSetting) => {
    const parse = optionalSettingParser(setting, schema, constraint);
    return (value) => {
        const parsed = parse(value);
        if (!parsed.ok)
            return parsed;
        return ok(parsed.value === undefined ? fallback : fromSetting(parsed.value));
    };
};
