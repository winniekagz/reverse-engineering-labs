import { z } from "zod";
/** The integer schema of a per-call budget, defaulting when omitted. */
export const parameterBudgetSchema = (budget) => z
    .number()
    .int()
    .min(budget.minimum)
    .max(budget.maximum)
    .default(budget.default_value);
/**
 * The per-call control that stopped an operation, named by its contract
 * field; each adapter names the option that sets it.
 */
export const parameterBudgetLimit = (parameter, budget, effectiveValue) => ({
    control_kind: "parameter",
    parameter,
    effective_value: effectiveValue,
    unit: budget.unit,
    minimum: budget.minimum,
    maximum: budget.maximum,
    default_value: budget.default_value,
    applies_at: "next_call",
});
/** Bind a reader's parameter names to the bounds its input schema uses. */
export const parameterBudgetLimitFor = (budgets) => (parameter, effectiveValue) => parameterBudgetLimit(parameter, budgets[parameter], effectiveValue);
