import { systemCodeFromError } from "../kernel/reportedSystemCode.js";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { open, unlink } from "node:fs/promises";
import { ArtifactResourceScope, ArtifactFileCleanupFailure, artifactFilePrimaryFacts, withArtifactFileHandle, } from "../resources/index.js";
import { ghidraSessionRoot } from "./GhidraSessionRoot.js";
import { errorMessage } from "../kernel/errorMessage.js";
/**
 * Remediation for a host that denies writes under the session temporary root.
 * It states only what REA observed; it does not name an antivirus product or
 * REA's own private-directory ACL as the cause.
 */
export const GHIDRA_RESTRICTED_TEMP_REMEDIATION = "REA places each Ghidra session's private runtime under the Ghidra session root: os.tmpdir(), which follows TMP/TEMP on Windows, or, when that path has a dot-prefixed element that Ghidra rejects, its nearest ancestor without one. On a restricted or sandboxed host that denies child-process writes outside an allowed tree, set TMP and TEMP to a directory inside that allowed tree whose path has no dot-prefixed element, in the environment that starts REA (your shell or the MCP client's registration), restart REA, and retry. Ghidra's LaunchSupport rewrites java_home.save, so creating that file in advance does not help.";
const writeProbe = async (path, resourceOwner) => {
    const resources = new ArtifactResourceScope();
    try {
        await withArtifactFileHandle(path, await open(path, "wx", 0o600), resources, undefined, (handle) => handle.writeFile("rea doctor probe\n"));
    }
    finally {
        if (resources.hasPending)
            resourceOwner.retain({ close: () => resources.close(), cleanupResources: [path] }, path);
    }
};
/**
 * Create and delete one file under the Ghidra session root from the REA
 * process. This proves only that REA itself can use the root; a host that
 * restricts child processes separately is not detected here and is classified
 * from the child's own failure output instead. A probe file that cannot be
 * removed stays owned by `resourceOwner`, whose close retries the removal.
 */
export const probeGhidraTemporaryDirectory = async (resourceOwner) => {
    const directory = ghidraSessionRoot();
    const path = join(directory, `rea-doctor-probe-${randomUUID()}`);
    const remove = () => unlink(path).catch((cause) => {
        if (systemCodeFromError(cause) !== "ENOENT")
            throw cause;
    });
    const retain = () => resourceOwner.retain({ close: remove, cleanupResources: [path] }, path);
    try {
        await writeProbe(path, resourceOwner);
    }
    catch (cause) {
        const cleanupOnly = cause instanceof ArtifactFileCleanupFailure &&
            cause.fileCleanupFailure.outcome.kind === "completed";
        const primary = cleanupOnly
            ? cause.fileCleanupFailure.cleanupCause
            : artifactFilePrimaryFacts(cause).cause;
        const stage = cleanupOnly ? "cleanup" : "write";
        // A failed write or close may leave an entry; removal has its own owner.
        const removed = await remove().then(() => true, () => false);
        if (!removed)
            retain();
        return {
            ok: false,
            directory,
            stage,
            code: systemCodeFromError(primary),
            message: errorMessage(primary),
            ...(removed ? {} : { retainedPath: path }),
        };
    }
    try {
        await unlink(path);
    }
    catch (cause) {
        retain();
        return {
            ok: false,
            directory,
            stage: "cleanup",
            code: systemCodeFromError(cause),
            message: errorMessage(cause),
            retainedPath: path,
        };
    }
    return { ok: true, directory };
};
