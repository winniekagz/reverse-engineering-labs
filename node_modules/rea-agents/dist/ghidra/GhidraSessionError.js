var _a;
import { analysisErrorWithCleanupDependencies } from "../domain/analysisErrorCleanup.js";
import { AnalysisError, } from "../domain/analysisErrorBase.js";
import { DarwinProcessOwnershipInspectionError } from "../process/DarwinProcessRunTokenReader.js";
import { utf8HeadExcerpt } from "../domain/utf8HeadExcerpt.js";
import { isGhidraByteSearchCursorMismatch } from "./GhidraByteSearchCursorFailure.js";
import { ghidraFileOffsetOutcome } from "./GhidraFileOffsetFailure.js";
import { GhidraAdmissionError } from "./GhidraAdmissionError.js";
import { GhidraCheckpointBusyError, GhidraCheckpointSupersededError, } from "./GhidraCheckpoint.js";
import { GhidraLaunchSupportError } from "./GhidraJavaLaunch.js";
import { GhidraLaunchError, GHIDRA_LAUNCH_COMMAND_OUTPUT_BYTES, } from "./GhidraLauncher.js";
const MAX_CAUSE_DEPTH = 3;
const MAX_CAUSE_MESSAGE_BYTES = 2 * 1024;
const MAX_CAUSE_FIELD_BYTES = 1024;
const MAX_COMPILER_STDERR_BYTES = 8 * 1024;
const MAX_COMMAND_OUTPUT_BYTES = 8 * 1024;
/** Message of the failure raised when the provider startup deadline elapses. */
export const GHIDRA_STARTUP_DEADLINE_ELAPSED = "Ghidra startup deadline elapsed";
/**
 * Whether the bridge reports that it stopped the request because its monitor
 * was cancelled: `decompile_cancelled` from the native decompiler, or
 * `request_cancelled` from a cancellation check elsewhere in the handler.
 */
export const isGhidraRemoteCancellation = (failure) => failure.kind === "remote" &&
    (failure.remoteCode === "decompile_cancelled" ||
        failure.remoteCode === "request_cancelled");
