import { analysisSettingDefinition } from "./analysisSettingDefinitions.js";
import { currentAnalysisRefusalSpelling } from "./analysisRefusalSpelling.js";
import { fixedAllowanceRemediation, } from "./fixedAllowanceRemediation.js";
const fieldName = (field) => field.map(String).join(".");
const UNCHANGED = "Repeating the unchanged request is not expected to succeed.";
const budgetControl = (budget) => "control_kind" in budget
    ? budget.parameter
    : (budget.parameter ?? budget.setting);
const adjustableBudgetFacts = (operation, budget) => ({
    kind: "adjustable_budget",
    operation,
    control: budgetControl(budget),
    ...("control_kind" in budget
        ? {}
        : {
            setting: budget.setting,
            ...(budget.source === undefined ? {} : { source: budget.source }),
        }),
    effective_value: budget.effective_value,
    unit: budget.unit,
    range: { minimum: budget.minimum, maximum: budget.maximum },
    ...("default_value" in budget ? { default_value: budget.default_value } : {}),
    ...(budget.required_value === undefined
        ? {}
        : { required_value: budget.required_value }),
});
/**
 * The ways to raise a registered setting for the caller's lifetime: the
 * runtime override for a continuing caller, else the environment seed a new
 * invocation or REA start reads. `alone` is the recovery when it is the only
 * route; `after` follows a per-call step. Undefined when a one-invocation
 * caller has no environment seed to set.
 */
const settingRoute = (setting, callerLifetime) => {
    const { environment, updateMode } = analysisSettingDefinition(setting);
    if (callerLifetime === "invocation")
        return environment === undefined
            ? undefined
            : {
                alone: `Set ${environment} for the next invocation`,
                after: `To raise it for later invocations, set ${environment} in the environment that starts them.`,
            };
    if (updateMode === "runtime")
        return {
            alone: `Raise ${setting} with update_analysis_settings`,
            after: `To raise it for this session, set ${setting} with update_analysis_settings.`,
        };
    const seed = environment ?? setting;
    return {
        alone: `Set ${seed} in the environment that starts REA, then restart REA`,
        after: `To raise it for later calls, set ${seed} in the environment that starts REA, then restart REA.`,
    };
};
/** A budget quantity as prose; a count needs no unit word. */
const quantity = (value, unit) => (unit === "count" ? String(value) : `${String(value)} ${unit}`);
/**
 * The recovery of an adjustable budget, from its refusal facts alone, in the
 * delivering adapter's spelling. A per-call control gets the next-call step;
 * one a registered setting backs also gets the setting route for the caller's
 * lifetime, for repeated work.
 */
const adjustableBudgetRemediation = (facts, projectedLifetime) => {
    const spelling = currentAnalysisRefusalSpelling();
    const callerLifetime = spelling.callerLifetime ?? projectedLifetime;
    const { operation, control, setting, source, unit, range: { minimum, maximum }, effective_value: value, required_value: required, } = facts;
    const range = quantity(`${String(minimum)}..${String(maximum)}`, unit);
    const effective = value === null
        ? `The effective ${control} value is unknown`
        : `${operation} reached its ${control} budget of ${quantity(value, unit)}${source === undefined ? "" : ` (source ${source})`}`;
    if (value !== null && value >= maximum)
        return `${effective}. ${control} is already at its maximum (${range}); narrow the request or select a smaller input. ${UNCHANGED}`;
    if (required !== undefined && required > maximum)
        return `${effective}. The request requires ${quantity(required, unit)}, above the ${control} maximum (${range}); narrow the request or select a smaller input. ${UNCHANGED}`;
    const atLeast = required === undefined ? "" : `at least ${quantity(required, unit)}; `;
    const bounds = `(${atLeast}range ${range}), then retry.`;
    const route = setting === undefined ? undefined : settingRoute(setting, callerLifetime);
    if (setting !== undefined && control === setting)
        return `${effective}. ${route?.alone ?? `Set ${setting} for the next invocation`} ${bounds}`;
    const perCall = `${effective}. Pass a larger ${spelling.control(control, operation)} on ${spelling.call(operation)} ${bounds}`;
    return route === undefined ? perCall : `${perCall} ${route.after}`;
};
/**
 * The one recovery for a typed refusal. Total over every variant: adding a
 * variant fails compilation here until it has its own recovery.
 */
export const analysisRefusalRemediation = (refusal, callerLifetime = "continuing") => {
    switch (refusal.kind) {
        case "fixed_ceiling": {
            const { ceiling } = refusal;
            const base = fixedAllowanceRemediation(ceiling.name, ceiling.kind);
            const value = ceiling.limit === undefined || ceiling.unit === undefined
                ? ""
                : ` The allowance is ${String(ceiling.limit)} ${ceiling.unit}; this release has no runtime override.`;
            return ceiling.narrowing === undefined
                ? `${base}${value}`
                : `${base}${value} ${ceiling.narrowing}`;
        }
        case "adjustable_budget":
            return adjustableBudgetRemediation(adjustableBudgetFacts(refusal.operation, refusal.budget), callerLifetime);
        case "ambiguous_selector": {
            const { field, candidates } = refusal.selector;
            return `Set ${fieldName(field)} to exactly one of the ${String(candidates.length)} candidates in details.refusal.candidates, then retry ${refusal.operation}. ${UNCHANGED}`;
        }
    }
};
/** Outcome sentence for a refusal whose producer authored none. */
export const analysisRefusalMessage = (refusal) => refusal.kind === "ambiguous_selector"
    ? `${fieldName(refusal.selector.field)} matches ${String(refusal.selector.candidates.length)} candidates; ${refusal.operation} needs exactly one.`
    : undefined;
/** Machine-readable refusal facts projected under `details.refusal`. */
export const analysisRefusalDetails = (refusal) => {
    switch (refusal.kind) {
        case "fixed_ceiling": {
            const { ceiling } = refusal;
            return {
                kind: refusal.kind,
                operation: refusal.operation,
                allowance: ceiling.name,
                allowance_kind: ceiling.kind,
                ...(ceiling.limit === undefined ? {} : { limit: ceiling.limit }),
                ...(ceiling.unit === undefined ? {} : { unit: ceiling.unit }),
                ...(ceiling.narrowing === undefined
                    ? {}
                    : { narrowing: ceiling.narrowing }),
            };
        }
        case "adjustable_budget":
            return adjustableBudgetFacts(refusal.operation, refusal.budget);
        case "ambiguous_selector":
            return {
                kind: refusal.kind,
                operation: refusal.operation,
                field: [...refusal.selector.field],
                candidates: [...refusal.selector.candidates],
            };
    }
};
