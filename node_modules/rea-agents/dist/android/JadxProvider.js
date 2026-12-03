import { fileStatStamp, sameFileStatStamp, } from "../filesystem/FileStatStamp.js";
import { snapshotEnvironment } from "../process/snapshotEnvironment.js";
import { HOST_PLATFORM } from "../platform/HostPlatform.js";
import { ArtifactResourceScope } from "../resources/index.js";
import { analysisClientFailureForOperation } from "../providers/AnalysisClientFailure.js";
import { throwIfJadxInterrupted } from "./JadxInterruption.js";
import { chmod, copyFile, lstat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AnalysisError } from "../domain/analysisErrorBase.js";
import { AnalysisCleanupRelease } from "../domain/analysisCleanupRelease.js";
import { AnalysisCapabilityUnavailableError, AnalysisInputError, cancelledBy, carriedReason, OwnerCancellation, } from "../domain/analysisErrorCore.js";
import { ProviderCleanupError } from "../domain/providerCleanupError.js";
import { analysisErrorWithCleanupDependencies, analysisErrorWithCleanupFailure, } from "../domain/analysisErrorCleanup.js";
import { readAndroidMapping, } from "./AndroidMappingFile.js";
import { err, ok } from "../domain/result.js";
import { createJadxWorkspaceRoot, } from "./JadxWorkspaceRoot.js";
import { snapshotAndroidEngine, snapshotAndroidTarget, } from "./AndroidTargetSnapshot.js";
import { hashStableFile, stableFileHashCause, } from "../filesystem/StableFileHash.js";
import { RegularFileChangedError } from "../filesystem/RegularFile.js";
import { RegularFileCleanupFailure } from "../filesystem/OwnedRegularFile.js";
import { inspectJadxAvailability, resolveJadxConfigurationInputs, resolveJadxOperationTimeout, validateJadxConfiguration, } from "./JadxConfiguration.js";
import { JadxSession } from "./JadxSession.js";
import { captureJadxFailure } from "./JadxFailure.js";
import { JADX_BRIDGE_SOURCE_URL, jadxBridgeIdentity, } from "./JadxRelease.js";
import { errorMessage } from "../kernel/errorMessage.js";
const BRIDGE_SOURCE = fileURLToPath(JADX_BRIDGE_SOURCE_URL);
const waitForTurn = (predecessor, request, signal) => new Promise((resolve, reject) => {
    const abort = () => reject(cancelledBy(request.operation, carriedReason(signal?.reason)));
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted === true)
        abort();
    void predecessor.then(() => {
        signal?.removeEventListener("abort", abort);
        resolve();
    });
});
const androidTargetChanged = (operation, path, cause) => new AnalysisInputError(operation, cause === undefined ? undefined : { cause }, [
    {
        path: ["path"],
        reason: "invalid_value",
        message: `APK bytes changed after admission at ${path}; retry against a stable file.`,
    },
]);
const androidSourceChanged = (operation, source, cause) => new AnalysisCapabilityUnavailableError("jadx", operation, `Selected JADX input bytes changed during admission at ${source}; retry with a stable installation.`, cause === undefined ? undefined : { cause });
const hashAndroidSource = async (path, operation, signal, retainFailedClose) => {
    try {
        return (await hashStableFile(path, { signal, retainFailedClose })).sha256;
    }
    catch (cause) {
        const physical = stableFileHashCause(cause);
        if (physical instanceof RegularFileChangedError)
            throw androidSourceChanged(operation, path, physical);
        throw cause;
    }
};
/** Every descriptor owner nested in one rejected close, without treating a later owner as the first. */
const retainedCleanupOwners = (cause) => {
    const owners = new Set();
    const visit = (value, seen) => {
        if (typeof value !== "object" || value === null || seen.has(value))
            return;
        seen.add(value);
        if (!(value instanceof RegularFileCleanupFailure))
            return;
        owners.add(value.owner);
        if (value.outcome.kind === "failed")
            visit(value.outcome.cause, seen);
    };
    visit(cause, new Set());
    return owners;
};
/**
 * The descriptors in `fileHandles` that one rejected close left behind, with a
 * release for them. Undefined when that close retained none of them.
 */
