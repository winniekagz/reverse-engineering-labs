import { isAborted } from "../domain/analysisErrorCore.js";
import { lstat, realpath, stat } from "node:fs/promises";
import fs from "node:fs";
import { join, sep } from "node:path";
import { locateReferenceSourceGitDirectory, ReferenceSourceGitDirectoryCancelled, } from "./ReferenceSourceGitDirectory.js";
import ignore from "ignore";
import { readRegularFileText, RegularFileReadFailure, retryRegularFileCleanup, } from "../process/RegularFileRead.js";
import { err, ok } from "../domain/result.js";
import { ArtifactReaderFailure, } from "../resources/index.js";
import { DEFAULT_REFERENCE_SOURCE_IGNORE_PATTERNS, } from "./ReferenceSourceImportTypes.js";
import { RegularFileCleanupFailure, regularFileCancellation, } from "../filesystem/OwnedRegularFile.js";
import { errorMessage } from "../kernel/errorMessage.js";
import { rootFilesystemFailure } from "../reference/ReferenceSourceFailureBuilders.js";
const failure = (code, message) => ({
    tag: "reference-source-import",
    code,
    message,
});
class IgnorePolicyReadCancelled extends Error {
    reason;
    constructor(reason) {
        super("Reference source ignore policy read was cancelled", {
            cause: reason,
        });
        this.reason = reason;
        this.name = "IgnorePolicyReadCancelled";
    }
}
const isIgnorePolicyCancellation = (cause) => cause instanceof IgnorePolicyReadCancelled;
const ignorePolicyCause = (cause) => cause instanceof IgnorePolicyReadCancelled
    ? cause.reason
    : cause instanceof RegularFileReadFailure
        ? cause.operationCause
        : cause;
