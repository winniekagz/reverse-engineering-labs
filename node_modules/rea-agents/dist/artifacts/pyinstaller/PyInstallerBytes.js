import { err, ok } from "../../domain/result.js";
import { ArtifactReaderFailure, abortIfNeeded } from "../../resources/index.js";
import { pyInstallerFailure, } from "./PyInstallerFailure.js";
/** Fill one already-budgeted format range; only zero bytes establish EOF. */
export const readPyInstallerBytes = async (handle, input) => {
    abortIfNeeded(input.signal);
    if (!Number.isSafeInteger(input.position) ||
        !Number.isSafeInteger(input.length) ||
        input.position < 0 ||
        input.length < 0 ||
        !Number.isSafeInteger(input.position + input.length))
        return err(pyInstallerFailure("malformed", `${input.label} has an invalid source range`));
    const bytes = Buffer.alloc(input.length);
    let offset = 0;
    while (offset < bytes.length) {
        abortIfNeeded(input.signal);
        let count;
        try {
            const read = await handle.read(bytes, offset, bytes.length - offset, input.position + offset);
            count = read.bytesRead;
        }
        catch (cause) {
            throw new ArtifactReaderFailure("io", `${input.label} could not be read`, { cause });
        }
        abortIfNeeded(input.signal);
        if (count === 0) {
            if (input.measuredEnd !== undefined &&
                input.position + input.length <= input.measuredEnd)
                throw new ArtifactReaderFailure("integrity", `${input.label} ended before the measured file size`, { integrityCheck: "read-coverage" });
            return err(pyInstallerFailure("truncated", `${input.label} is truncated`));
        }
        offset += count;
    }
    return ok(bytes);
};
