import { launchAnalysisSetting } from "./analysisSettings.js";
import { currentAnalysisSettingOverride } from "../domain/analysisOperationSnapshot.js";
import { analysisSettingLimit } from "../domain/analysisSettingDefinitions.js";
import { err, ok } from "../domain/result.js";
/** Registered setting for the shared bounded-producer output budget. */
export const PRODUCER_OUTPUT_BYTES_SETTING = "producer.output_bytes";
const clamp = (value, ceiling) => ceiling === undefined ? value : Math.min(value, ceiling.maximum);
/**
 * The caller's `producer_limits.output_bytes`, then the runtime override, then
 * the launch seed, then the built-in default. An invalid seed is refused; it
 * is not replaced by the default. With a ceiling, an unset setting keeps that
 * producer's default instead of the shared 4 MiB default.
 */
export const resolveProducerOutputBytes = (request, environment, ceiling) => {
    if (request !== undefined)
        return ok({ value: request, source: "request" });
    const override = currentAnalysisSettingOverride(PRODUCER_OUTPUT_BYTES_SETTING);
    if (override !== undefined)
        return ok({ value: clamp(override, ceiling), source: "runtime" });
    const launched = launchAnalysisSetting(PRODUCER_OUTPUT_BYTES_SETTING, environment);
    if (!launched.ok)
        return err(launched.error);
    // The definition has a numeric default, so the launch value is never null.
    const source = launched.value.source;
    if (ceiling !== undefined && source === "default")
        return ok({ value: ceiling.defaultValue, source: "default" });
    return ok({
        value: clamp(launched.value.value ?? 0, ceiling),
        source,
    });
};
/**
 * The setting-backed control a refusal at this budget reports. `maximum`
 * tightens the advertised range to a producer's own cap when that cap is
 * below the shared setting maximum.
 */
export const producerOutputBytesLimit = (budget, maximum) => {
    const limit = analysisSettingLimit(PRODUCER_OUTPUT_BYTES_SETTING, budget.value, budget.source);
    return maximum === undefined
        ? limit
        : { ...limit, maximum: Math.min(limit.maximum, maximum) };
};