/** Provider-owned failure with bounded, token-redacted local diagnostics. */
export class GhidraSessionError extends Error {
    kind;
    diagnostics;
    timeoutMs;
    remoteCode;
    cleanupFailure;
    cancellation;
    configurationFailure;
    partialObservation;
    concurrentCancellation;
    /** Read failures that do not own cleanup, kept beside the primary outcome. */
    #secondaryFailures = [];
    constructor(kind, message, diagnostics = {}, options = {}) {
        super(message, options);
        this.kind = kind;
        this.name = "GhidraSessionError";
        this.diagnostics = structuredClone(diagnostics);
        this.timeoutMs = options.timeoutMs;
        this.remoteCode = options.remoteCode;
        this.cleanupFailure = options.cleanupFailure;
        this.cancellation = options.cancellation;
        this.configurationFailure = options.configurationFailure;
        this.partialObservation = options.partialObservation;
        this.concurrentCancellation = options.concurrentCancellation;
    }
    /** Failures recorded beside this outcome that do not own its cleanup. */
    get secondaryFailures() {
        return [...this.#secondaryFailures];
    }
    /** Keep a non-cleanup fact, such as a manifest read that opened no handle. */
    retainSecondaryFailure(failure) {
        this.#secondaryFailures.push(failure);
        return this;
    }
    /** Refresh diagnostics without discarding owned failure or cleanup facts. */
    withDiagnostics(diagnostics, message = this.message) {
        return this.#copy(diagnostics, this.cleanupFailure, message);
    }
    /** Join cleanup uncertainty, following both exact owners through later retry. */
    withCleanupFailure(cleanup, diagnostics = this.diagnostics) {
        const combined = this.cleanupFailure === undefined || this.cleanupFailure === cleanup
            ? cleanup
            : analysisErrorWithCleanupDependencies(this.cleanupFailure, cleanup);
        return this.#copy(diagnostics, combined);
    }
    /** Retain caller-safe completed facts without serializing snapshot byte buffers. */
    withPartialObservation(observation) {
        return this.#copy(this.diagnostics, this.cleanupFailure, this.message, observation);
    }
    /**
     * Keep this failure primary while recording that caller cancellation closed
     * the session before it settled, so projections do not promise reuse.
     */
    withConcurrentCancellation(cancellation) {
        return this.#copy({ ...this.diagnostics, session_closed_by_cancellation: true }, this.cleanupFailure, this.message, this.partialObservation, cancellation);
    }
    #copy(diagnostics, cleanupFailure, message = this.message, partialObservation = this.partialObservation, concurrentCancellation = this.concurrentCancellation) {
        const copied = new _a(this.kind, message, diagnostics, {
            ...(Object.hasOwn(this, "cause") ? { cause: this.cause } : {}),
            ...(this.cancellation === undefined
                ? {}
                : { cancellation: this.cancellation }),
            ...(this.configurationFailure === undefined
                ? {}
                : { configurationFailure: this.configurationFailure }),
            ...(this.timeoutMs === undefined ? {} : { timeoutMs: this.timeoutMs }),
            ...(this.remoteCode === undefined ? {} : { remoteCode: this.remoteCode }),
            ...(cleanupFailure === undefined ? {} : { cleanupFailure }),
            ...(partialObservation === undefined ? {} : { partialObservation }),
            ...(concurrentCancellation === undefined
                ? {}
                : { concurrentCancellation }),
        });
        // A diagnostic refresh is not a new failure. Secondary facts recorded
        // on this error, such as a manifest read that failed without owning
        // cleanup, stay with the copy.
        for (const secondary of this.secondaryFailures)
            copied.retainSecondaryFailure(secondary);
        return copied;
    }
}
_a = GhidraSessionError;
/** Build a session failure while preserving bounded remote failure metadata. */
const createGhidraSessionError = (failure) => new GhidraSessionError(failure.kind, failure.message, {
    ...failure.diagnostics,
    failure_kind: failure.kind,
    failure_message: failure.message,
    ...(failure.remoteCode === undefined
        ? {}
        : {
            remote_code: failure.redact(failure.remoteCode),
            remote_message: failure.message,
        }),
}, {
    ...(failure.cancellation === undefined
        ? {}
        : { cancellation: failure.cancellation }),
    ...(failure.cause === undefined ? {} : { cause: failure.cause }),
    ...(failure.configurationFailure === undefined
        ? {}
        : { configurationFailure: failure.configurationFailure }),
    ...(failure.timeoutMs === undefined
        ? {}
        : { timeoutMs: failure.timeoutMs }),
    ...(failure.remoteCode === undefined
        ? {}
        : { remoteCode: failure.remoteCode }),
});
/** Bridge refusals of caller C text over a bound on Ghidra's uncancellable parser. */
export const GHIDRA_C_PARSER_LIMIT_CODES = [
    "signature_length_limit",
    "declarations_length_limit",
    "parenthesis_depth_limit",
    "type_depth_limit",
];
export const isGhidraCParserLimitCode = (code) => GHIDRA_C_PARSER_LIMIT_CODES.includes(code);
export const isGhidraTypeEditRefusalCode = (code) => code === "invalid_function_signature" ||
    code === "unknown_data_type" ||
    code === "ambiguous_data_type" ||
    code === "invalid_type_declarations" ||
    code === "data_type_conflict" ||
    code === "conflicting_type_definitions";
/** Bridge input failures share classification with their domain error projection. */
export const isGhidraInputFailureCode = (code) => code === "invalid_request" ||
    code === "invalid_regex_pattern" ||
    code === "not_found" ||
    code === "procedure_not_found" ||
    code === "file_offset_unmapped" ||
    code === "procedure_ambiguous" ||
    code === "file_offset_ambiguous" ||
    code === "ambiguous";
