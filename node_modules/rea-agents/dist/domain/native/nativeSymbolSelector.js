import { compareUnicodeCodePoints } from "../unicodeCodePointOrder.js";
const QUALIFIER = "::";
/** Split `LIBRARY::name` at its first separator; C++ names may contain more. */
const libraryQualified = (value) => {
    const index = value.indexOf(QUALIFIER);
    return index <= 0 || index + QUALIFIER.length >= value.length
        ? undefined
        : {
            library: value.slice(0, index),
            name: value.slice(index + QUALIFIER.length),
        };
};
const select = (matches, match) => {
    const byAddress = new Map();
    for (const row of matches)
        if (!byAddress.has(row.address))
            byAddress.set(row.address, row.value);
    if (byAddress.size === 0)
        return undefined;
    const candidates = [...byAddress]
        .map(([address, name]) => ({ address, name }))
        .sort((left, right) => compareUnicodeCodePoints(left.address, right.address));
    return candidates.length === 1
        ? { status: "resolved", ...candidates[0], match }
        : { status: "ambiguous", match, candidates };
};
/**
 * Resolve one name selector against a provider's parsed name inventory. Every
 * name-taking native operation uses this owner, so one selector means the same
 * symbol in each. Import equivalence relies on the provider's `external`
 * symbol fact, never on name patterns: a provider that reports imports without
 * their library leaves a library-qualified selector unresolved, with the
 * same-named rows as candidates.
 */
export const selectNativeSymbol = (rows, selector) => {
    const exact = select(rows.filter((row) => row.value === selector), "exact_name");
    if (exact !== undefined)
        return exact;
    const qualified = libraryQualified(selector);
    const imported = select(rows.filter((row) => {
        if (row.symbol?.external !== true)
            return false;
        const reported = libraryQualified(row.value);
        if (reported === undefined)
            return false;
        return qualified === undefined
            ? reported.name === selector
            : reported.name === qualified.name &&
                reported.library.toUpperCase() === qualified.library.toUpperCase();
    }), "import_name");
    if (imported !== undefined)
        return imported;
    if (qualified === undefined)
        return { status: "unresolved", candidates: [] };
    const candidates = new Map();
    for (const row of rows)
        if (row.value === qualified.name && !candidates.has(row.address))
            candidates.set(row.address, row.value);
    return {
        status: "unresolved",
        candidates: [...candidates]
            .map(([address, name]) => ({ address, name }))
            .sort((left, right) => compareUnicodeCodePoints(left.address, right.address)),
    };
};