const admissionDescriptorsOf = (cause, fileHandles) => {
    const owners = new Set([...retainedCleanupOwners(cause)].filter((owner) => fileHandles.has(owner)));
    return owners.size === 0
        ? undefined
        : { owners, release: new AnalysisCleanupRelease() };
};
const cleanupResources = (resources) => [
    ...(resources.session === undefined
        ? []
        : [resources.session.transport.runId]),
    ...(resources.root === undefined ? [] : [resources.root.path]),
    ...resources.fileHandles.values(),
];
/** The retained acquisition record owns both retry and current resource attribution. */
const cleanupFailure = (resources, cleanup) => resources.release.bind((resources.previousError === undefined
    ? cleanup
    : analysisErrorWithCleanupFailure(resources.previousError, cleanup, resources.operation)).bindCleanupResourceOwner({
    get cleanupResources() {
        return cleanupResources(resources);
    },
}));
const cleanup = async (resources) => {
    const { session, root } = resources;
    let sessionCloseFailed = false;
    let sessionCloseCause;
    try {
        await session?.close();
        resources.session = undefined;
    }
    catch (cause) {
        // Still drain independent hash descriptors, but keep the workspace until
        // this session's process ownership is proven stopped.
        sessionCloseFailed = true;
        sessionCloseCause = cause;
    }
    const admission = resources.admissionDescriptors;
    const fileCloseCauses = [];
    for (const owner of resources.fileHandles.keys()) {
        try {
            await owner.close();
            resources.fileHandles.delete(owner);
            // One descriptor's release clears only that owner. The admission error
            // stays incomplete until every owner from the same close failure is gone.
            if (admission !== undefined &&
                [...admission.owners].every((candidate) => !resources.fileHandles.has(candidate)))
                admission.release.confirm();
        }
        catch (cause) {
            fileCloseCauses.push(cause);
        }
    }
    if (sessionCloseFailed || fileCloseCauses.length > 0) {
        const cleanupCauses = [
            ...(sessionCloseFailed ? [sessionCloseCause] : []),
            ...fileCloseCauses,
        ];
        const cleanupError = new ProviderCleanupError("jadx", cleanupResources(resources), {
            reason: cleanupCauses
                .map((failure) => errorMessage(failure))
                .join("; "),
            cleanup_causes: cleanupCauses.map((failure) => errorMessage(failure)),
            provider_cleanup: cleanupCauses.map((failure) => failure instanceof ProviderCleanupError
                ? (failure.diagnostics ?? null)
                : null),
        }, {
            operation: resources.operation,
            cause: new AggregateError(cleanupCauses, "JADX resource cleanup failed"),
        });
        return err(cleanupFailure(resources, cleanupError));
    }
    try {
        // Child descriptors are released above. The workspace root follows only
        // after those owners confirm close.
        await root?.close();
        resources.root = undefined;
    }
    catch (cause) {
        const error = new ProviderCleanupError("jadx", cleanupResources(resources), {
            reason: errorMessage(cause),
        }, { operation: resources.operation, cause });
        return err(cleanupFailure(resources, error));
    }
    return ok(undefined);
};
const MAX_VERIFIED_DIGEST_ENTRIES = 16;
const isRegularNonSymlinkFile = (observed) => observed.isFile() && !observed.isSymbolicLink();
/** One serialized, immutable APK session per REA instance, retired on idle or shutdown. */
export class JadxProvider {
    environment;
    launcher;
    settings;
    host;
    #tail = Promise.resolve();
    #pendingCleanup;
    #retained;
    #mappingCache;
    #verifiedDigests = new Map();
    #idle;
    #shutdown = new AbortController();
    #prerequisites = new ArtifactResourceScope();
    #inspections = new Set();
    #prerequisiteOwner = this.#prerequisites.forCloseOwners();
    #closePromise;
    constructor(environment, launcher, settings, 
    /** The host JADX runs on; tests select another host's admission rules. */
    host = HOST_PLATFORM) {
        this.environment = environment;
        this.launcher = launcher;
        this.settings = settings;
        this.host = host;
    }
    /** Report actual local prerequisites without starting JADX or opening a target. */
    inspectAvailability(signal) {
        const environment = snapshotEnvironment(this.environment, this.host.platform);
        const pending = inspectJadxAvailability(environment, {
            host: this.host,
            operationTimeoutMs: this.settings?.().overrides["jadx.operation_timeout_ms"],
            resourceOwner: this.#prerequisiteOwner,
            signal: signal === undefined
                ? this.#shutdown.signal
                : AbortSignal.any([signal, this.#shutdown.signal]),
        });
        this.#inspections.add(pending);
        const remove = () => {
            this.#inspections.delete(pending);
        };
        void pending.then(remove, remove);
        return pending;
    }
    /** Serialize expensive work and bind both raw and normalized results to the APK. */
    async execute(target, request, options) {
        if (this.#shutdown.signal.aborted)
            return err(cancelledBy(request.operation, this.#shutdown.signal));
        const signal = options?.signal === undefined
            ? this.#shutdown.signal
            : AbortSignal.any([options.signal, this.#shutdown.signal]);
        const predecessor = this.#tail;
        let release = () => { };
        this.#tail = new Promise((resolve) => {
            release = resolve;
        });
        try {
            await waitForTurn(predecessor, request, signal);
        }
        catch (cause) {
            void predecessor.then(release);
            return err(cause instanceof AnalysisError
                ? cause
                : cancelledBy(request.operation, carriedReason(cause)));
        }
        try {
            if (signal.aborted)
                return err(cancelledBy(request.operation, signal));
            clearTimeout(this.#idle);
            const retired = this.#pendingCleanup === undefined
                ? ok(undefined)
                : await this.#retire();
            const cleanup = await this.#retryPrerequisiteCleanup(request.operation);
            const outcome = !retired.ok && !cleanup.ok
                ? err(analysisErrorWithCleanupDependencies(retired.error, cleanup.error, request.operation))
                : !retired.ok
                    ? retired
                    : !cleanup.ok
                        ? cleanup
                        : signal.aborted
                            ? err(cancelledBy(request.operation, signal))
                            : await this.#execute(target, request, { signal });
            // A refusal before session work, such as a bad mapping, keeps the session.
            if (outcome.ok ||
                this.#retained !== undefined ||
                this.#mappingCache !== undefined ||
                this.#prerequisites.hasPending ||
                this.#pendingCleanup !== undefined)
                this.#scheduleIdle();
            return outcome;
        }
        finally {
            release();
        }
    }
    /** Cancel queued/active operations and join the owned engine and workspace cleanup. */
    close() {
        this.#shutdown.abort(OwnerCancellation.ownerClosed);
        clearTimeout(this.#idle);
        this.#closePromise ??= this.#tail
            .then(async () => {
            this.#mappingCache = undefined;
            await Promise.allSettled(this.#inspections);
            const retired = await this.#retire();
            try {
                await this.#prerequisites.close();
            }
            catch (cause) {
                const cleanup = analysisClientFailureForOperation(cause, "jadx", "close_binary");
                if (!retired.ok)
                    throw analysisErrorWithCleanupDependencies(retired.error, cleanup, "close_binary");
                throw cleanup;
            }
            if (!retired.ok)
                throw retired.error;
        })
            .catch((cause) => {
            this.#closePromise = undefined;
            throw cause;
        });
        return this.#closePromise;
    }
    async #retire() {
        if (this.#pendingCleanup === undefined && this.#retained !== undefined) {
            this.#pendingCleanup = {
                operation: "close_binary",
                session: this.#retained.session,
                root: this.#retained.root,
                fileHandles: new Map(),
                previousError: undefined,
                admissionDescriptors: undefined,
                release: new AnalysisCleanupRelease(),
            };
            this.#retained = undefined;
        }
        if (this.#pendingCleanup === undefined)
            return ok(undefined);
        const pending = this.#pendingCleanup;
        const result = await cleanup(pending);
        if (result.ok) {
            pending.release.confirm();
            this.#pendingCleanup = undefined;
        }
        return result;
    }
    async #readMapping(request, signal, deadline) {
        if (!("mapping_path" in request.input) ||
            request.input.mapping_path === undefined)
            return ok(undefined);
        const read = await readAndroidMapping(request.input.mapping_path, request.operation, this.#prerequisites, signal, this.#mappingCache, deadline);
        if (read.ok)
            this.#mappingCache = read.value;
        return read;
    }
    /** Every serialized request retries retained file owners before session reuse. */
    async #retryPrerequisiteCleanup(operation) {
        if (!this.#prerequisites.hasPending)
            return ok(undefined);
        try {
            await this.#prerequisites.retryCleanup();
            return ok(undefined);
        }
        catch (cause) {
            return err(analysisClientFailureForOperation(cause, "jadx", operation));
        }
    }
    #scheduleIdle() {
        this.#idle = setTimeout(() => {
            this.#tail = this.#tail.then(async () => {
                this.#mappingCache = undefined;
                await this.#retire();
                await this.#retryPrerequisiteCleanup("close_binary");
            });
        }, 60_000);
        this.#idle.unref();
    }
    async #execute(target, request, options) {
        const environment = snapshotEnvironment(this.environment, this.host.platform);
        // Resolve the accepted operation's override before acquiring any resource.
        // An unusable launch value is refused without starting the engine.
        const timeoutMs = resolveJadxOperationTimeout(environment, request.operation, this.settings?.().overrides["jadx.operation_timeout_ms"]);
        if (!timeoutMs.ok)
            return timeoutMs;
        const timeout = AbortSignal.timeout(timeoutMs.value);
        const signal = options.signal === undefined
            ? timeout
            : AbortSignal.any([options.signal, timeout]);
        // Mapping reads and cache replacements are serialized under the deadline.
        // A replacement parse can briefly coexist with the previous cached index.
        // Its failure is the caller's input and returns before any session work.
        const mapping = await this.#readMapping(request, signal, {
            timeout,
            timeoutMs: timeoutMs.value,
        });
        if (!mapping.ok)
            return mapping;
        let root;
        let session;
        const fileHandles = new Map();
        const retainFailedClose = (path) => (owner) => {
            fileHandles.set(owner, path);
        };
        try {
            if (target.format !== "apk")
                throw new AnalysisCapabilityUnavailableError("jadx", request.operation, `Target ${target.path} is ${target.format}; provide one standalone APK.`);
            const configuration = await resolveJadxConfigurationInputs(environment, request.operation, this.host, signal);
            throwIfJadxInterrupted(signal);
            const jarHash = await this.#verifiedFileDigest(configuration.jar, signal, () => hashAndroidSource(configuration.jar, request.operation, signal, retainFailedClose(configuration.jar)));
            const bridgeHash = await this.#verifiedFileDigest(BRIDGE_SOURCE, signal, () => hashAndroidSource(BRIDGE_SOURCE, request.operation, signal, retainFailedClose(BRIDGE_SOURCE)));
            // Read before any child or workspace exists, so a malformed packaged
            // bridge is refused without resources to clean up.
            const identity = jadxBridgeIdentity();
            if (!identity.ok)
                throw new AnalysisCapabilityUnavailableError("jadx", request.operation, `${identity.error} (${BRIDGE_SOURCE}); reinstall REA to restore the packaged JADX bridge.`);
            const bridgeIdentity = identity.value;
            let targetHash;
            try {
                targetHash = await this.#verifiedFileDigest(target.path, signal, async () => (await hashStableFile(target.path, {
                    signal,
                    retainFailedClose: retainFailedClose(target.path),
                })).sha256);
            }
            catch (cause) {
                if (signal.aborted)
                    throw cause;
                if (cause instanceof RegularFileChangedError)
                    throw androidTargetChanged(request.operation, target.path, cause);
                throw cause;
            }
            if (targetHash !== target.sha256)
                throw androidTargetChanged(request.operation, target.path);
            const key = JSON.stringify({
                path: target.path,
                sha256: target.sha256,
                jar: configuration.jar,
                jarHash,
                bridgeHash,
                java: configuration.java,
                arguments: configuration.jvmArguments,
                options: [
                    environment.JAVA_TOOL_OPTIONS,
                    environment._JAVA_OPTIONS,
                    environment.JDK_JAVA_OPTIONS,
                    environment.PATH,
                    environment.JAVA_HOME,
                ],
            });
            if (this.#retained !== undefined && this.#retained.key !== key) {
                const retired = await this.#retire();
                if (!retired.ok)
                    return retired;
            }
            let retained = this.#retained;
            if (retained === undefined) {
                await validateJadxConfiguration(configuration, environment, request.operation, {
                    resourceOwner: this.#prerequisiteOwner,
                    signal,
                    operationDeadline: { signal: timeout, timeoutMs: timeoutMs.value },
                });
                root = await createJadxWorkspaceRoot(this.host.platform);
                const workspaceSignal = root.failureSignal === undefined
                    ? signal
                    : AbortSignal.any([signal, root.failureSignal]);
                const retainSnapshot = (path, owner) => {
                    fileHandles.set(owner, path);
                };
                const engine = await snapshotAndroidEngine(configuration.jar, jarHash, root.path, request.operation, workspaceSignal, retainSnapshot);
                const snapshot = await snapshotAndroidTarget(target.path, target.sha256, root.path, request.operation, workspaceSignal, retainSnapshot);
                const bridge = join(root.path, "ReaJadxBridge.java");
                await copyFile(BRIDGE_SOURCE, bridge);
                await chmod(bridge, 0o400);
                const copiedBridgeHash = await hashAndroidSource(bridge, request.operation, workspaceSignal, retainFailedClose(bridge));
                if (copiedBridgeHash !== bridgeHash)
                    throw androidSourceChanged(request.operation, BRIDGE_SOURCE, undefined);
                throwIfJadxInterrupted(workspaceSignal);
                session = new JadxSession({
                    command: configuration.java,
                    // Java PATH shims may execute an interpreter or replace themselves.
                    // Match the prerequisite probe's run-token ownership policy.
                    expectedCommand: null,
                    arguments: [
                        ...configuration.jvmArguments,
                        "--class-path",
                        engine.path,
                        bridge,
                    ],
                    cwd: root.path,
                    hostEnvironment: environment,
                    signal: workspaceSignal,
                }, this.launcher, this.environment, this.settings);
                retained = {
                    key,
                    root,
                    session,
                    snapshot,
                    jarHash: engine.sha256,
                    bridgeHash,
                    bridgeIdentity,
                };
            }
            root = retained.root;
            session = retained.session;
            const activeSignal = root.failureSignal === undefined
                ? signal
                : AbortSignal.any([signal, root.failureSignal]);
            const { snapshot } = retained;
            const outcome = ok(await session.execute({
                request,
                target,
                snapshot,
                jarHash: retained.jarHash,
                bridgeHash: retained.bridgeHash,
                bridgeIdentity: retained.bridgeIdentity,
                signal: activeSignal,
                timeoutMs: timeoutMs.value,
                mapping: mapping.value,
                resources: this.#prerequisites,
                deadline: timeout,
            }));
            throwIfJadxInterrupted(activeSignal);
            this.#retained = retained;
            return outcome;
        }
        catch (cause) {
            const failure = captureJadxFailure({
                cause,
                request,
                timeout,
                timeoutMs: timeoutMs.value,
                signal: options.signal,
                session,
            });
            // Admission can fail before selecting an existing session for execution.
            root ??= this.#retained?.root;
            session ??= this.#retained?.session;
            this.#retained = undefined;
            // The admission failure reads the release of the descriptors this record
            // owns however it is first projected: by a cleanup failure or returned on
            // its own. Descriptors another owner retained keep that owner's record.
            const admissionDescriptors = admissionDescriptorsOf(cause, fileHandles);
            const admissionFailure = () => admissionDescriptors === undefined
                ? failure()
                : admissionDescriptors.release.bind(failure());
            this.#pendingCleanup = {
                operation: request.operation,
                session,
                root,
                fileHandles,
                get previousError() {
                    return admissionFailure();
                },
                admissionDescriptors,
                release: new AnalysisCleanupRelease(),
            };
            const retired = await this.#retire();
            return retired.ok ? err(admissionFailure()) : retired;
        }
    }
    /**
     * Reuse a verified SHA-256 digest when the regular file's stat identity is
     * unchanged, falling back to full streaming hash on any metadata change.
     */
    async #verifiedFileDigest(path, signal, computeHash) {
        const before = await lstat(path, { bigint: true }).catch(() => undefined);
        const cached = this.#verifiedDigests.get(path);
        if (cached !== undefined &&
            before !== undefined &&
            isRegularNonSymlinkFile(before) &&
            sameFileStatStamp(cached.stamp, before)) {
            throwIfJadxInterrupted(signal);
            return cached.sha256;
        }
        const sha256 = await computeHash();
        if (before !== undefined && isRegularNonSymlinkFile(before)) {
            const after = await lstat(path, { bigint: true }).catch(() => undefined);
            if (after !== undefined &&
                isRegularNonSymlinkFile(after) &&
                sameFileStatStamp(before, after)) {
                if (!this.#verifiedDigests.has(path) &&
                    this.#verifiedDigests.size >= MAX_VERIFIED_DIGEST_ENTRIES) {
                    const oldest = this.#verifiedDigests.keys().next().value;
                    if (oldest !== undefined)
                        this.#verifiedDigests.delete(oldest);
                }
                this.#verifiedDigests.set(path, {
                    stamp: fileStatStamp(after),
                    sha256,
                });
            }
        }
        return sha256;
    }
}
