import { malformedInput } from "../parseFailure.js";
/** The bytes violate the PE structure this parser admits. */
export const peFailure = (message) => {
    throw malformedInput("pe", message);
};
export const requirePeExtent = (fileSize, offset, length) => {
    if (!Number.isSafeInteger(offset) ||
        !Number.isSafeInteger(length) ||
        offset < 0 ||
        length < 0 ||
        offset > fileSize - length)
        peFailure(`PE range ${String(offset)} + ${String(length)} leaves the artifact.`);
};