const addMarkedPatterns = (matcher, patterns, mark) => {
    for (const pattern of patterns)
        for (const line of pattern.split(/\r?\n/u))
            matcher.add({ pattern: line, mark });
};
const resolveRoot = async (requestedRoot, signal) => {
    if (isAborted(signal))
        return err({
            ...failure("cancelled", "Reference source import cancelled"),
            cause: signal?.reason,
        });
    try {
        const metadata = await stat(requestedRoot);
        if (isAborted(signal))
            return err({
                ...failure("cancelled", "Reference source import cancelled"),
                cause: signal?.reason,
            });
        if (!metadata.isDirectory())
            return err(failure("invalid-root", `Reference source root is not a directory: ${requestedRoot}`));
        const canonicalRoot = await realpath(requestedRoot);
        if (isAborted(signal))
            return err({
                ...failure("cancelled", "Reference source import cancelled"),
                cause: signal?.reason,
            });
        return ok(canonicalRoot);
    }
    catch (cause) {
        const rootFailure = rootFilesystemFailure(cause, "Reference source root could not be resolved");
        if (rootFailure === undefined)
            throw cause;
        return err({
            ...failure(rootFailure.code, rootFailure.message),
            ...(rootFailure.remediationAction === undefined
                ? {}
                : { remediationAction: rootFailure.remediationAction }),
            cause,
            ...(signal?.aborted === true
                ? { secondaryCancellation: { cause: signal.reason } }
                : {}),
        });
    }
};
/** Read one policy/configuration file through the existing descriptor owner. */
const readPolicyFile = async (policyPath, resources, signal) => {
    try {
        let present = true;
        try {
            await lstat(policyPath);
        }
        catch (cause) {
            if (!(typeof cause === "object" &&
                cause !== null &&
                "code" in cause &&
                cause.code === "ENOENT"))
                throw cause;
            present = false;
        }
        if (signal?.aborted === true)
            throw new IgnorePolicyReadCancelled(signal.reason);
        if (present) {
            let text;
            try {
                text = await readRegularFileText(policyPath, {
                    signal,
                    cancellationFailure: (reason) => new IgnorePolicyReadCancelled(reason),
                });
            }
            catch (cause) {
                if (!(cause instanceof RegularFileCleanupFailure))
                    throw cause;
                const cancellation = regularFileCancellation(cause);
                const retry = await retryRegularFileCleanup(cause, resources, signal);
                const cancellationFailure = cancellation === undefined
                    ? undefined
                    : new IgnorePolicyReadCancelled(cancellation.reason);
                if (retry.cleanup !== undefined) {
                    const primary = cancellationFailure ??
                        (retry.outcome.kind === "failed"
                            ? retry.outcome.cause
                            : cause.cleanupCause);
                    const primaryCause = ignorePolicyCause(primary);
                    return err({
                        ...failure(isIgnorePolicyCancellation(primary) ? "cancelled" : "io", `Reference source ignore policy could not be read at ${policyPath}: ${errorMessage(primaryCause)}`),
                        cleanup: retry.cleanup,
                        cause: primaryCause,
                        ...(signal !== undefined &&
                            isAborted(signal) &&
                            !isIgnorePolicyCancellation(primary)
                            ? { secondaryCancellation: { cause: signal.reason } }
                            : {}),
                    });
                }
                if (cancellationFailure !== undefined)
                    throw cancellationFailure;
                if (retry.outcome.kind === "failed")
                    throw retry.outcome.cause;
                text = retry.outcome.value;
            }
            return ok(text);
        }
        return ok(undefined);
    }
    catch (cause) {
        const causeValue = ignorePolicyCause(cause);
        return err({
            ...failure(isIgnorePolicyCancellation(cause) ? "cancelled" : "io", `Reference source policy could not be read at ${policyPath}: ${errorMessage(causeValue)}`),
            cause: causeValue,
            ...(signal?.aborted === true && !isIgnorePolicyCancellation(cause)
                ? { secondaryCancellation: { cause: signal.reason } }
                : {}),
        });
    }
};
const readIgnoreCase = async (root, resources, signal) => {
    let readFailure;
    const readText = async (path) => {
        // isomorphic-git probes readFile() without a path to detect promise APIs.
        if (path === undefined)
            throw new TypeError("Git metadata path is required");
        // isomorphic-git joins its metadata paths with forward slashes.
        const hostPath = path.replaceAll("/", sep);
        const read = await readPolicyFile(hostPath, resources, signal);
        if (!read.ok) {
            readFailure = read.error;
            throw read.error;
        }
        if (read.value === undefined) {
            const absent = new Error(`Git metadata file is absent: ${hostPath}`);
            Object.assign(absent, { code: "ENOENT" });
            throw absent;
        }
        return read.value;
    };
    try {
        const location = await locateReferenceSourceGitDirectory(root, readText, signal);
        if (location === undefined)
            return ok(false);
        const { getConfig } = await import("isomorphic-git");
        const value = await getConfig({
            fs: { ...fs, promises: { ...fs.promises, readFile: readText } },
            gitdir: location.commonDirectory,
            path: "core.ignorecase",
        });
        if (readFailure !== undefined)
            return err(readFailure);
        if (value === undefined)
            return ok(false);
        // The installed Git parser applies the core.ignorecase boolean schema.
        if (typeof value === "boolean")
            return ok(value);
        return err(failure("io", `Invalid core.ignorecase in ${join(location.commonDirectory, "config")}`));
    }
    catch (cause) {
        if (readFailure !== undefined)
            return err(readFailure);
        if (isIgnorePolicyCancellation(cause) ||
            cause instanceof ReferenceSourceGitDirectoryCancelled)
            return err({
                ...failure("cancelled", "Reference source import cancelled"),
                cause: cause instanceof ReferenceSourceGitDirectoryCancelled
                    ? cause.reason
                    : ignorePolicyCause(cause),
            });
        return err({
            ...failure("io", `Reference source Git policy could not be read: ${errorMessage(cause)}`),
            cause,
            ...(signal?.aborted === true
                ? { secondaryCancellation: { cause: signal.reason } }
                : {}),
        });
    }
};
const buildIgnored = async (root, excludePaths, resources, signal) => {
    const ignoreCase = await readIgnoreCase(root, resources, signal);
    if (!ignoreCase.ok)
        return ignoreCase;
    const mandatory = ignore();
    addMarkedPatterns(mandatory, DEFAULT_REFERENCE_SOURCE_IGNORE_PATTERNS, "default-ignored");
    for (const path of excludePaths)
        addMarkedPatterns(mandatory, [path, `${path}/`], "caller-excluded");
    const scopes = new Map();
    const loadDirectory = async (path) => {
        if (scopes.has(path))
            return ok(undefined);
        const policyPath = path === "." ? join(root, ".gitignore") : join(root, path, ".gitignore");
        const read = await readPolicyFile(policyPath, resources, signal);
        if (!read.ok)
            return read;
        const matcher = ignore({ ignoreCase: ignoreCase.value });
        if (read.value !== undefined)
            addMarkedPatterns(matcher, [read.value], "project-ignored");
        scopes.set(path, matcher);
        return ok(undefined);
    };
    const rootPolicy = await loadDirectory(".");
    if (!rootPolicy.ok)
        return rootPolicy;
    return ok({
        ignored: {
            test: (path) => {
                const mandatoryMatch = mandatory.test(path);
                // Caller negations override project rules just as caller exclusions do.
                if (mandatoryMatch.ignored || mandatoryMatch.unignored)
                    return mandatoryMatch;
                let result = mandatoryMatch;
                const pieces = path.replace(/\/$/u, "").split("/");
                for (let depth = 0; depth < pieces.length; depth += 1) {
                    const scope = depth === 0 ? "." : pieces.slice(0, depth).join("/");
                    const matcher = scopes.get(scope);
                    if (matcher === undefined)
                        continue;
                    const scopedPath = pieces.slice(depth).join("/") + (path.endsWith("/") ? "/" : "");
                    const match = matcher.test(scopedPath);
                    if (match.ignored || match.unignored)
                        result = match;
                }
                return result;
            },
        },
        beforeDirectory: async (path) => {
            const loaded = await loadDirectory(path);
            return loaded.ok
                ? loaded
                : err({
                    ...loaded.error,
                    tag: "reference-source-reader",
                    code: loaded.error.code === "cancelled" ? "cancelled" : "io",
                });
        },
    });
};
/** Resolve the caller-selected directory and build path filters. */
export const prepareReferenceSourceImport = async (options, resources) => {
    try {
        return await resources.run(async () => {
            const root = await resolveRoot(options.root, options.signal);
            if (!root.ok)
                return root;
            try {
                const ignored = await buildIgnored(root.value, options.excludePaths ?? [], resources, options.signal);
                if (!ignored.ok)
                    return ignored;
                return ok({
                    root: root.value,
                    ...ignored.value,
                    secrets: ignore().add([...options.policy.secretPatterns]),
                });
            }
            catch (cause) {
                const causeValue = ignorePolicyCause(cause);
                return err({
                    ...failure(isIgnorePolicyCancellation(cause) ? "cancelled" : "io", `Reference source ignore policy could not be read at ${join(root.value, ".gitignore")}: ${errorMessage(causeValue)}`),
                    cause: causeValue,
                });
            }
        });
    }
    catch (cause) {
        if (!(cause instanceof ArtifactReaderFailure))
            throw cause;
        return err({
            ...failure(cause.reason === "cancelled" ? "cancelled" : "io", cause.message),
            ...(cause.cleanup === undefined ? {} : { cleanup: cause.cleanup }),
            cause,
        });
    }
};
