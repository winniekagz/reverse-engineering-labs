/** Observe one ELF string-table entry without treating a bounded missing NUL as absence. */
export const observeElfStringTableEntry = (table, offset, maximumBytes) => {
    if (offset < 0)
        return { state: "outside", bytes: null, examinedBytes: 0, contentBytes: 0 };
    return observeElfStringTableWindow(table.subarray(offset, offset + maximumBytes), table.length - offset);
};
/** Observe a prefix of the bytes remaining at one admitted string offset. */
export const observeElfStringTableWindow = (window, remaining) => {
    if (remaining <= 0)
        return { state: "outside", bytes: null, examinedBytes: 0, contentBytes: 0 };
    const end = window.indexOf(0);
    if (end < 0)
        return {
            state: "truncated",
            bytes: null,
            scanLimited: window.length < remaining,
            examinedBytes: window.length,
            contentBytes: window.length,
        };
    return {
        state: "terminated",
        bytes: window.subarray(0, end),
        examinedBytes: end + 1,
        contentBytes: end,
    };
};
export function elfStringTableText(observed) {
    return observed.bytes?.toString("latin1") ?? null;
}