/** Bind session-failure construction to its causal diagnostic scope. */
/**
 * Ghidra lifecycle errors that carry a cleanup failure beside their own
 * outcome. Every consumer of a raw cause recognizes carriers here, so one
 * carrier type cannot be read by one consumer and missed by another.
 */
const GHIDRA_CLEANUP_CARRIERS = [
    DarwinProcessOwnershipInspectionError,
    GhidraLaunchError,
    GhidraCheckpointSupersededError,
    GhidraCheckpointBusyError,
];
export const isGhidraCleanupCarrier = (cause) => GHIDRA_CLEANUP_CARRIERS.some((carrier) => cause instanceof carrier);
export const bindGhidraSessionFailure = (diagnostics, redact = (value) => value) => (kind, message, cause, options = {}) => {
    const failure = createGhidraSessionError({
        kind,
        message: redact(message),
        diagnostics: {
            ...diagnostics(kind === "remote" &&
                (isGhidraInputFailureCode(options.remoteCode) ||
                    options.remoteCode === "invalid_function_name" ||
                    isGhidraTypeEditRefusalCode(options.remoteCode) ||
                    isGhidraCParserLimitCode(options.remoteCode) ||
                    ghidraFileOffsetOutcome(options.remoteCode) !== undefined ||
                    isGhidraByteSearchCursorMismatch(options.remoteCode))
                ? "request"
                : "session"),
            ...(cause === undefined
                ? {}
                : { failure_cause: describeCause(cause, redact) }),
        },
        redact,
        ...(cause === undefined ? {} : { cause }),
        ...options,
    });
    const cleanup = isGhidraCleanupCarrier(cause)
        ? cause.cleanupFailure
        : cause instanceof AnalysisError && cause.cleanupIncomplete
            ? cause
            : undefined;
    return cleanup === undefined
        ? failure
        : failure.withCleanupFailure(cleanup);
};
const describeCause = (cause, redact, depth = 0) => {
    if (cause instanceof Error) {
        return describeErrorCause(cause, redact, depth);
    }
    if (typeof cause === "string") {
        const message = utf8HeadExcerpt(redact(cause), MAX_CAUSE_MESSAGE_BYTES);
        return {
            type: "string",
            message: message.text,
            ...(message.truncated ? { message_truncated: true } : {}),
        };
    }
    if (cause === null || typeof cause === "boolean")
        return { type: cause === null ? "null" : "boolean", value: cause };
    if (typeof cause === "number" && Number.isFinite(cause))
        return { type: "number", value: cause };
    return { type: typeof cause };
};
const describeErrorCause = (cause, redact, depth) => {
    const message = utf8HeadExcerpt(redact(cause.message), MAX_CAUSE_MESSAGE_BYTES);
    const name = utf8HeadExcerpt(redact(cause.name), MAX_CAUSE_FIELD_BYTES);
    return {
        name: name.text,
        ...(name.truncated ? { name_truncated: true } : {}),
        message: message.text,
        ...(message.truncated ? { message_truncated: true } : {}),
        ...causeCode(cause, redact),
        ...causeAdmissionDetail(cause, redact),
        ...causeSignal(cause, redact),
        ...causeCommandOutcome(cause, redact),
        ...causeCompilerOutcome(cause, redact),
        ...causeLaunchOutcome(cause, redact),
        ...causeLaunchRollback(cause, redact, depth),
        ...nestedErrorCause(cause, redact, depth),
    };
};
const causeCommandOutcome = (cause, redact) => {
    if (!(cause instanceof GhidraLaunchSupportError))
        return {};
    const outcome = cause.outcome;
    if (outcome === undefined)
        return {};
    const stdout = utf8HeadExcerpt(redact(outcome.stdout, outcome.outputTruncated !== false), MAX_COMMAND_OUTPUT_BYTES);
    const stderr = utf8HeadExcerpt(redact(outcome.stderr, outcome.outputTruncated !== false), MAX_COMMAND_OUTPUT_BYTES);
    return {
        command_outcome: {
            stdout: stdout.text,
            stderr: stderr.text,
            stdoutBytes: outcome.stdoutBytes ?? Buffer.byteLength(outcome.stdout),
            stderrBytes: outcome.stderrBytes ?? Buffer.byteLength(outcome.stderr),
            stdoutTruncated: stdout.truncated,
            stderrTruncated: stderr.truncated,
            outputTruncated: outcome.outputTruncated,
            killed: outcome.killed,
        },
    };
};
const causeAdmissionDetail = (cause, redact) => {
    if (!(cause instanceof GhidraAdmissionError) || cause.detail === undefined)
        return {};
    const detail = {};
    for (const [key, value] of Object.entries(cause.detail)) {
        if (typeof value === "number") {
            detail[key] = value;
            continue;
        }
        const bounded = utf8HeadExcerpt(redact(value), MAX_CAUSE_FIELD_BYTES);
        detail[key] = bounded.text;
    }
    return { detail };
};
const causeCode = (cause, redact) => {
    const code = "code" in cause ? cause.code : undefined;
    if (typeof code === "string") {
        const bounded = utf8HeadExcerpt(redact(code), MAX_CAUSE_FIELD_BYTES);
        return {
            code: bounded.text,
            ...(bounded.truncated ? { code_truncated: true } : {}),
        };
    }
    if (typeof code === "number" && Number.isFinite(code))
        return { code };
    return {};
};
const causeSignal = (cause, redact) => {
    const signal = "signal" in cause ? cause.signal : undefined;
    if (typeof signal === "string") {
        const bounded = utf8HeadExcerpt(redact(signal), MAX_CAUSE_FIELD_BYTES);
        return {
            signal: bounded.text,
            ...(bounded.truncated ? { signal_truncated: true } : {}),
        };
    }
    if (signal === null)
        return { signal: null };
    return {};
};
const causeCompilerOutcome = (cause, redact) => {
    if (!(cause instanceof DarwinProcessOwnershipInspectionError))
        return {};
    const outcome = cause.compilerOutcome;
    if (outcome === undefined)
        return {};
    const stderr = utf8HeadExcerpt(redact(outcome.stderr), MAX_COMPILER_STDERR_BYTES);
    const code = boundedCompilerField(outcome.code, redact);
    const signal = boundedCompilerField(outcome.signal, redact);
    return {
        compiler_outcome: {
            ...outcome,
            code: code.value,
            signal: signal.value,
            stderr: stderr.text,
            stderrTruncated: outcome.stderrTruncated || stderr.truncated,
            ...(code.truncated ? { codeTruncated: true } : {}),
            ...(signal.truncated ? { signalTruncated: true } : {}),
        },
    };
};
const boundedCompilerField = (value, redact) => {
    if (typeof value !== "string")
        return { value, truncated: false };
    const bounded = utf8HeadExcerpt(redact(value), MAX_CAUSE_FIELD_BYTES);
    return { value: bounded.text, truncated: bounded.truncated };
};
/** Project the producer's tagged rollback facts independently of the primary cause. */
const causeLaunchRollback = (cause, redact, depth) => {
    if (!(cause instanceof GhidraLaunchError) ||
        cause.rollbackFailure === undefined)
        return {};
    const rollback = cause.rollbackFailure;
    if (rollback.kind === "rejected")
        return {
            rollback_failure: {
                kind: rollback.kind,
                ...(depth >= MAX_CAUSE_DEPTH
                    ? { cause_truncated: true }
                    : { cause: describeCause(rollback.cause, redact, depth + 1) }),
            },
        };
    const result = rollback.result;
    const reason = utf8HeadExcerpt(redact(result.reason), MAX_CAUSE_MESSAGE_BYTES);
    const diagnostic = (value) => {
        if (value === undefined)
            return {};
        const bounded = utf8HeadExcerpt(redact(value), MAX_CAUSE_MESSAGE_BYTES);
        return {
            diagnostic: bounded.text,
            ...(bounded.truncated ? { diagnostic_truncated: true } : {}),
        };
    };
    // Share one member-evidence budget, matching a retained launcher-command stream.
    // Keep the complete typed result on GhidraLaunchError for the process owner.
    let remainingBytes = GHIDRA_LAUNCH_COMMAND_OUTPUT_BYTES;
    const members = (values, project) => {
        const rows = [];
        for (const value of values) {
            const row = project(value);
            const bytes = Buffer.byteLength(JSON.stringify(row)) + (rows.length === 0 ? 0 : 1);
            if (bytes > remainingBytes)
                break;
            remainingBytes -= bytes;
            rows.push(row);
        }
        return { rows, omitted: values.length - rows.length };
    };
    const failures = result.failures === undefined
        ? undefined
        : members(result.failures, (failure) => ({
            pid: failure.pid,
            reason: failure.reason,
            ...diagnostic(failure.diagnostic),
        }));
    const unverified = result.unverified === undefined
        ? undefined
        : members(result.unverified, (member) => ({
            pid: member.pid,
            ...diagnostic(member.diagnostic),
        }));
    return {
        rollback_failure: {
            kind: rollback.kind,
            result: {
                cleaned: false,
                reason: reason.text,
                ...(reason.truncated ? { reason_truncated: true } : {}),
                ...(failures === undefined
                    ? {}
                    : {
                        failures: failures.rows,
                        ...(failures.omitted === 0
                            ? {}
                            : { failures_omitted: failures.omitted }),
                    }),
                ...(unverified === undefined
                    ? {}
                    : {
                        unverified: unverified.rows,
                        ...(unverified.omitted === 0
                            ? {}
                            : { unverified_omitted: unverified.omitted }),
                    }),
            },
        },
    };
};
/** Retain a launch failure's launcher command outcome in its cause envelope. */
const causeLaunchOutcome = (cause, redact) => {
    if (!(cause instanceof GhidraLaunchError))
        return {};
    const launchSupport = cause.launchSupport.length === 0
        ? {}
        : {
            launch_support: cause.launchSupport.map((output) => ({
                ...output,
                stderr: redact(output.stderr),
            })),
        };
    // A failed LaunchSupport helper reports its own command outcome in the
    // nested cause; earlier helper warnings still belong to this launch.
    if (cause.cause instanceof GhidraLaunchSupportError)
        return launchSupport;
    const output = cause.capturedOutput;
    if (output === undefined)
        return launchSupport;
    const stdout = utf8HeadExcerpt(redact(output.stdout), GHIDRA_LAUNCH_COMMAND_OUTPUT_BYTES);
    const stderr = utf8HeadExcerpt(redact(output.stderr), GHIDRA_LAUNCH_COMMAND_OUTPUT_BYTES);
    const truncated = output.truncated || stdout.truncated || stderr.truncated;
    return {
        ...launchSupport,
        launch_outcome: {
            stdout: stdout.text,
            stderr: stderr.text,
            truncated,
            ...(output.stdout_bytes === undefined
                ? {}
                : { stdout_bytes: output.stdout_bytes }),
            ...(output.stderr_bytes === undefined
                ? {}
                : { stderr_bytes: output.stderr_bytes }),
            ...(output.exit_code === undefined
                ? {}
                : { exit_code: output.exit_code }),
            ...(output.signal === undefined ? {} : { signal: output.signal }),
        },
    };
};
const nestedErrorCause = (cause, redact, depth) => {
    if (!("cause" in cause))
        return {};
    if (depth >= MAX_CAUSE_DEPTH)
        return { cause_truncated: true };
    return { cause: describeCause(cause.cause, redact, depth + 1) };
};
