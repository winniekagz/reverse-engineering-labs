import { Uint8ArrayWriter } from "@zip.js/zip.js";
import { Budget } from "../domain/budget.js";
export const zipMemberSize = (value) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
export const isZipFileEntry = (entry) => !entry.directory && "getData" in entry;
/** Refuse expansion past the metadata budget before buffering more output. */
class BoundedUint8ArrayWriter extends Uint8ArrayWriter {
    exceeded;
    #budget;
    constructor(maximum, exceeded) {
        super();
        this.exceeded = exceeded;
        this.#budget = new Budget(maximum);
    }
    async init(size) {
        if (size !== undefined && size > this.#budget.maximum)
            throw this.exceeded(size);
        await super.init?.(size);
    }
    async writeUint8Array(array) {
        this.#budget.charge(array.length, () => this.exceeded(this.#budget.used + array.length));
        await super.writeUint8Array(array);
    }
}
/** Bound the declared and emitted bytes of one buffered member. */
export const readBoundedZipMember = (entry, signal, maximum, exceeded) => {
    const declared = zipMemberSize(entry.uncompressedSize);
    if (declared !== null && declared > maximum)
        throw exceeded(declared);
    return entry.getData(new BoundedUint8ArrayWriter(maximum, exceeded), {
        checkSignature: true,
        ...(signal === undefined ? {} : { signal }),
    });
};
