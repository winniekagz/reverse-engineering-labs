import { ParseFailureError } from "../domain/parseFailure.js";
/** Distinguish corrupt ar/tar bytes from layouts this reader does not decode. */
export class DebPackageFormatFailure extends ParseFailureError {
    partial;
    constructor(kind, message, partial, options) {
        super(kind === "unsupported"
            ? { kind, format: "deb", detail: message, undecodedContent: true }
            : { kind, format: "deb", detail: message }, options);
        this.partial = partial;
        this.name = "DebPackageFormatFailure";
    }
}
/** Resource boundary exceeded while inventorying members or expanding a tar. */
export class DebPackageCapacityFailure extends ParseFailureError {
    resource;
    maximum;
    partial;
    constructor(resource, maximum, message, partial, options) {
        super({
            kind: "limit",
            format: "deb",
            detail: message,
            limit: { name: resource, maximum },
        }, options);
        this.resource = resource;
        this.maximum = maximum;
        this.partial = partial;
        this.name = "DebPackageCapacityFailure";
    }
}
/**
 * Fixed allowances the reader applies to report-amplifying structures. They
 * are not request budgets: no inspect_deb_package option raises them.
 */
export const DEB_PACKAGE_FIXED_ALLOWANCES = {
    ar_member_name_bytes: "The ar member name allowance",
    tar_extension_headers: "The tar extension header allowance",
    relationship_alternatives: "The control relationship alternatives allowance",
    zstd_window_bytes: "The Zstandard decoder window allowance",
    xz_dictionary_bytes: "The XZ LZMA2 dictionary allowance",
};
/** A fixed reader allowance stopped inspection; the input is not shown to be invalid. */
export class DebPackageAllowanceFailure extends ParseFailureError {
    allowance;
    maximum;
    partial;
    constructor(allowance, maximum, message, partial, options) {
        super({
            kind: "limit",
            format: "deb",
            detail: message,
            limit: { name: allowance, maximum },
        }, options);
        this.allowance = allowance;
        this.maximum = maximum;
        this.partial = partial;
        this.name = "DebPackageAllowanceFailure";
    }
}
