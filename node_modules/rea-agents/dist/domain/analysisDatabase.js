/** Recognize packed IDA .idb ("IDA1") and .i64 ("IDA2") signatures, not database validity. */
export const hasIdaDatabaseSignature = (bytes) => bytes.length >= 4 &&
    bytes[0] === 0x49 &&
    bytes[1] === 0x44 &&
    bytes[2] === 0x41 &&
    (bytes[3] === 0x31 || bytes[3] === 0x32);
