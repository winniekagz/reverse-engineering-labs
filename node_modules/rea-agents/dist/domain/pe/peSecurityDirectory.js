export const WIN_CERTIFICATE_HEADER_BYTES = 8;
export const WIN_CERTIFICATE_ALIGNMENT = 8;
/** Why IMAGE_DIRECTORY_ENTRY_SECURITY cannot name a certificate table. */
export const PE_SECURITY_DIRECTORY_DEFECTS = {
    "empty-or-in-headers": "PE certificate table offset overlaps headers or has zero size.",
    unaligned: "PE certificate table offset must be aligned to eight bytes.",
    "invalid-size": "PE certificate table size must fit a WIN_CERTIFICATE header and be a multiple of eight bytes.",
    "outside-artifact": "PE certificate table range leaves the artifact.",
};
/**
 * Directory-level checks every certificate table consumer shares. A missing
 * entry, or both fields zero, is absent. Entry contents are not decoded.
 */
export const admitPeSecurityDirectory = (directory, headerSize, fileSize) => {
    if (directory === undefined ||
        (directory.address === 0 && directory.size === 0))
        return { status: "absent" };
    const { address: offset, size } = directory;
    const malformed = (defect) => ({
        status: "malformed",
        defect,
        offset,
        size,
    });
    if (size === 0 || offset < headerSize)
        return malformed("empty-or-in-headers");
    if (offset % WIN_CERTIFICATE_ALIGNMENT !== 0)
        return malformed("unaligned");
    if (!Number.isSafeInteger(offset) ||
        !Number.isSafeInteger(size) ||
        offset < 0 ||
        size < 0 ||
        offset > fileSize - size)
        return malformed("outside-artifact");
    if (size < WIN_CERTIFICATE_HEADER_BYTES ||
        size % WIN_CERTIFICATE_ALIGNMENT !== 0)
        return malformed("invalid-size");
    return { status: "table", offset, size };
};
