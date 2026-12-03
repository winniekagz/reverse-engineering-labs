import { err, ok } from "./result.js";
import { readUint32At } from "./binaryContainer.js";
export const ELF_SHN_XINDEX = 0xffff;
/** Index the SHT_SYMTAB_SHNDX links once, preserving ambiguous declarations. */
export class ElfSymbolSectionIndexTables {
    #tables = new Map();
    constructor(sections) {
        for (const section of sections) {
            if (section.type !== 18)
                continue;
            this.#tables.set(section.link, this.#tables.has(section.link) ? null : section);
        }
    }
    /** A companion has one 32-bit entry for every symbol, including symbol zero. */
    tableFor(symbolTable, symbolCount) {
        const section = this.#tables.get(symbolTable);
        if (section === undefined || section === null)
            return err({
                kind: "malformed",
                message: section === null
                    ? "multiple extended symbol section-index tables link to the symbol table"
                    : "extended symbol section-index table is unavailable",
            });
        if (section.compressed)
            return err({
                kind: "unsupported",
                message: "extended symbol section-index table is compressed",
            });
        if (!section.file_backed ||
            section.entry_size !== 4n ||
            section.size !== symbolCount * 4n)
            return err({
                kind: "malformed",
                message: "extended symbol section-index table has an invalid extent",
            });
        return ok(section);
    }
}
const UNDEFINED_SECTION = Object.freeze({
    kind: "undefined",
});
const ABSOLUTE_SECTION = Object.freeze({ kind: "absolute" });
const COMMON_SECTION = Object.freeze({ kind: "common" });
const UNDEFINED_RESULT = Object.freeze(ok(UNDEFINED_SECTION));
const ABSOLUTE_RESULT = Object.freeze(ok(ABSOLUTE_SECTION));
const COMMON_RESULT = Object.freeze(ok(COMMON_SECTION));
const EXTENDED_UNAVAILABLE_ERR = Object.freeze(err({
    kind: "malformed",
    message: "extended symbol section-index table is unavailable",
}));
const EXTENDED_TRUNCATED_ERR = Object.freeze(err({
    kind: "malformed",
    message: "extended symbol section-index entry is truncated",
}));
const EXTENDED_INVALID_ERR = Object.freeze(err({
    kind: "malformed",
    message: "extended symbol section index does not name an existing section",
}));
const INVALID_SECTION_ERR = Object.freeze(err({
    kind: "malformed",
    message: "symbol section index does not name an existing section",
}));
/** Resolve SHN_XINDEX to an actual section, not a reserved 16-bit sentinel. */
const readElfExtendedSymbolSectionIndex = (bytes, symbolIndex, sectionCount, little) => {
    const offset = symbolIndex * 4;
    if (!Number.isSafeInteger(symbolIndex) ||
        symbolIndex < 0 ||
        !Number.isSafeInteger(offset) ||
        offset > bytes.byteLength - 4)
        return EXTENDED_TRUNCATED_ERR;
    const index = readUint32At(bytes, offset, little);
    if (index === 0 || index >= sectionCount)
        return EXTENDED_INVALID_ERR;
    return ok({ kind: "section", index });
};
/** Preserve special indices separately from actual (possibly equally numbered) sections. */
export const readElfSymbolSectionReference = (rawIndex, symbolIndex, sectionCount, little, extended) => {
    if (rawIndex === 0)
        return UNDEFINED_RESULT;
    if (rawIndex === 0xfff1)
        return ABSOLUTE_RESULT;
    if (rawIndex === 0xfff2)
        return COMMON_RESULT;
    if (rawIndex === ELF_SHN_XINDEX) {
        if (extended === undefined)
            return EXTENDED_UNAVAILABLE_ERR;
        return readElfExtendedSymbolSectionIndex(extended, symbolIndex, sectionCount, little);
    }
    if (rawIndex >= 0xff00)
        return ok({ kind: "reserved", index: rawIndex });
    if (rawIndex >= sectionCount)
        return INVALID_SECTION_ERR;
    return ok({ kind: "section", index: rawIndex });
};
