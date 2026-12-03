import { validateRegistrationEnvironment, } from "./RegistrationEnvironmentValidation.js";
import { clientRegistrationSource, gooseEnvironmentField, } from "./ClientRegistrationSource.js";
import { launchAnalysisSetting } from "../config/analysisSettings.js";
import { DEFAULT_GHIDRA_STARTUP_TIMEOUT_MS, DEFAULT_HOPPER_STARTUP_TIMEOUT_MS, } from "../domain/analysisResourceLimits.js";
import { ConfigurationError } from "../domain/configurationErrors.js";
import { err, ok } from "../domain/result.js";
import { effectiveClientServer, } from "./ClientConfigurationDocument.js";
import { clientConfigurationRecordSchema } from "./ClientConfigurationValues.js";
import { PRODUCT_IDENTITY } from "../identity.js";
import { compareUnicodeCodePoints } from "../domain/unicodeCodePointOrder.js";
import { mergeEnvironmentOverrides } from "../process/snapshotEnvironment.js";
import { dshDocument } from "./DshCordisPatch.js";
import { mergeRegistrationEnvironment } from "./UserConfigurationLocation.js";
const TIMEOUT_INPUT_SETTINGS = new Set([
    "REA_ANALYSIS_PROVIDER",
    "REA_GHIDRA_DECOMPILE_TIMEOUT_SECONDS",
    "REA_GHIDRA_STARTUP_TIMEOUT_MS",
    "REA_HOPPER_STARTUP_TIMEOUT_MS",
    "REA_JEB_MCP_TIMEOUT_MS",
]);
const environmentSchema = clientConfigurationRecordSchema.transform((values, context) => {
    const entries = [];
    for (const [key, value] of Object.entries(values)) {
        if (typeof value === "string")
            entries.push([key, value]);
        else
            context.addIssue({
                code: "custom",
                path: [key],
                message: "Environment values must be strings",
            });
    }
    return Object.fromEntries(entries);
});
/** Invalid recorded shape, with literal environment keys kept for source attribution. */
export class ClientRegistrationEnvironmentShapeError extends ConfigurationError {
    invalidKeys;
    constructor(field, invalidKeys) {
        super("Invalid REA server environment", {
            settings: (invalidKeys.length === 0
                ? [field]
                : invalidKeys.map((key) => `${field}.${key}`)).map((setting) => ({
                setting,
                constraint: "Server environment must be an object containing only string values",
            })),
        });
        this.invalidKeys = invalidKeys;
    }
}
/**
 * Clients that expand `$VAR` and `${VAR}` in a recorded `env` value from the
 * environment the client itself runs with.
 *
 * REA does not replicate that expansion — it would have to predict a child's
 * environment — but it must not report the literal text as the value either, or
 * a consumer that searches for an inherited `PATH` searches for a literal
 * `${PATH}` entry instead.
 */
const VAR_EXPANDING_CLIENTS = new Set(["qwen_code"]);
/** Recorded setting names whose value is an expression, not a literal. */
const expressionSettings = (clientName, values) => clientName !== undefined && VAR_EXPANDING_CLIENTS.has(clientName)
    ? new Set(Object.entries(values)
        .filter(([, value]) => /\$(?:[A-Za-z_][A-Za-z0-9_]*|\{[A-Za-z_][A-Za-z0-9_]*\})/u.test(value))
        .map(([name]) => name))
    : new Set();
/** Read explicit REA overrides without dropping peers when one value is invalid. */
export const clientRegistrationEnvironment = (parsed, client, platform, overrides = {}, validation = "effective") => {
    const details = clientRegistrationEnvironmentDetails(parsed, client, platform, overrides, validation);
    return details.ok ? ok(details.value.values) : details;
};
/** Retain original strings and the parser-owned timeout facts. */
export const clientRegistrationEnvironmentDetails = (parsed, client, platform, overrides = {}, validation = "effective") => {
    if (parsed?.dialect === "dsh") {
        const environment = dshDocument(parsed.document).environment(overrides, validation, platform);
        if (!environment.ok)
            return environment;
        return ok(environmentDetails(environment.value.values, environment.value));
    }
    const key = parsed?.environmentKey ?? "env";
    const registration = parsed === undefined
        ? undefined
        : effectiveClientServer(parsed, PRODUCT_IDENTITY.mcpServerKey);
    const source = clientRegistrationSource(registration, client?.registrationProfile);
    const field = key === "envs" ? gooseEnvironmentField(source.connection) : ok(key);
    if (!field.ok)
        return field;
    const raw = source.connection?.[field.value];
    const existing = environmentSchema.safeParse(raw === undefined ? {} : raw);
    if (!existing.success)
        return err(new ClientRegistrationEnvironmentShapeError(source.nested ? `transport.${field.value}` : field.value, existing.error.issues.flatMap(({ path: [key] }) => typeof key === "string" ? [key] : [])));
    // Validate known settings with the runtime's parser, but retain the original
    // string overrides, including unknown client-specific keys and no defaults.
    const merged = mergeRegistrationEnvironment(existing.data, overrides, platform);
    const validated = validatedDetails(merged.values, validation, platform, expressionSettings(client?.name, merged.values));
    return validated.ok && merged.configHomeFallbackApplied === true
        ? ok({ ...validated.value, configHomeFallbackApplied: true })
        : validated;
};
/**
 * Compare settings selected in this process with a registration's own file.
 * The server's environment also depends on what its client passes on, which is
 * not observable here, so a gap is never a claim about the effective value.
 * Returns only names: recorded values stay in the file that owns them.
 */
