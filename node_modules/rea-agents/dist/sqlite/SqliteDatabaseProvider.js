import { finalizedResult, runOwned } from "../providers/runOwned.js";
import { providerCleanupErrorFromFailures } from "../domain/analysisErrorCleanup.js";
import { createAnalysisExecution, } from "../ports/AnalysisProvider.js";
import { classifyProviderFailure } from "../providers/classifyProviderFailure.js";
import { ArtifactResourceScope, ArtifactReaderFailure, bindArtifactFileCleanup, } from "../resources/index.js";
import { AnalysisCleanupRelease } from "../domain/analysisCleanupRelease.js";
import { analysisErrorWithCancellation } from "../domain/analysisErrorCancellation.js";
import { AnalysisOutputError, AnalysisResourceConstraintError, cancelledBy, OwnerCancellation, } from "../domain/analysisErrorCore.js";
import { projectAnalysisError } from "../domain/analysisErrorProjection.js";
import { createAnalysisExecutionEvidence } from "../domain/analysisObservation.js";
import { ProviderCleanupError } from "../domain/providerCleanupError.js";
import { err, ok } from "../domain/result.js";
import { inspectSqliteDatabaseInputSchema, sqliteDatabaseSchema, DEFAULT_SQLITE_WORKER_TIMEOUT_MS, sqliteInspectionParameters, } from "../domain/sqlite/sqliteDatabase.js";
import { SQLITE_PROVIDER_IDENTITY } from "../domain/sqlite/SqliteProviderIdentity.js";
import { analysisInputErrorFromIssues } from "../domain/inputIssueProjection.js";
import { PrivateRuntimeRoot } from "../process/PrivateRuntimeRoot.js";
import { OwnedCommandFailure, ownedCommandResources, } from "../process/OwnedCommand.js";
import { createSqliteCleanupError, sqliteDatabaseDialect, } from "./SqliteDatabaseFailures.js";
import { captureSqliteDatabaseSnapshot } from "./SqliteDatabaseSnapshot.js";
import { SQLITE_DATABASE_LIMITS } from "./SqliteDatabaseLimits.js";
import { executeSqliteDatabaseWorker, sqliteReplyFinalizationFailure, } from "./SqliteDatabaseWorkerExecution.js";
import { errorMessage } from "../kernel/errorMessage.js";
const operation = "inspect_sqlite_database";
const sqliteDatabaseEnvelopeSchema = sqliteDatabaseSchema.pick({
    artifact: true,
    wal: true,
    worker_timeout_ms: true,
});
/** Keep each cleanup failure available alongside its published diagnostics. */
const sqliteCleanupFailures = (failures) => providerCleanupErrorFromFailures(SQLITE_PROVIDER_IDENTITY.id, failures, { failures: failures.map((failure) => projectAnalysisError(failure)) }, { operation, message: "SQLite cleanup failures" });
/** The runtime root a retained cleanup still owns. */
const sqliteRootFailure = (root) => new ProviderCleanupError(SQLITE_PROVIDER_IDENTITY.id, [root.path], { reason: "SQLite runtime root cleanup remains unresolved." }, { operation });
/** Inspect a provider-owned copy through a cancellable SQLite child, without source writes. */
export class SqliteDatabaseProvider {
    environment;
    launcher;
    createRuntime;
    #active = new Set();
    #artifactResources = new ArtifactResourceScope();
    #pendingCleanup = new Map();
    #closed = false;
    #closePromise;
    #retryPromise;
    constructor(environment = process.env, launcher, createRuntime = () => PrivateRuntimeRoot.create({ prefix: "rea-sqlite-database-" })) {
        this.environment = environment;
        this.launcher = launcher;
        this.createRuntime = createRuntime;
    }
    /** Return exact original DB/WAL identities and current schema/selected committed rows. */
    async inspect(input, options) {
        if (options?.signal?.aborted)
            return err(cancelledBy(operation, options.signal));
        if (this.#closed)
            return err(cancelledBy(operation, OwnerCancellation.ownerClosed));
        if (this.#active.size >= SQLITE_DATABASE_LIMITS.concurrentInspections)
            return err(new AnalysisResourceConstraintError(operation, "capacity", "SQLite inspection capacity is occupied. Retry after an active inspection completes.", {
                active_inspections: this.#active.size,
                max_concurrent_inspections: SQLITE_DATABASE_LIMITS.concurrentInspections,
            }, {
                // Occupied slots are measured capacity, not a request over a budget.
                measuredExhaustion: true,
                remediationAction: `The concurrent SQLite inspection allowance is ${String(SQLITE_DATABASE_LIMITS.concurrentInspections)}. This release has no runtime override. Waiting for an active inspection to finish can free a slot. worker_timeout_ms does not raise it. Retry after an active SQLite inspection completes.`,
            }));
        const inspection = this.#artifactResources
            .run(() => this.#inspect(input, options))
            .catch((cause) => err(classifyProviderFailure(cause, sqliteDatabaseDialect(input.path, "artifact-read", options?.signal))));
        this.#active.add(inspection);
        try {
            return await inspection;
        }
        finally {
            this.#active.delete(inspection);
        }
    }
    /** Await inspections and retry retained descriptors, workers, and snapshot roots. */
    close() {
        this.#closed = true;
        this.#closePromise ??= Promise.allSettled(this.#active)
            .then(async () => {
            let descriptorFailure;
            try {
                await this.#artifactResources.close();
            }
            catch (cause) {
                const cleanup = ArtifactReaderFailure.cleanupObservation(cause, "SQLite artifact descriptors");
                descriptorFailure = new ProviderCleanupError(SQLITE_PROVIDER_IDENTITY.id, cleanup.resources, { reason: cleanup.reason }, { operation, cause });
                bindArtifactFileCleanup(cause, descriptorFailure);
            }
            const cleaned = await this.#retryCleanup();
            if (descriptorFailure !== undefined && !cleaned.ok) {
                throw sqliteCleanupFailures([descriptorFailure, cleaned.error]);
            }
            if (descriptorFailure !== undefined)
                throw descriptorFailure;
            if (!cleaned.ok)
                throw cleaned.error;
        })
            .catch((cause) => {
            this.#closePromise = undefined;
            throw cause;
        });
        return this.#closePromise;
    }
    #retryCleanup() {
        this.#retryPromise ??= this.#cleanupPending().finally(() => {
            this.#retryPromise = undefined;
        });
        return this.#retryPromise;
    }
    async #cleanupPending() {
        const failures = [];
        for (const [root, pending] of [...this.#pendingCleanup]) {
            if (pending.process !== undefined) {
                const stopped = await pending.process.stop();
                if (stopped.status === "incomplete" || stopped.status === "not-owned") {
                    const reason = stopped.status === "incomplete"
                        ? stopped.reason
                        : "SQLite worker ownership remains unresolved.";
                    const failure = sqliteCleanupFailure([
                        pending.process.launch.ownership?.runId ?? "owned-sqlite-worker",
                        root.path,
                    ], reason, pending.result, pending.input, pending.output);
                    failure.bindCleanupDependencies([pending.processFailure, pending.rootFailure].filter((dependency) => dependency !== undefined));
                    failures.push(failure);
                    continue;
                }
                pending.process = undefined;
                pending.processRelease.confirm();
            }
            const cleaned = await cleanupSqliteRoot(root, pending.result, pending.input, pending.output);
            if (cleaned.ok) {
                pending.rootRelease.confirm();
                this.#pendingCleanup.delete(root);
            }
            else {
                cleaned.error.bindCleanupDependencies([pending.rootFailure]);
                failures.push(cleaned.error);
            }
        }
        if (failures.length === 1 && failures[0] !== undefined)
            return err(failures[0]);
        return failures.length === 0
            ? ok(null)
            : err(sqliteCleanupFailures(failures));
    }
    async #inspect(input, options) {
        let root;
        let processOwner;
        let processCleanup;
        let retainedOutput;
        let phase = "configuration";
        let result;
        const workerTimeoutMs = input.worker_timeout_ms ?? DEFAULT_SQLITE_WORKER_TIMEOUT_MS;
        try {
            if (options?.signal?.aborted)
                throw cancelledBy(operation, options.signal);
            validateSqliteInput(input);
            const retired = await this.#retryCleanup();
            if (!retired.ok)
                return retired;
            if (options?.signal?.aborted)
                throw cancelledBy(operation, options.signal);
            if (this.#closed)
                throw cancelledBy(operation, OwnerCancellation.ownerClosed);
            root = await this.createRuntime();
            phase = "artifact-read";
            const snapshot = await captureSqliteDatabaseSnapshot(input.path, root.path, this.#artifactResources, options?.signal, undefined, input.producer_limits?.input_bytes);
            phase = "worker";
            const completed = await executeSqliteDatabaseWorker({
                input,
                root: root.path,
                snapshotPath: snapshot.snapshotPath,
                timeoutMs: workerTimeoutMs,
                environment: this.environment,
                resourceScope: this.#artifactResources,
                ...(this.launcher === undefined ? {} : { launcher: this.launcher }),
                ...(options?.signal === undefined ? {} : { signal: options.signal }),
                captured: (output) => {
                    retainedOutput = output;
                },
                retainCleanup: (owner, result) => {
                    processOwner = owner;
                    processCleanup = result;
                },
            });
            const validated = sqliteDatabaseEnvelopeSchema.safeParse({
                artifact: snapshot.artifact,
                wal: snapshot.wal,
                worker_timeout_ms: workerTimeoutMs,
            });
            if (!validated.success)
                throw sqliteReplyFinalizationFailure(new AnalysisOutputError(operation, "SQLite worker report dimensions or identity fields are invalid", retainedOutput === undefined
                    ? undefined
                    : { capturedOutput: retainedOutput }), completed.finalization);
            const execution = createSqliteObservation({ ...validated.data, ...completed.inspection }, input.path);
            result =
                completed.finalization === undefined
                    ? ok(execution)
                    : err(completed.finalization.retainPartialObservation(completedSqliteEvidence(input, execution)));
        }
        catch (cause) {
            // A failure rethrown after retainCleanup carries no owner of its own;
            // keep the retained worker instead of discarding it.
            if (cause instanceof OwnedCommandFailure &&
                cause.cleanupOwner !== undefined)
                processOwner = cause.cleanupOwner;
            const failure = classifyProviderFailure(cause, sqliteDatabaseDialect(input.path, phase, options?.signal, workerTimeoutMs));
            retainedOutput ??= failure.capturedOutput;
            result = err(failure);
        }
        if (root !== undefined && processOwner !== undefined) {
            // This branch keeps the worker instead of finalizing through runOwned;
            // retain a late caller cancellation as runOwned would.
            const signal = options?.signal;
            const withLateCancellation = (failure) => signal?.aborted === true
                ? analysisErrorWithCancellation(failure, cancelledBy(operation, signal))
                : failure;
            const ownership = processOwner.launch.ownership;
            const rootRelease = new AnalysisCleanupRelease();
            const rootFailure = rootRelease.bind(sqliteRootFailure(root));
            const processReason = processCleanup?.reason ?? "SQLite worker cleanup remains unresolved.";
            const processRelease = new AnalysisCleanupRelease();
            const processFailure = processRelease.bind(new ProviderCleanupError(SQLITE_PROVIDER_IDENTITY.id, ownership === undefined
                ? ["owned-sqlite-worker"]
                : ownedCommandResources(ownership), { reason: processReason }, { operation }));
            this.#pendingCleanup.set(root, {
                input,
                result,
                output: retainedOutput,
                rootFailure,
                rootRelease,
                processFailure,
                processRelease,
                process: processOwner,
            });
            if (processCleanup !== undefined) {
                const failure = sqliteCleanupFailure(ownership === undefined
                    ? ["owned-sqlite-worker", root.path]
                    : ownedCommandResources(ownership, root.path), processCleanup.reason, result, input, retainedOutput, processCleanup.cleanupResult === undefined
                    ? undefined
                    : {
                        ...(processCleanup.cleanupResult.failures === undefined
                            ? {}
                            : {
                                failures: processCleanup.cleanupResult.failures.map((failure) => ({ ...failure })),
                            }),
                        ...(processCleanup.cleanupResult.unverified === undefined
                            ? {}
                            : {
                                unverified: processCleanup.cleanupResult.unverified.map((process) => ({ ...process })),
                            }),
                    });
                failure.bindCleanupDependencies([processFailure, rootFailure]);
                return err(withLateCancellation(failure));
            }
            if (!result.ok) {
                result.error.bindCleanupDependencies([processFailure, rootFailure]);
                return err(withLateCancellation(result.error));
            }
            const failure = sqliteCleanupFailure([
                ...(ownership === undefined
                    ? ["owned-sqlite-worker"]
                    : ownedCommandResources(ownership)),
                root.path,
            ], processReason, result, input, retainedOutput);
            failure.bindCleanupDependencies([processFailure, rootFailure]);
            return err(withLateCancellation(failure));
        }
        const finalized = await runOwned(async () => result, {
            providerId: SQLITE_PROVIDER_IDENTITY.id,
            operation,
            signal: options?.signal,
            partial: (execution) => completedSqliteEvidence(input, execution),
            cleanupFailureBeforeCancellation: true,
            close: async () => {
                if (root === undefined)
                    return;
                const cleaned = await cleanupSqliteRoot(root, result, input, retainedOutput);
                if (cleaned.ok)
                    return;
                const rootRelease = new AnalysisCleanupRelease();
                const rootFailure = rootRelease.bind(sqliteRootFailure(root));
                cleaned.error.bindCleanupDependencies([rootFailure]);
                this.#pendingCleanup.set(root, {
                    input,
                    result,
                    output: retainedOutput,
                    rootFailure,
                    rootRelease,
                    processFailure: undefined,
                    processRelease: new AnalysisCleanupRelease(),
                    process: undefined,
                });
                throw cleaned.error;
            },
            // The SQLite adapter already owns a compact cleanup envelope with its
            // primary diagnostic and exact root release claim.
            composeCleanupFailure: (_primary, cleanup) => cleanup,
        });
        return finalizedResult(finalized);
    }
}
const createSqliteObservation = (report, path) => {
    const locations = [
        { kind: "artifact-path", path },
    ];
    if (report.wal !== null)
        locations.push({ kind: "artifact-path", path: report.wal.path });
    return createAnalysisExecution(report, { ...SQLITE_PROVIDER_IDENTITY, version: `SQLite ${report.engine.version}` }, {
        rawResult: null,
        subject: { path, format: "file", sha256: report.artifact.sha256 },
        locations,
        limitations: report.limitations,
    });
};
const cleanupSqliteRoot = async (root, result, input, output) => {
    try {
        await root.close();
        return ok(null);
    }
    catch (cause) {
        return err(sqliteCleanupFailure([root.path], errorMessage(cause), result, input, output, undefined, cause));
    }
};
const sqliteCleanupFailure = (resources, reason, result, input, output, details, cause) => {
    const partialObservation = result.ok
        ? completedSqliteEvidence(input, result.value)
        : result.error.partialObservation;
    return createSqliteCleanupError(resources, {
        ...details,
        reason,
    }, {
        ...(output === undefined ? {} : { capturedOutput: output }),
        ...(result.ok ? {} : { cleanupPrimary: result.error }),
        ...(cause === undefined ? {} : { cause }),
        ...(partialObservation === undefined ? {} : { partialObservation }),
    });
};
const completedSqliteEvidence = (input, execution) => createAnalysisExecutionEvidence(operation, sqliteInspectionParameters(input), execution, "observed");
const validateSqliteInput = (input) => {
    const parsed = inspectSqliteDatabaseInputSchema.safeParse(input);
    if (!parsed.success)
        throw analysisInputErrorFromIssues(operation, parsed.error.issues, input, {
            cause: parsed.error,
        });
};
