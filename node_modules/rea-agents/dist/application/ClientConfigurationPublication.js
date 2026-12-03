import { ok } from "../domain/result.js";
import { HOST_PLATFORM } from "../platform/HostPlatform.js";
import { constants } from "node:fs";
import { link, lstat, mkdtemp, open, realpath, rename } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { AnalysisCleanupLease } from "../resources/index.js";
import { fileHandleMatchesBytes } from "../filesystem/fileHandleMatchesBytes.js";
import { absoluteCallerPath } from "../filesystem/callerPath.js";
import { OwnedFileHandle } from "../filesystem/OwnedFileHandle.js";
import { OwnedStagedOutput } from "../filesystem/OwnedStagedOutput.js";
import { assertStableRegularFileIdentity, RegularFileChangedError, sameRegularFileState, } from "../filesystem/RegularFile.js";
import { readRegularFileTextSnapshot } from "../process/RegularFileRead.js";
import { publicationPathMatchesSelection } from "./PublicationFileSelection.js";
import { ClientConfigurationPublicationFailure } from "./ClientConfigurationCleanup.js";
import { isEnoentError, resolveClientConfigTransactionPath, } from "./ClientConfigPath.js";
import { ConfigurationError } from "../domain/configurationErrors.js";
import { errorMessage } from "../kernel/errorMessage.js";
/** The selected path lost its admission before publication. */
export class ClientConfigurationPathError extends ConfigurationError {
}
/** Preserve the operation and original cause before publication cleanup runs. */
export class ClientConfigurationWriteError extends Error {
    _tag = "ClientConfigurationWriteError";
    problem;
    constructor(path, operation, cause, requestedOwnership) {
        const detail = errorMessage(cause);
        super(`Configuration ${operation} failed at ${path}: ${detail}`, { cause });
        const code = cause instanceof Error ? Reflect.get(cause, "code") : undefined;
        const syscall = cause instanceof Error ? Reflect.get(cause, "syscall") : undefined;
        this.problem = {
            kind: "write",
            operation,
            path,
            detail,
            ...(typeof code === "string" ? { systemCode: code } : {}),
            ...(typeof syscall === "string" ? { syscall } : {}),
            ...(requestedOwnership === undefined ? {} : { requestedOwnership }),
        };
    }
}
/** The exact staged file retained through publication, verification and recovery. */
export class ClientConfigurationPublication {
    path;
    contents;
    owner;
    staging;
    cleanup;
    constructor(path, contents, owner, staging, cleanup) {
        this.path = path;
        this.contents = contents;
        this.owner = owner;
        this.staging = staging;
        this.cleanup = cleanup;
    }
    static async write(path, contents, previous, selection) {
        const parent = await realpath(dirname(path));
        // Retain the transaction owner's directory requirement through final-file
        // publication rather than allowing basename/join to select a regular file.
        const destination = join(parent, basename(path)) + (path.endsWith(sep) ? sep : "");
        const input = await selectedConfiguration(destination, previous);
        if (selection !== undefined) {
            await assertRequestedConfigurationPath(path, selection.requestedPath);
            if (selection.state === undefined
                ? input !== undefined
                : input === undefined || !sameRegularFileState(selection.state, input))
                throw new RegularFileChangedError(destination);
        }
        const directory = await mkdtemp(`${parent}${sep}.rea-config-`);
        const staging = await OwnedStagedOutput.create(directory);
        const cleanup = new AnalysisCleanupLease(() => staging.close(), [directory]);
        try {
            const stagedPath = `${directory}${sep}content`;
            const owner = new OwnedFileHandle(await open(stagedPath, constants.O_RDWR |
                constants.O_CREAT |
                constants.O_EXCL |
                (constants.O_NONBLOCK ?? 0) |
                (constants.O_NOFOLLOW ?? 0), 0o600));
            staging.setFile(owner);
            await owner.handle.writeFile(contents, { encoding: "utf8" });
            await preserveConfigurationAttributes(owner, input, destination);
            if (selection?.requiredMode !== undefined) {
                await owner.handle.chmod(selection.requiredMode);
                if (HOST_PLATFORM.platform !== "win32" &&
                    ((await owner.handle.stat()).mode & 0o777) !== selection.requiredMode)
                    throw new ClientConfigurationWriteError(destination, "preserve_mode", new Error("The required private profile mode could not be verified"));
            }
            await owner.handle.sync();
            if ((await owner.handle.stat()).ino === 0)
                throw new RegularFileChangedError(stagedPath);
            await staging.assertReadyForPublication(stagedPath);
            if (selection !== undefined)
                await assertRequestedConfigurationPath(path, selection.requestedPath);
            if (!(await publicationPathMatchesSelection(destination, input)))
                throw new RegularFileChangedError(destination);
            if (input === undefined) {
                // An exclusive link cannot overwrite a file created after absence was checked.
                try {
                    await link(stagedPath, destination);
                }
                catch (cause) {
                    if (selection !== undefined &&
                        cause instanceof Error &&
                        "code" in cause &&
                        cause.code === "EEXIST")
                        throw new RegularFileChangedError(destination, { cause });
                    throw cause;
                }
            }
            else {
                // The destination is explicit: rename never follows its final symlink.
                await rename(stagedPath, destination);
                staging.recordPublishedRename();
            }
            return new ClientConfigurationPublication(destination, contents, owner, staging, cleanup);
        }
        catch (cause) {
            await releaseStaging(path, staging, cleanup, { kind: "failed", cause });
            throw cause;
        }
    }
    /** Keep all publication resources owned through the complete operation. */
    async verify(operation) {
        const result = await this.verifyResult(async () => ok(await operation()));
        if (!result.ok)
            throw result.error;
        return result.value;
    }
    async verifyResult(operation) {
        let result;
        try {
            result = await operation();
        }
        catch (cause) {
            await releaseStaging(this.path, this.staging, this.cleanup, {
                kind: "failed",
                cause,
            });
            throw cause;
        }
        const outcome = result.ok
            ? { kind: "completed", value: result.value }
            : { kind: "failed", cause: result.error };
        await releaseStaging(this.path, this.staging, this.cleanup, outcome);
        return result;
    }
    async assertCurrent(readback) {
        const owned = await this.owner.handle.stat();
        const named = await lstat(this.path);
        if (owned.ino === 0 ||
            readback !== this.contents ||
            named.isSymbolicLink() ||
            !sameRegularFileState(owned, named))
            throw new RegularFileChangedError(this.path);
    }
    /** State checks do not exclude a concurrent writer to the same inode. */
    async restore(original) {
        const handle = this.owner.handle;
        const before = await handle.stat();
        const named = await lstat(this.path);
        if (before.ino === 0 ||
            !before.isFile() ||
            named.isSymbolicLink() ||
            !sameRegularFileState(before, named) ||
            !(await fileHandleMatchesBytes(handle, Buffer.from(this.contents, "utf8"))) ||
            !sameRegularFileState(before, await handle.stat()) ||
            !sameRegularFileState(before, await lstat(this.path)))
            throw new RegularFileChangedError(this.path);
        if (original === undefined)
            throw new Error("First-run configuration recovery requires manual removal; pathname deletion cannot prove ownership");
        const bytes = Buffer.from(original, "utf8");
        for (let position = 0; position < bytes.length;) {
            const { bytesWritten } = await handle.write(bytes, position, bytes.length - position, position);
            if (bytesWritten === 0)
                throw new Error("Configuration restoration made no write progress");
            position += bytesWritten;
        }
        await handle.truncate(bytes.length);
        const restored = await handle.stat();
        if (!(await fileHandleMatchesBytes(handle, bytes)))
            throw new RegularFileChangedError(this.path);
        await assertStableRegularFileIdentity(handle, this.path, restored, {
            symlinks: "reject",
        });
    }
}
const preserveConfigurationAttributes = async (owner, input, destination) => {
    const created = await owner.handle.stat();
    if (input !== undefined &&
        (input.uid !== created.uid || input.gid !== created.gid)) {
        try {
            await owner.handle.chown(input.uid, input.gid);
        }
        catch (cause) {
            throw new ClientConfigurationWriteError(destination, "preserve_ownership", cause, {
                uid: input.uid,
                gid: input.gid,
            });
        }
    }
    try {
        await owner.handle.chmod((input?.mode ?? 0o600) & 0o7777);
    }
    catch (cause) {
        throw new ClientConfigurationWriteError(destination, "preserve_mode", cause);
    }
};
const assertRequestedConfigurationPath = async (path, requestedPath) => {
    const current = await resolveClientConfigTransactionPath(requestedPath);
    if (current === undefined)
        throw new ClientConfigurationPathError(`Client configuration path could not be safely verified: ${requestedPath}`);
    if (resolve(current) === resolve(path))
        return;
    // `path` is the canonical file selected for this transaction. A later
    // retarget of a parent-directory alias keeps that file. A configuration
    // symlink that now names another target, or a path whose parent is already
    // canonical, still conflicts.
    if (await isParentAliasRetarget(requestedPath, path, current))
        return;
    throw new RegularFileChangedError(path);
};
const isParentAliasRetarget = async (requestedPath, path, current) => {
    if (basename(current) !== basename(path))
        return false;
    let requestedStats;
    try {
        requestedStats = await lstat(requestedPath);
    }
    catch (cause) {
        if (isEnoentError(cause))
            return false;
        throw new ClientConfigurationPathError(`Client configuration path could not be safely verified: ${requestedPath}`);
    }
    if (requestedStats.isSymbolicLink())
        return false;
    const requestedParent = dirname(absoluteCallerPath(requestedPath));
    try {
        const canonicalParent = await realpath(requestedParent);
        return canonicalParent !== requestedParent;
    }
    catch (cause) {
        void cause;
        return false;
    }
};
const selectedConfiguration = async (path, previous) => {
    let selected;
    try {
        selected = await readRegularFileTextSnapshot(path, { symlinks: "reject" });
    }
    catch (cause) {
        if (!isEnoentError(cause))
            throw cause;
    }
    if (selected?.text !== previous || selected?.state.ino === 0)
        throw new RegularFileChangedError(path);
    return selected?.state;
};
const releaseStaging = async (path, staging, cleanup, outcome) => {
    try {
        await cleanup.release();
    }
    catch (cause) {
        throw new ClientConfigurationPublicationFailure(path, outcome, cause, { kind: "staged-output", resource: staging.directory, output: staging }, cleanup);
    }
};
