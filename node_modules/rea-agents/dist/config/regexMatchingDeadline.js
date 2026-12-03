import { defaultedNumberSettingParser } from "./optionalSetting.js";
import { DEFAULT_REGEX_MATCHING_DEADLINE_MS, MAX_NODE_TIMER_DELAY_MS, } from "../domain/analysisResourceLimits.js";
import { positiveDecimalIntegerSchema } from "./positiveDecimalInteger.js";
import { currentAnalysisSettingOverride } from "../domain/analysisOperationSnapshot.js";
export const REGEX_MATCHING_DEADLINE_SETTING = "REA_REGEX_MATCHING_DEADLINE_MS";
export const DEFAULT_REGEX_MATCHING_DEADLINE = {
    deadlineMs: DEFAULT_REGEX_MATCHING_DEADLINE_MS,
    source: "default",
};
const regexMatchingDeadlineConstraint = `${REGEX_MATCHING_DEADLINE_SETTING} must be a positive decimal integer from 1 to ${String(MAX_NODE_TIMER_DELAY_MS)} ms; the default is ${String(DEFAULT_REGEX_MATCHING_DEADLINE_MS)} ms. Node schedules a delay above that maximum as 1 ms, so a larger value is refused.`;
/** Optional decimal millisecond count for the supervised regex matching deadline. */
export const regexMatchingDeadlineMsSchema = positiveDecimalIntegerSchema(1, MAX_NODE_TIMER_DELAY_MS, regexMatchingDeadlineConstraint);
/** Resolve the effective deadline from one environment value. */
export const parseRegexMatchingDeadline = defaultedNumberSettingParser(REGEX_MATCHING_DEADLINE_SETTING, regexMatchingDeadlineMsSchema, regexMatchingDeadlineConstraint, DEFAULT_REGEX_MATCHING_DEADLINE, (deadlineMs) => ({ deadlineMs, source: "setting" }));
/**
 * Resolve the deadline from a composition root's selected environment. An
 * invalid setting is refused, not ignored. Callers that already resolved it
 * at startup pass that value through instead of reading the environment again.
 */
export const resolveRegexMatchingDeadline = (environment) => {
    const override = currentAnalysisSettingOverride("regex.matching_deadline_ms");
    if (override !== undefined)
        return { deadlineMs: override, source: "runtime" };
    const parsed = parseRegexMatchingDeadline(environment[REGEX_MATCHING_DEADLINE_SETTING]);
    if (!parsed.ok)
        throw parsed.error;
    return parsed.value;
};
const regexMatchingDeadlineFacts = (deadline) => `The effective ${REGEX_MATCHING_DEADLINE_SETTING} value is ${String(deadline.deadlineMs)} ms (source ${deadline.source}; default ${String(DEFAULT_REGEX_MATCHING_DEADLINE_MS)} ms, floor 1 ms, maximum ${String(MAX_NODE_TIMER_DELAY_MS)} ms).`;
/** Recovery after this REA process has exited. The next invocation reads the launch seed. */
export const regexMatchingDeadlineRecovery = (deadline) => [
    regexMatchingDeadlineFacts(deadline),
    `Set ${REGEX_MATCHING_DEADLINE_SETTING} in the environment that starts the next REA invocation. It must be a positive decimal integer from 1 to ${String(MAX_NODE_TIMER_DELAY_MS)}.`,
    "The worker old-generation heap does not raise this deadline.",
].join(" ");
/** Recovery while the same REA session can still call update_analysis_settings. */
export const regexMatchingDeadlineContinuingRecovery = (deadline) => [
    regexMatchingDeadlineFacts(deadline),
    `Call update_analysis_settings with setting regex.matching_deadline_ms. It applies to the next match in this session. The launch seed remains ${REGEX_MATCHING_DEADLINE_SETTING}.`,
    "The worker old-generation heap does not raise this deadline.",
].join(" ");
