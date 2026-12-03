import { HOST_PLATFORM } from "../platform/HostPlatform.js";
import { PLAYWRIGHT_BROWSER_SCENARIO_PROVIDER_IDENTITY } from "./providerIdentities.js";
import { chromiumLaunchRemediation, chromiumSandboxEnabled, } from "./ChromiumSandbox.js";
import { analysisErrorWithCleanupDependencies } from "../domain/analysisErrorCleanup.js";
import { ProviderAdapterError } from "../domain/providerAdapterError.js";
import { AnalysisCleanupLeaseGroup, AnalysisCleanupLease, } from "../resources/index.js";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AnalysisError } from "../domain/analysisErrorBase.js";
import { isLiteralLoopbackHostname } from "../domain/browserObservation.js";
import { BrowserObservationError } from "../domain/browserObservationError.js";
import { withPlaywrightExecutionBoundary, PLAYWRIGHT_CLEANUP_CONFIRMATION_TIMEOUT_MS, } from "./PlaywrightExecutionBoundary.js";
import { releaseLateScenarioCommand, scenarioCommandPending, scenarioCommandTimeoutMs, settleScenarioCommand, withScenarioCommandDeadline, } from "./ScenarioCommandDeadline.js";
import { newPlaywrightCdpSession, } from "./PlaywrightCdpSession.js";
import { CdpMalformedReply } from "./protocol/CdpCommands.js";
import { errorMessage } from "../kernel/errorMessage.js";
const OPERATION = "capture_browser_scenario";
const defaultRemoveDirectory = (path) => rm(path, { recursive: true, force: true, maxRetries: 3 });
const throwIfScenarioCancelled = (signal) => {
    if (signal?.aborted === true)
        throw new BrowserObservationError(OPERATION, "cancelled", {
            cause: signal?.reason,
        });
};
/** Owns one browser connection and optional private profile through cleanup retries. */
export class PlaywrightScenarioBrowserCleanupOwner {
    resources;
    #browserClosed = false;
    #profileRemoved;
    #eventFinalizationPromise;
    #eventsFinalized = false;
    #releaseGate;
    cleanupLease;
    /** Keep the narrow provider actions needed to release one opened browser. */
    constructor(resources) {
        this.resources = resources;
        this.#profileRemoved = resources.removeProfile === undefined;
        this.cleanupLease = new AnalysisCleanupLease(() => this.#closeResources().finally(() => this.resources.onSettled?.(this.#browserClosed)), this);
    }
    get browserClosed() {
        return this.#browserClosed;
    }
    get cleanupResources() {
        return [
            ...(!this.#eventsFinalized ? ["browser_events"] : []),
            ...(!this.#browserClosed ? ["browser_transport"] : []),
            ...(!this.#profileRemoved ? ["browser_profile"] : []),
        ];
    }
    /** Await actual resource release, including a late browser acknowledgement. */
    release(finishEvents, releaseGate) {
        this.#prepareEvents(finishEvents);
        if (releaseGate !== undefined)
            this.#releaseGate = releaseGate;
        return this.cleanupLease.release();
    }
    close(finishEvents, releaseGate) {
        return this.#awaitCleanup(this.release(finishEvents, releaseGate));
    }
    #prepareEvents(finishEvents) {
        this.#eventFinalizationPromise ??= Promise.resolve().then(async () => {
            await finishEvents?.();
            this.#eventsFinalized = true;
        });
    }
    async #awaitCleanup(cleanup) {
        try {
            await withPlaywrightExecutionBoundary(() => cleanup, PLAYWRIGHT_CLEANUP_CONFIRMATION_TIMEOUT_MS);
        }
        catch (cause) {
            const failure = new BrowserObservationError(OPERATION, "cleanup_failed", {
                cause,
                cleanup: {
                    reason: errorMessage(cause),
                    resources: this.cleanupResources,
                },
            });
            new AnalysisCleanupLeaseGroup(failure, [this.cleanupLease]);
            throw failure;
        }
    }
    async #closeResources() {
        const failures = [];
        this.#prepareEvents();
        try {
            await this.#eventFinalizationPromise;
        }
        catch (cause) {
            // A failed finalization stays failed: the memoized attempt rejects on
            // every retry so cleanup can never report success for unfinalized
            // events.
            failures.push(cause);
        }
        if (!this.#browserClosed) {
            try {
                await this.resources.closeBrowser((disconnect) => this.#runReleaseGate(disconnect));
                this.#browserClosed = true;
            }
            catch (cause) {
                failures.push(cause);
            }
        }
        if (this.#browserClosed &&
            !this.#profileRemoved &&
            this.resources.removeProfile !== undefined) {
            try {
                await this.resources.removeProfile();
                this.#profileRemoved = true;
            }
            catch (cause) {
                failures.push(cause);
            }
        }
        if (failures.length === 1)
            throw failures[0];
        if (failures.length > 1)
            throw new AggregateError(failures, "Browser session cleanup failed");
    }
    async #runReleaseGate(disconnect) {
        for (;;) {
            const gate = this.#releaseGate;
            if (gate === undefined) {
                await disconnect();
                return;
            }
            const revision = gate.revision;
            await gate.run();
            if (this.#releaseGate === gate && gate.revision === revision) {
                // Invoke the physical disconnect in the same continuation that
                // observes a stable stop revision; no await separates the check and
                // the operation start.
                await disconnect();
                return;
            }
        }
    }
}
const attachedScenarioAdmissions = new Map();
const releaseAttachedScenario = (key, admission) => {
    const waiter = admission.waiters.shift();
    if (waiter === undefined) {
        admission.active = false;
        if (admission.cleanupOwner === undefined &&
            attachedScenarioAdmissions.get(key) === admission)
            attachedScenarioAdmissions.delete(key);
        return;
    }
    if (waiter.onAbort !== undefined)
        waiter.signal?.removeEventListener("abort", waiter.onAbort);
    if (waiter.signal?.aborted === true) {
        waiter.reject(new BrowserObservationError(OPERATION, "cancelled", {
            cause: waiter.signal.reason,
        }));
        releaseAttachedScenario(key, admission);
        return;
    }
    waiter.resolve(createAttachedScenarioRelease(key, admission));
};
const createAttachedScenarioRelease = (key, admission) => {
    let released = false;
    return () => {
        if (released)
            return;
        released = true;
        releaseAttachedScenario(key, admission);
    };
};
/** One browser admission. The key is the discovery URL this endpoint already parses. */
export const attachedScenarioLeaseKey = (endpoint, targetId) => {
    const discovery = new URL("/json/version", endpoint);
    // One CDP browser serves every loopback stack on one port, so spellings that
    // reach it through 127.0.0.1 or ::1 must share a single admission.
    if (isLiteralLoopbackHostname(discovery.hostname))
        discovery.hostname = "127.0.0.1";
    return JSON.stringify([discovery.href, targetId]);
};
const acquireAttachedScenario = (scenario, signal) => {
    if (signal?.aborted === true)
        return Promise.reject(new BrowserObservationError(OPERATION, "cancelled", {
            cause: signal?.reason,
        }));
    const key = attachedScenarioLeaseKey(scenario.cdp_endpoint, scenario.target_id);
    const admission = attachedScenarioAdmissions.get(key) ??
        {
            active: false,
            waiters: [],
            cleanupOwner: undefined,
        };
    attachedScenarioAdmissions.set(key, admission);
    return new Promise((resolve, reject) => {
        const grant = (release) => resolve({ admission, release });
        if (!admission.active) {
            admission.active = true;
            grant(createAttachedScenarioRelease(key, admission));
            return;
        }
        const waiter = {
            signal,
            resolve: (release) => grant(release),
            reject,
            onAbort: undefined,
        };
        admission.waiters.push(waiter);
        if (signal !== undefined) {
            const onAbort = () => {
                const index = admission.waiters.indexOf(waiter);
                if (index < 0)
                    return;
                admission.waiters.splice(index, 1);
                signal.removeEventListener("abort", onAbort);
                reject(new BrowserObservationError(OPERATION, "cancelled", {
                    cause: signal?.reason,
                }));
                if (!admission.active && admission.waiters.length === 0)
                    releaseAttachedScenario(key, admission);
            };
            waiter.onAbort = onAbort;
            signal.addEventListener("abort", onAbort, { once: true });
            if (signal.aborted) {
                onAbort();
                return;
            }
        }
    });
};
const trimTrailingSlashes = (value) => {
    let end = value.length;
    while (end > 0 && value.charCodeAt(end - 1) === 47)
        end -= 1;
    return value.slice(0, end);
};
const normalizedTermuxPrefix = (environment) => {
    const trimmed = environment.PREFIX?.trim();
    if (trimmed === undefined || trimmed.length === 0)
        return undefined;
    const normalized = trimTrailingSlashes(trimmed);
    return normalized.length === 0 ? undefined : normalized;
};
const androidTempDirectory = (environment) => {
    const configured = environment.TMPDIR?.trim();
    if (configured !== undefined && configured.length > 0)
        return configured;
    const prefix = normalizedTermuxPrefix(environment);
    return prefix === undefined ? undefined : `${prefix}/tmp`;
};
const createScenarioTempDirectory = async (environment, platform, prefix) => {
    const base = platform === "android"
        ? (androidTempDirectory(environment) ?? tmpdir())
        : tmpdir();
    return mkdtemp(join(base, prefix));
};
const allowedBrowserEnvironment = (environment, platform) => {
    const allowed = [
        "DBUS_SESSION_BUS_ADDRESS",
        "DISPLAY",
        "HOME",
        "LANG",
        "LD_LIBRARY_PATH",
        "PATH",
        // Snapshot environments uppercase names on win32; match that spelling so
        // the launched browser receives the Windows system root it needs.
        platform === "win32" ? "SYSTEMROOT" : "SystemRoot",
        "TEMP",
        "TMP",
        "TMPDIR",
        "WAYLAND_DISPLAY",
        "XAUTHORITY",
        "XDG_RUNTIME_DIR",
    ];
    const selected = Object.fromEntries(allowed
        .map((name) => [name, environment[name]])
        .filter((entry) => entry[1] !== undefined));
    if (platform !== "android")
        return selected;
    // Android rejects execve() for binaries below Termux's application data
    // directory. Termux supplies an exec interceptor that rewrites those calls
    // through the system linker and removes itself for the launched program.
    // Playwright must retain it for its Chromium child process.
    const androidTmp = androidTempDirectory(environment);
    const { TMPDIR: _rawTmpdir, ...withoutRawTmpdir } = selected;
    const withTmpdir = androidTmp === undefined
        ? withoutRawTmpdir
        : { ...withoutRawTmpdir, TMPDIR: androidTmp };
    const prefix = normalizedTermuxPrefix(environment);
    if (prefix === undefined)
        return withTmpdir;
    return {
        ...withTmpdir,
        LD_PRELOAD: `${prefix}/lib/libtermux-exec.so`,
        TERMUX_EXEC__PROC_SELF_EXE: process.execPath,
    };
};
const ownLateScenarioCommand = (cause, retainCleanup, resource, release = () => releaseLateScenarioCommand(cause)) => {
    if (scenarioCommandPending(cause) === undefined)
        return false;
    const late = new AnalysisCleanupLease(release, [resource]);
    retainCleanup?.(late);
    void late.release().catch(() => undefined);
    return true;
};
const findConnectedPage = async (browser, targetId, signal, commandTimeoutMs, retainCleanup) => {
    for (const context of browser.contexts())
        for (const page of context.pages()) {
            let session;
            try {
                session = await withScenarioCommandDeadline(() => newPlaywrightCdpSession(context, page, OPERATION), commandTimeoutMs, "command", "Target.attachToTarget");
            }
            catch (cause) {
                ownLateScenarioCommand(cause, retainCleanup, "browser_transport");
                throw cause;
            }
            try {
                throwIfScenarioCancelled(signal);
                const { targetInfo } = await withScenarioCommandDeadline(() => session.send("Target.getTargetInfo"), commandTimeoutMs, "command", "Target.getTargetInfo");
                throwIfScenarioCancelled(signal);
                if (targetInfo.targetId !== targetId)
                    continue;
                return { context, page };
            }
            finally {
                await withScenarioCommandDeadline(() => session.detach(), commandTimeoutMs, "command", "Target.detachFromTarget");
            }
        }
    throw new BrowserObservationError(OPERATION, "target_not_found");
};
/** Owns the target state changed while one scenario uses an attached page. */
class AttachedScenarioEnvironmentOwner {
    page;
    session;
    commandTimeoutMs;
    #focusOverride = false;
    #mediaOverride = false;
    #deviceMetricsOverride = false;
    #localeOverride = false;
    #timezoneOverride = false;
    #detached = false;
    #application;
    constructor(page, session, commandTimeoutMs) {
        this.page = page;
        this.session = session;
        this.commandTimeoutMs = commandTimeoutMs;
    }
    static async create(context, page, commandTimeoutMs, retainCleanup) {
        let session;
        try {
            session = await withScenarioCommandDeadline(() => newPlaywrightCdpSession(context, page, OPERATION), commandTimeoutMs, "command", "Target.attachToTarget");
        }
        catch (cause) {
            ownLateScenarioCommand(cause, retainCleanup, "browser_transport");
            throw cause;
        }
        return new AttachedScenarioEnvironmentOwner(page, session, commandTimeoutMs);
    }
    get restored() {
        return (!this.#focusOverride &&
            !this.#mediaOverride &&
            !this.#deviceMetricsOverride &&
            !this.#localeOverride &&
            !this.#timezoneOverride);
    }
    get targetClosed() {
        return this.page.isClosed();
    }
    apply(environment, signal) {
        const application = this.#application ?? this.#applyEnvironment(environment, signal);
        this.#application = application;
        return application;
    }
    async #command(work, method) {
        await withScenarioCommandDeadline(() => work, this.commandTimeoutMs, "command", method);
    }
    /**
     * Record a restore obligation once the browser answered the override. A
     * success whose result fails its schema was still applied by the browser,
     * so it keeps the obligation; only a rejected or unanswered command does not.
     */
    #override(command, applied) {
        return command.then(applied, (cause) => {
            if (cause instanceof CdpMalformedReply)
                applied();
            throw cause;
        });
    }
    async #applyEnvironment(environment, signal) {
        await this.#command(this.page
            .emulateMedia({
            colorScheme: environment.color_scheme,
            reducedMotion: environment.reduced_motion,
        })
            .then(() => {
            this.#mediaOverride = true;
        }), "Emulation.setEmulatedMedia");
        throwIfScenarioCancelled(signal);
        // setViewportSize also resizes the external browser window. CDP metrics
        // provide the scenario viewport without changing that caller-owned window.
        await this.#command(this.#override(this.session.send("Emulation.setDeviceMetricsOverride", {
            width: environment.viewport.width,
            height: environment.viewport.height,
            deviceScaleFactor: environment.viewport.device_scale_factor,
            mobile: false,
            dontSetVisibleSize: true,
        }), () => {
            this.#deviceMetricsOverride = true;
        }), "Emulation.setDeviceMetricsOverride");
        throwIfScenarioCancelled(signal);
        await this.#command(this.#override(this.session.send("Emulation.setLocaleOverride", {
            locale: environment.locale,
        }), () => {
            this.#localeOverride = true;
        }), "Emulation.setLocaleOverride");
        throwIfScenarioCancelled(signal);
        await this.#command(this.#override(this.session.send("Emulation.setTimezoneOverride", {
            timezoneId: environment.timezone,
        }), () => {
            this.#timezoneOverride = true;
        }), "Emulation.setTimezoneOverride");
        throwIfScenarioCancelled(signal);
        // Keep scenario actions usable in the selected background page without
        // Playwright's connection-wide focus override on unrelated pages.
        await this.#command(this.#override(this.session.send("Emulation.setFocusEmulationEnabled", {
            enabled: true,
        }), () => {
            this.#focusOverride = true;
        }), "Emulation.setFocusEmulationEnabled");
        throwIfScenarioCancelled(signal);
    }
    async close() {
        if (this.#detached)
            return;
        // The execution boundary can report cancellation or a command deadline
        // before a pending CDP command settles. Wait for that producer, including
        // a command that finishes after its deadline, so every successful mutation
        // is recorded before deciding which state this owner must restore.
        try {
            await this.#application;
        }
        catch (cause) {
            await settleScenarioCommand(cause);
        }
        const failures = [];
        if (this.#focusOverride) {
            try {
                await this.session.send("Emulation.setFocusEmulationEnabled", {
                    enabled: false,
                });
                this.#focusOverride = false;
            }
            catch (cause) {
                failures.push(cause);
            }
        }
        if (this.#timezoneOverride) {
            try {
                await this.session.send("Emulation.setTimezoneOverride", {
                    timezoneId: "",
                });
                this.#timezoneOverride = false;
            }
            catch (cause) {
                failures.push(cause);
            }
        }
        if (this.#localeOverride) {
            try {
                await this.session.send("Emulation.setLocaleOverride", { locale: "" });
                this.#localeOverride = false;
            }
            catch (cause) {
                failures.push(cause);
            }
        }
        if (this.#deviceMetricsOverride) {
            try {
                await this.session.send("Emulation.clearDeviceMetricsOverride");
                this.#deviceMetricsOverride = false;
            }
            catch (cause) {
                failures.push(cause);
            }
        }
        if (this.#mediaOverride) {
            try {
                await this.page.emulateMedia({
                    colorScheme: null,
                    reducedMotion: null,
                });
                this.#mediaOverride = false;
            }
            catch (cause) {
                failures.push(cause);
            }
        }
        if (failures.length === 1)
            throw failures[0];
        if (failures.length > 1)
            throw new AggregateError(failures, "Attached browser environment restoration failed");
        await this.session.detach();
        this.#detached = true;
    }
}
/** Preserve an operation failure while reporting any incomplete cleanup. */
export const failBrowserScenarioOperation = async (cleanup, primaryFailure) => {
    try {
        await withPlaywrightExecutionBoundary(() => cleanup.release(), PLAYWRIGHT_CLEANUP_CONFIRMATION_TIMEOUT_MS);
    }
    catch (cause) {
        const primary = primaryFailure instanceof AnalysisError
            ? primaryFailure
            : new ProviderAdapterError(PLAYWRIGHT_BROWSER_SCENARIO_PROVIDER_IDENTITY.id, OPERATION, {
                cause: primaryFailure,
            });
        const failure = new BrowserObservationError(OPERATION, "cleanup_failed", {
            cause,
            cleanup: {
                reason: errorMessage(cause),
                resources: cleanup.cleanupResources ?? [],
            },
        });
        new AnalysisCleanupLeaseGroup(failure, [cleanup]);
        throw analysisErrorWithCleanupDependencies(primary, failure, OPERATION);
    }
    throw primaryFailure;
};
const openAttachedScenarioBrowser = async (browserRequest, environment, hostEnvironment, platform, launcher, signal, retainCleanup, commandTimeoutMs, removeDirectory) => {
    const lease = await acquireAttachedScenario(browserRequest, signal);
    let cleanupOwner;
    let environmentOwner;
    let artifactsDir;
    try {
        const priorOwner = lease.admission.cleanupOwner;
        if (priorOwner !== undefined)
            await priorOwner.close();
        throwIfScenarioCancelled(signal);
        if (platform === "android") {
            artifactsDir = await createScenarioTempDirectory(hostEnvironment, platform, "rea-browser-artifacts-");
            await chmod(artifactsDir, 0o700);
            throwIfScenarioCancelled(signal);
        }
        const browser = await withScenarioCommandDeadline(() => launcher.connectOverCDP(browserRequest.cdp_endpoint, {
            timeout: commandTimeoutMs,
            // Only the selected target's environment owner may apply overrides.
            // Playwright defaults also mutate unrelated external pages and can
            // require context management on an otherwise usable CDP endpoint.
            noDefaults: true,
            ...(artifactsDir === undefined ? {} : { artifactsDir }),
        }), commandTimeoutMs, "handshake");
        const cleanup = new PlaywrightScenarioBrowserCleanupOwner({
            closeBrowser: async (disconnectAtBoundary) => {
                let environmentFailure;
                const ownedEnvironment = environmentOwner;
                if (ownedEnvironment !== undefined) {
                    try {
                        await ownedEnvironment.close();
                        environmentOwner = undefined;
                    }
                    catch (cause) {
                        environmentFailure = cause;
                        const browserConnected = browser.isConnected();
                        if (ownedEnvironment.targetClosed || !browserConnected) {
                            // A destroyed target has no remaining emulation state. A lost
                            // transport cannot be retained or retried; release its local
                            // owner so later discovery can establish current target state.
                            environmentOwner = undefined;
                            if (!browserConnected)
                                return;
                        }
                        else if (!ownedEnvironment.restored) {
                            // Keep the live transport and target session for a cleanup
                            // retry while any target override remains.
                            throw cause;
                        }
                    }
                }
                try {
                    await disconnectAtBoundary(() => browser.close());
                    // Once target state is restored, disconnecting the transport is a
                    // definitive fallback for an explicit session detach failure.
                    environmentOwner = undefined;
                }
                catch (browserFailure) {
                    if (environmentFailure !== undefined)
                        throw new AggregateError([environmentFailure, browserFailure], "Attached browser environment cleanup failed");
                    throw browserFailure;
                }
            },
            onSettled: (browserClosed) => {
                if (browserClosed && lease.admission.cleanupOwner === cleanup)
                    lease.admission.cleanupOwner = undefined;
                lease.release();
            },
            removeProfile: artifactsDir === undefined
                ? undefined
                : () => removeDirectory(artifactsDir),
        });
        cleanupOwner = cleanup;
        lease.admission.cleanupOwner = cleanup;
        throwIfScenarioCancelled(signal);
        const target = await withPlaywrightExecutionBoundary(() => findConnectedPage(browser, browserRequest.target_id, signal, commandTimeoutMs, retainCleanup), undefined, signal);
        throwIfScenarioCancelled(signal);
        const configuredEnvironment = await withPlaywrightExecutionBoundary(() => AttachedScenarioEnvironmentOwner.create(target.context, target.page, commandTimeoutMs, retainCleanup), undefined, signal);
        environmentOwner = configuredEnvironment;
        await withPlaywrightExecutionBoundary(() => configuredEnvironment.apply(environment, signal), undefined, signal);
        return {
            ...target,
            browser,
            profilePath: undefined,
            cleanup,
        };
    }
    catch (cause) {
        if (cleanupOwner === undefined) {
            if (scenarioCommandPending(cause) !== undefined) {
                let browserReleased = false;
                let artifactsRemoved = artifactsDir === undefined;
                let leaseReleased = false;
                const releaseLeaseOnce = () => {
                    if (leaseReleased)
                        return;
                    leaseReleased = true;
                    lease.release();
                };
                const ownedArtifactsDir = artifactsDir;
                const late = new AnalysisCleanupLease(async () => {
                    if (!browserReleased) {
                        await releaseLateScenarioCommand(cause);
                        browserReleased = true;
                        releaseLeaseOnce();
                    }
                    if (!artifactsRemoved && ownedArtifactsDir !== undefined) {
                        await removeDirectory(ownedArtifactsDir);
                        artifactsRemoved = true;
                    }
                }, {
                    get cleanupResources() {
                        return [
                            ...(!browserReleased ? ["browser_transport"] : []),
                            ...(!artifactsRemoved ? ["browser_profile"] : []),
                        ];
                    },
                });
                retainCleanup?.(late);
                void late.release().catch(() => undefined);
                throw cause;
            }
            // No browser transport was acquired; release the target admission lease
            // before removing the independent artifacts directory so a directory
            // removal failure cannot deadlock subsequent attaches to this target.
            lease.release();
            if (artifactsDir !== undefined) {
                const ownedArtifactsDir = artifactsDir;
                const cleanup = new AnalysisCleanupLease(() => removeDirectory(ownedArtifactsDir), ["browser_profile"]);
                try {
                    return await failBrowserScenarioOperation(cleanup, cause);
                }
                catch (failure) {
                    if (failure !== cause)
                        retainCleanup?.(cleanup);
                    throw failure;
                }
            }
            throw cause;
        }
        const cleanup = cleanupOwner;
        const recovery = cleanup.cleanupLease;
        try {
            return await failBrowserScenarioOperation(recovery, cause);
        }
        catch (failure) {
            if (failure !== cause)
                retainCleanup?.(recovery);
            throw failure;
        }
    }
};
/** Launch or attach using the caller-selected environment and browser engine. */
export const openPlaywrightScenarioBrowser = async (scenario, environment, options = {}) => {
    throwIfScenarioCancelled(options.signal);
    const platform = options.platform ?? HOST_PLATFORM.platform;
    const removeDirectory = options.removeDirectory ?? defaultRemoveDirectory;
    // Load Playwright only when a scenario opens; MCP startup stays off its module graph.
    const launcher = options.launcher ?? (await import("playwright-core")).chromium;
    const commandTimeoutMs = scenarioCommandTimeoutMs(scenario);
    if (scenario.browser.mode === "connect")
        return openAttachedScenarioBrowser(scenario.browser, scenario.environment, environment, platform, launcher, options.signal, options.retainCleanup, commandTimeoutMs, removeDirectory);
    throwIfScenarioCancelled(options.signal);
    const profilePath = await createScenarioTempDirectory(environment, platform, "rea-browser-scenario-");
    const artifactsDir = join(profilePath, "playwright-artifacts");
    let context;
    const executablePath = scenario.browser.executable_path;
    const headless = scenario.browser.headless;
    const chromiumSandbox = chromiumSandboxEnabled(environment, platform);
    let launchStarted = false;
    try {
        await chmod(profilePath, 0o700);
        await mkdir(artifactsDir, { mode: 0o700 });
        throwIfScenarioCancelled(options.signal);
        launchStarted = true;
        context = await withScenarioCommandDeadline(() => launcher.launchPersistentContext(profilePath, {
            executablePath,
            headless,
            acceptDownloads: false,
            artifactsDir,
            viewport: {
                width: scenario.environment.viewport.width,
                height: scenario.environment.viewport.height,
            },
            deviceScaleFactor: scenario.environment.viewport.device_scale_factor,
            locale: scenario.environment.locale,
            timezoneId: scenario.environment.timezone,
            colorScheme: scenario.environment.color_scheme,
            reducedMotion: scenario.environment.reduced_motion,
            serviceWorkers: scenario.environment.service_workers,
            env: allowedBrowserEnvironment(environment, platform),
            handleSIGHUP: false,
            handleSIGINT: false,
            handleSIGTERM: false,
            timeout: commandTimeoutMs,
            chromiumSandbox,
            // Termux's Chromium cannot create its renderer process through Android's
            // executable boundary and Android lacks a writable /dev/shm.
            args: platform === "android"
                ? ["--single-process", "--disable-dev-shm-usage"]
                : [],
        }), commandTimeoutMs, "launch", undefined, executablePath);
    }
    catch (cause) {
        const cleanup = new AnalysisCleanupLease(async () => {
            await releaseLateScenarioCommand(cause);
            await removeDirectory(profilePath);
        }, ["browser_profile"]);
        // Preserve Playwright's launch diagnostics before the generic provider
        // boundary discards an untyped error. Keep the original cause for late
        // command cleanup and leave typed timeout/cancellation failures intact.
        const primary = launchStarted && !(cause instanceof AnalysisError)
            ? new ProviderAdapterError(PLAYWRIGHT_BROWSER_SCENARIO_PROVIDER_IDENTITY.id, OPERATION, {
                cause,
                userMessage: "The selected browser could not start.",
                remediationAction: chromiumLaunchRemediation(chromiumSandbox),
                diagnostics: {
                    executable_path: executablePath,
                    startup_error: errorMessage(cause),
                },
            })
            : cause;
        try {
            return await failBrowserScenarioOperation(cleanup, primary);
        }
        catch (failure) {
            if (failure !== primary)
                options.retainCleanup?.(cleanup);
            throw failure;
        }
    }
    const cleanup = new PlaywrightScenarioBrowserCleanupOwner({
        closeBrowser: async (disconnectAtBoundary) => {
            await disconnectAtBoundary(() => context.close());
        },
        removeProfile: () => removeDirectory(profilePath),
    });
    try {
        throwIfScenarioCancelled(options.signal);
        const browser = context.browser();
        if (browser === null)
            throw new BrowserObservationError(OPERATION, "protocol_error");
        const page = context.pages()[0] ?? (await context.newPage());
        throwIfScenarioCancelled(options.signal);
        return {
            context,
            page,
            browser,
            profilePath,
            cleanup,
        };
    }
    catch (cause) {
        const recovery = cleanup.cleanupLease;
        try {
            return await failBrowserScenarioOperation(recovery, cause);
        }
        catch (failure) {
            if (failure !== cause)
                options.retainCleanup?.(recovery);
            throw failure;
        }
    }
};
