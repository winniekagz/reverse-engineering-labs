const readStringCode = (value) => {
    if (!("code" in value))
        return undefined;
    const code = value.code;
    return typeof code === "string" ? code : undefined;
};
/** Read the string code reported by a caught object, including a plain object. */
export const reportedSystemCode = (cause) => typeof cause === "object" && cause !== null
    ? readStringCode(cause)
    : undefined;
/** Read a system code only when the caller caught an Error. */
export const systemCodeFromError = (cause) => cause instanceof Error ? readStringCode(cause) : undefined;
