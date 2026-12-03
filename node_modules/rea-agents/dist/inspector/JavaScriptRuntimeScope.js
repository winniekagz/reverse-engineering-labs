import { DEFAULT_ASAR_HEADER_ADMISSION, } from "../config/asarHeaderAdmission.js";
import { HOST_PLATFORM } from "../platform/HostPlatform.js";
import { pathToFileURL } from "node:url";
import { browserOriginSchema, sanitizeBrowserUrl, } from "../domain/browserObservation.js";
import { cancelledBy } from "../domain/analysisErrorCore.js";
import { isLosslessNodeDiscoveryPath } from "./nodeDiscoveryPath.js";
import { authorizedElectronFile, } from "../browser/ElectronFileScope.js";
/** Throw the operation's typed cancellation error whenever its signal is aborted. */
export const throwIfRuntimeObservationCancelled = (signal, operation = "observe_javascript_runtime") => {
    if (signal?.aborted === true)
        throw cancelledBy(operation, signal);
};
/**
 * Wire bucket for inspector script exclusions. The V8 observation schemas
 * fix the `unsupported_location` key, so every canonical denial reason maps
 * onto it; the reason itself stays available on the decision for logs and
 * limitations text.
 */
export const inspectorExclusionKey = (reason) => {
    // Every canonical denial collapses onto the fixed V8 wire bucket.
    void reason;
    return "unsupported_location";
};
/** Resolve a protocol location exposed by the explicitly selected Inspector endpoint. */
export const authorizeRuntimeLocation = async (value, signal, operation = "observe_javascript_runtime", asarHeaderAdmission = DEFAULT_ASAR_HEADER_ADMISSION, files) => {
    throwIfRuntimeObservationCancelled(signal, operation);
    if (URL.parse(value)?.protocol === "file:") {
        const filePath = await authorizedElectronFile(value, signal, operation, asarHeaderAdmission, files);
        throwIfRuntimeObservationCancelled(signal, operation);
        return filePath === undefined
            ? { allowed: false, reason: "not_approved" }
            : { allowed: true, location: { kind: "file", file_path: filePath } };
    }
    return projectReportedRuntimeUrl(value);
};
/** Project non-file Inspector URLs without filesystem access. */
export const projectReportedRuntimeUrl = (value) => {
    if (value.startsWith("node:") && value.length > 0)
        return {
            allowed: true,
            location: { kind: "builtin", specifier: value },
        };
    let url;
    try {
        url = new URL(value);
    }
    catch (cause) {
        // Non-URL input is outside the authorized runtime scope.
        void cause;
        return { allowed: false, reason: "unsupported_url" };
    }
    if (!["http:", "https:"].includes(url.protocol))
        return { allowed: false, reason: "unsupported_url" };
    const parsedOrigin = browserOriginSchema.safeParse(url.origin);
    if (!parsedOrigin.success)
        return { allowed: false, reason: "unsupported_url" };
    return {
        allowed: true,
        location: {
            kind: "url",
            origin: parsedOrigin.data,
            sanitized_url: sanitizeBrowserUrl(value).url,
        },
    };
};
/** Interpret Node's lossy discovery metadata separately from scriptParsed URLs. */
export const authorizeRuntimeTargetLocation = async (value, context, signal, operation = "list_javascript_runtime_targets", asarHeaderAdmission = DEFAULT_ASAR_HEADER_ADMISSION, files) => {
    throwIfRuntimeObservationCancelled(signal, operation);
    if (context.type !== "node" ||
        !/^node\.js\/v/iu.test(context.product) ||
        !value.startsWith("file://"))
        return authorizeRuntimeLocation(value, signal, operation, asarHeaderAdmission, files);
    const reportedPath = value.slice("file://".length);
    if (!reportedPath.startsWith("/") && !/^[a-z]:[/\\_]/iu.test(reportedPath))
        return authorizeRuntimeLocation(value, signal, operation, asarHeaderAdmission, files);
    if (isLosslessNodeDiscoveryPath(reportedPath, HOST_PLATFORM.platform)) {
        const decision = await authorizeRuntimeLocation(pathToFileURL(reportedPath).href, signal, operation, asarHeaderAdmission, files);
        if (decision.allowed)
            return decision;
    }
    return {
        allowed: true,
        location: {
            kind: "unresolved",
            reported_url: value,
            reason: "unverifiable-file-location",
        },
    };
};