export const recordedProviderSettings = (parsed, client, selected, platform, owns, observe) => {
    const selection = mergeEnvironmentOverrides({}, selected, platform);
    const names = Object.keys(selection).sort(compareUnicodeCodePoints);
    const identity = (name) => platform === "win32" ? name.toUpperCase() : name;
    if (names.length === 0)
        return undefined;
    const details = clientRegistrationEnvironmentDetails(parsed, client, platform, {}, "fragment");
    if (!details.ok)
        return { unrecorded: [], differing: [], unresolved: names };
    const { runtimeEnvironment: recorded, unresolvedSettings } = details.value;
    const isUnresolved = (name) => unresolvedSettings.has(identity(name));
    for (const name of names) {
        const value = recorded[identity(name)];
        if (value !== undefined && !isUnresolved(name))
            observe?.(name, value);
    }
    const facts = {
        unrecorded: names.filter((name) => recorded[identity(name)] === undefined && !isUnresolved(name)),
        differing: names.filter((name) => !isUnresolved(name) &&
            recorded[identity(name)] !== undefined &&
            recorded[identity(name)] !== selection[name]),
        unresolved: names.filter(isUnresolved),
    };
    const owned = names.filter((name) => {
        const value = recorded[identity(name)];
        return value !== undefined && owns?.(name, value) === true;
    });
    return facts.unrecorded.length +
        facts.differing.length +
        facts.unresolved.length +
        owned.length ===
        0
        ? undefined
        : { ...facts, ...(owned.length === 0 ? {} : { owned }) };
};
/** Resolve the async provider-specific budget through its retained reader owner. */
export const clientRegistrationEnvironmentDetailsWithBudget = async (parsed, client, overrides, validation, resolveProviderRequestBudget, platform) => {
    const details = clientRegistrationEnvironmentDetails(parsed, client, platform, overrides, validation);
    if (!details.ok)
        return details;
    // The budget gate stays fail-closed: settings the resolver may read must be
    // literals, and an undeclared read set keeps every unresolved expression
    // blocking, because an unreadable budget cannot be treated as absent.
    const { timeoutInputs, runtimeEnvironment } = details.value;
    const budgetSettings = timeoutInputs === undefined
        ? undefined
        : resolveProviderRequestBudget?.budgetSettings?.(timeoutInputs.analysisProvider, runtimeEnvironment);
    const unresolved = [...details.value.unresolvedSettings].filter((setting) => TIMEOUT_INPUT_SETTINGS.has(setting) ||
        (timeoutInputs !== undefined &&
            resolveProviderRequestBudget !== undefined &&
            (budgetSettings === undefined || budgetSettings.has(setting))));
    if (timeoutInputs === undefined || unresolved.length > 0)
        return err(new ConfigurationError("Cannot derive a provider request budget from expression-backed settings", {
            settings: unresolved.map((setting) => ({
                setting,
                constraint: "Resolve this setting to a literal before deriving a request budget",
            })),
        }));
    const resolved = { ...details.value, timeoutInputs };
    if (resolveProviderRequestBudget === undefined)
        return ok(resolved);
    return validatedBudget(resolved, resolveProviderRequestBudget);
};
const validatedDetails = (environment, validation, platform, expressionSettings) => {
    const validated = validateRegistrationEnvironment(environment, expressionSettings, validation, platform);
    return validated.ok
        ? ok(environmentDetails(environment, validated.value))
        : validated;
};
const admittedTimeout = (id, environment, fallback) => {
    const parsed = launchAnalysisSetting(id, environment);
    return parsed.ok && parsed.value.value !== null
        ? parsed.value.value
        : fallback;
};
const registrationTimeoutInputs = (environment) => {
    const decompile = launchAnalysisSetting("ghidra.decompile_timeout_seconds", environment);
    const jeb = launchAnalysisSetting("jeb.mcp_timeout_ms", environment);
    return {
        ghidraStartupTimeoutMs: admittedTimeout("ghidra.startup_timeout_ms", environment, DEFAULT_GHIDRA_STARTUP_TIMEOUT_MS),
        hopperStartupTimeoutMs: admittedTimeout("hopper.startup_timeout_ms", environment, DEFAULT_HOPPER_STARTUP_TIMEOUT_MS),
        ...(decompile.ok &&
            decompile.value.source === "setting" &&
            decompile.value.value !== null
            ? { ghidraDecompileTimeoutMs: decompile.value.value * 1000 }
            : {}),
        ...(jeb.ok &&
            jeb.value.source === "setting" &&
            jeb.value.value !== null &&
            environment.REA_JEB_MCP_TIMEOUT_MS !== undefined
            ? { jebMcpTimeoutMs: jeb.value.value }
            : {}),
    };
};
const environmentDetails = (environment, { configuration, runtimeEnvironment, unresolvedSettings, }) => ({
    values: Object.fromEntries(Object.entries(environment).sort(([left], [right]) => compareUnicodeCodePoints(left, right))),
    runtimeEnvironment,
    unresolvedSettings,
    timeoutInputs: [...unresolvedSettings].some((setting) => TIMEOUT_INPUT_SETTINGS.has(setting))
        ? undefined
        : {
            analysisProvider: configuration.REA_ANALYSIS_PROVIDER,
            ...registrationTimeoutInputs(runtimeEnvironment),
        },
});
const validatedBudget = async (details, resolveProviderRequestBudget) => {
    const providerBudget = await resolveProviderRequestBudget(details.timeoutInputs.analysisProvider, details.runtimeEnvironment);
    if (!providerBudget.ok)
        return providerBudget;
    return ok({
        ...details,
        timeoutInputs: {
            ...details.timeoutInputs,
            ...(providerBudget.value === undefined
                ? {}
                : { providerRequestTimeoutMs: providerBudget.value }),
        },
    });
};
