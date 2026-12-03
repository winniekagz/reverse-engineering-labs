import { addressCoordinate, } from "../../domain/native/addressCoordinate.js";
import { nativeAddressCoordinateInputSchema } from "../../domain/native/nativeAddress.js";
import { err, ok } from "../../domain/result.js";
import { compareUnicodeCodePoints } from "../../domain/unicodeCodePointOrder.js";
import { decompileInputError } from "./inputError.js";
/** Reject address bounds that cannot be compared inside one address space. */
export const validateDecompileBounds = (input) => {
    const start = parseBound(input.address_start, "address_start");
    if (!start.ok)
        return start;
    const end = parseBound(input.address_end, "address_end");
    if (!end.ok)
        return end;
    if (start.value !== null &&
        end.value !== null &&
        start.value.space !== end.value.space)
        return err(decompileInputError("address_end", "Address bounds must use the same address space."));
    if (start.value !== null &&
        end.value !== null &&
        end.value.offset < start.value.offset)
        return err(decompileInputError("address_end", "Address end is before address start."));
    return ok({ start: start.value, end: end.value });
};
/** Filter and stably order unique inventory rows. Duplicate addresses collapse. */
export const selectProcedures = (rows, input, bounds) => {
    const seen = new Set();
    const selected = new Map();
    let collapsedDuplicates = false;
    for (const row of rows) {
        if (seen.has(row.address))
            collapsedDuplicates = true;
        seen.add(row.address);
        // Every observed label participates in caller filtering before one output
        // is chosen for the address. An earlier non-match cannot hide an alias.
        if (!selected.has(row.address) && matches(row, input, bounds))
            selected.set(row.address, row);
    }
    const procedures = sortByProcedureAddress([...selected.values()], compareProcedureTie);
    return {
        procedures,
        excluded: seen.size - procedures.length,
        collapsedDuplicates,
    };
};
const parseBound = (value, path) => {
    if (value === undefined)
        return ok(null);
    const coordinate = nativeAddressCoordinateInputSchema.safeParse(value);
    return !coordinate.success
        ? err(decompileInputError(path, "Address bounds must be 0xoffset or space:0xoffset."))
        : ok(coordinate.data);
};
const matches = (procedure, input, bounds) => matchesName(procedure.name, input.name) &&
    matchesNamespace(procedure.name, input.namespace) &&
    matchesAddress(procedure.address, bounds);
const matchesName = (name, filter) => filter === undefined || (name !== null && name.includes(filter));
const matchesNamespace = (name, filter) => filter === undefined || (name !== null && name.startsWith(filter));
const matchesAddress = (address, bounds) => {
    if (bounds.start === null && bounds.end === null)
        return true;
    const coordinate = addressCoordinate(address);
    if (coordinate === null)
        return false;
    if (bounds.start !== null &&
        (coordinate.space !== bounds.start.space ||
            coordinate.offset < bounds.start.offset))
        return false;
    return (bounds.end === null ||
        (coordinate.space === bounds.end.space &&
            coordinate.offset <= bounds.end.offset));
};
const compareProcedureTie = (left, right) => {
    const byName = compareUnicodeCodePoints(left.name ?? "", right.name ?? "");
    return byName === 0
        ? compareUnicodeCodePoints(left.address, right.address)
        : byName;
};
/** Precompute address coordinates once before sorting, falling back on unparsed strings. */
export const sortByProcedureAddress = (items, tieBreak) => items
    .map((item) => ({
    item,
    coordinate: addressCoordinate(item.address),
}))
    .sort((left, right) => {
    const byAddress = compareParsedProcedureAddresses(left.item.address, left.coordinate, right.item.address, right.coordinate);
    return byAddress !== 0 || tieBreak === undefined
        ? byAddress
        : tieBreak(left.item, right.item);
})
    .map(({ item }) => item);
const compareParsedProcedureAddresses = (leftAddress, leftCoordinate, rightAddress, rightCoordinate) => {
    if (leftCoordinate === null || rightCoordinate === null) {
        if (leftCoordinate === null && rightCoordinate === null)
            return compareUnicodeCodePoints(leftAddress, rightAddress);
        return leftCoordinate === null ? 1 : -1;
    }
    const space = compareUnicodeCodePoints(leftCoordinate.space ?? "", rightCoordinate.space ?? "");
    if (space !== 0)
        return space;
    if (leftCoordinate.offset < rightCoordinate.offset)
        return -1;
    if (leftCoordinate.offset > rightCoordinate.offset)
        return 1;
    return 0;
};
