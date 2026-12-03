import { countValues } from "../valueCounts.js";
import { compareAsciiStrings } from "../canonicalOrdering.js";
/** Counts in canonical key order; a null origin sorts first. */
export const sortedCountEntries = (counts) => [...counts].sort(([left], [right]) => left === right
    ? 0
    : left === null
        ? -1
        : right === null
            ? 1
            : compareAsciiStrings(left, right));
/** Named counts in first-observed order. */
export const namedCounts = (names) => Array.from(countValues(names), ([name, count]) => ({ name, count }));
