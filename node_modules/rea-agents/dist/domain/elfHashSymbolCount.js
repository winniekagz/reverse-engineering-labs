import { err, ok } from "./result.js";
const CHECKPOINT_STEPS = 4096;
const malformed = (message) => err({ kind: "malformed", message });
const overBudget = (label, count, lowerBound) => err({
    kind: "budget",
    label,
    count,
    ...(lowerBound === true ? { lowerBound: true } : {}),
});
const EM_S390 = 22;
const EM_ALPHA = 0x9026;
const EM_S390_OLD = 0xa390;
/** binutils and glibc store 64-bit Alpha and s390x DT_HASH entries in eight bytes. */
export const elfHashEntryLayout = ({ machine, bits, little, }) => ({
    bytes: bits === 64 &&
        (machine === EM_S390 || machine === EM_ALPHA || machine === EM_S390_OLD)
        ? 8
        : 4,
    little,
});
/** DT_HASH's nchain is the dynamic symbol count; the whole table must be readable. */
export function* readElfHashSymbolCountSteps(maximum = Number.POSITIVE_INFINITY, entry = { bytes: 4, little: true }) {
    function* header(index) {
        const at = index * entry.bytes;
        if (entry.bytes === 4) {
            const word = yield at;
            return word.ok
                ? ok(word.value)
                : malformed(`DT_HASH header ${word.error}`);
        }
        const low = yield at + (entry.little ? 0 : 4);
        if (!low.ok)
            return malformed(`DT_HASH header ${low.error}`);
        const high = yield at + (entry.little ? 4 : 0);
        if (!high.ok)
            return malformed(`DT_HASH header ${high.error}`);
        return high.value === 0
            ? ok(low.value)
            : malformed("DT_HASH header entry exceeds 32 bits");
    }
    const buckets = yield* header(0);
    if (!buckets.ok)
        return buckets;
    const count = yield* header(1);
    if (!count.ok)
        return count;
    if (count.value > maximum)
        return overBudget("DT_HASH symbol table", count.value);
    const end = yield entry.bytes * (2 + buckets.value + count.value) - 4;
    return end.ok ? ok(count.value) : malformed(`DT_HASH table ${end.error}`);
}
export const readElfHashSymbolCount = (read, maximum = Number.POSITIVE_INFINITY, entry) => {
    const steps = readElfHashSymbolCountSteps(maximum, entry);
    let next = steps.next();
    while (!next.done)
        next = steps.next(read(next.value));
    return next.value;
};
/**
 * DT_GNU_HASH records the first hashed index and bounded buckets and chains.
 * The count is the end of the last chain, with no payload-to-EOF walk.
 * Empty buckets leave the count indeterminate: unhashed imports can extend
 * beyond symoffset. Return null rather than treating symoffset as exact.
 */
export function* readElfGnuHashSymbolCountSteps(wordBytes, maximum = Number.POSITIVE_INFINITY) {
    const header = [];
    for (const offset of [0, 4, 8, 12]) {
        const word = yield offset;
        if (!word.ok)
            return malformed(`DT_GNU_HASH header ${word.error}`);
        header.push(word.value);
    }
    const [buckets = 0, firstSymbol = 0, bloomWords = 0] = header;
    if (buckets > maximum)
        return overBudget("DT_GNU_HASH bucket table", buckets);
    if (bloomWords > maximum)
        return overBudget("DT_GNU_HASH bloom filter", bloomWords);
    if (firstSymbol > maximum)
        return overBudget("DT_GNU_HASH symbol index", firstSymbol);
    if (buckets === 0 || bloomWords === 0)
        return malformed("DT_GNU_HASH buckets are malformed");
    const bucketsAt = 16 + bloomWords * wordBytes;
    const prefixBytes = bucketsAt + buckets * 4;
    const lastBucket = yield prefixBytes - 4;
    if (!lastBucket.ok)
        return malformed(`DT_GNU_HASH buckets ${lastBucket.error}`);
    let last = 0;
    for (let index = 0; index < buckets; index += 1) {
        if (index % CHECKPOINT_STEPS === 0)
            yield;
        const value = yield bucketsAt + index * 4;
        if (!value.ok)
            return malformed(`DT_GNU_HASH buckets ${value.error}`);
        if (value.value !== 0 && value.value < firstSymbol)
            return malformed("DT_GNU_HASH bucket precedes its first symbol");
        last = Math.max(last, value.value);
    }
    if (last === 0)
        return ok(null);
    for (let index = last;; index += 1) {
        if (index + 1 > maximum)
            return overBudget("DT_GNU_HASH symbol table", index + 1, true);
        if ((index - last) % CHECKPOINT_STEPS === 0)
            yield;
        const chain = yield prefixBytes + (index - firstSymbol) * 4;
        if (!chain.ok)
            return malformed(`DT_GNU_HASH chain ${chain.error}`);
        if ((chain.value & 1) !== 0)
            return ok(index + 1);
    }
}
/** Drive the shared hash walk over synchronous words and expose its checkpoints. */
export function* readElfGnuHashSymbolCount(read, wordBytes, maximum = Number.POSITIVE_INFINITY) {
    const steps = readElfGnuHashSymbolCountSteps(wordBytes, maximum);
    const checkpoint = ok(0);
    let next = steps.next();
    while (!next.done) {
        if (next.value === undefined) {
            yield;
            next = steps.next(checkpoint);
        }
        else
            next = steps.next(read(next.value));
    }
    return next.value;
}
