import { invalidAnalysisView } from "./analysisViewErrors.js";
import { ok } from "../result.js";
import { z } from "zod";
import { pageViewCoverage, } from "./analysisViewCoverage.js";
/** Exact text pages use UTF-16 code-unit offsets without splitting surrogate pairs. */
export const analysisTextPageItemSchema = z.strictObject({
    text: z.string(),
    unit: z.literal("utf16-code-units"),
});
/** Slice text by UTF-16 code units without losing a partial Unicode character. */
export const analysisTextPage = (body, offset, limit, label = "Pseudocode") => {
    const start = Math.min(offset, body.length);
    const high = (n) => n >= 0xd800 && n <= 0xdbff;
    const low = (n) => n >= 0xdc00 && n <= 0xdfff;
    if (start > 0 &&
        start < body.length &&
        high(body.charCodeAt(start - 1)) &&
        low(body.charCodeAt(start)))
        return invalidAnalysisView(`${label} offset splits a UTF-16 surrogate pair.`);
    let end = Math.min(start + limit, body.length);
    if (end > start &&
        end < body.length &&
        high(body.charCodeAt(end - 1)) &&
        low(body.charCodeAt(end)))
        end--;
    if (end === start && start < body.length)
        return invalidAnalysisView(`Increase ${label.toLowerCase()} limit to include the next complete Unicode character.`);
    return ok({
        item: { text: body.slice(start, end), unit: "utf16-code-units" },
        coverage: pageViewCoverage(start, end - start, body.length),
    });
};
