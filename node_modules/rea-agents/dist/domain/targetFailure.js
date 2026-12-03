/**
 * Why a target could not be read: one owned fact, raised once by the format
 * or filesystem owner that established it. Wrappers carry it unchanged.
 *
 * `failure_kind` is the primary machine identifier (RFC 9457's problem type).
 * The coarse `code`, its `category`, the `retry` hint, the recovery and the
 * `details` are all derived from the kind by {@link TARGET_FAILURE_PROJECTIONS}
 * and {@link targetFailureDetails}. See `docs/reference/target-failures.md`.
 *
 * The model describes the target. A caller's cancellation and an admission
 * limit describe the operation, so they keep their own error types
 * (`AnalysisCancelledError`, `AnalysisResourceConstraintError`).
 *
 * Identifiers are lower-case ASCII in American spelling.
 *
 * Areas migrate onto this model one at a time (#14239). The declarative
 * conformance registry under `tests/support/targetFailure/` lists every
 * migrated reader with a fixture per kind. When the last area has migrated,
 * a guard script rejects any other reason vocabulary.
 */
/** Every kind, in the order the error reference lists them. */
export const TARGET_FAILURE_KINDS = [
    "selection",
    "unrecognized",
    "unsupported",
    "malformed",
    "truncated",
    "integrity",
    "conflict",
    "changed",
    "access",
    "io",
];
/**
 * A format owner's refusal of the bytes it read: they are not that format at
 * all, they break or end inside a structure of the format, or they use a form
 * outside the owner's coverage.
 */
export const FORMAT_TARGET_FAILURE_KINDS = [
    "unrecognized",
    "malformed",
    "truncated",
    "unsupported",
];
/**
 * Whether a reason is a format owner's refusal, which carries the owner's
 * facts. The one list every wrapper consults, so a new kind cannot be carried
 * by some wrappers and dropped by others.
 */
export const isFormatTargetFailureKind = (kind) => FORMAT_TARGET_FAILURE_KINDS.includes(kind);
/**
 * The single projection table. No two codes cover unrelated caller actions:
 * the four target refusals share `unsupported_target` because each needs a
 * different target or tool, and their `failure_kind` says which.
 */
export const TARGET_FAILURE_PROJECTIONS = {
    selection: {
        title: "Unselectable",
        code: "invalid_request",
        category: "invalid_input",
        retry: "after_change",
        recovery: "fix_request",
    },
    unrecognized: {
        title: "Unrecognized",
        code: "unsupported_target",
        category: "unsupported_target",
        retry: "none",
        recovery: "choose_another_tool",
    },
    unsupported: {
        title: "Unsupported",
        code: "unsupported_target",
        category: "unsupported_target",
        retry: "none",
        recovery: "choose_another_tool",
    },
    malformed: {
        title: "Malformed",
        code: "unsupported_target",
        category: "unsupported_target",
        retry: "none",
        recovery: "choose_another_target",
    },
    truncated: {
        title: "Truncated",
        code: "unsupported_target",
        category: "unsupported_target",
        retry: "none",
        recovery: "reacquire_complete_file",
    },
    integrity: {
        title: "Integrity-mismatched",
        code: "target_integrity_mismatch",
        category: "integrity_mismatch",
        retry: "none",
        recovery: "replace_or_record_integrity",
    },
    conflict: {
        title: "Conflicting",
        code: "input_conflict",
        category: "invalid_input",
        retry: "after_change",
        recovery: "check_input_pairing",
    },
    changed: {
        title: "Changed",
        code: "artifact_changed",
        category: "integrity_mismatch",
        retry: "backoff",
        recovery: "retry_on_stable_copy",
    },
    access: {
        title: "Inaccessible",
        code: "access_denied",
        category: "unavailable",
        retry: "after_change",
        recovery: "fix_permissions",
    },
    io: {
        title: "Unreadable",
        code: "host_io_failed",
        category: "execution_failure",
        retry: "none",
        recovery: "check_host",
    },
};
/** Reports a case a switch did not handle; unreachable when the switch is total. */
export const unhandledTargetFailureCase = (value) => {
    throw new TypeError(`Unhandled target failure case: ${JSON.stringify(value)}`);
};
/** The retry hint of one failure: its kind's, refined by an `io` errno fact. */
export const targetFailureRetry = (failure) => failure.kind === "io" && failure.transient
    ? "backoff"
    : TARGET_FAILURE_PROJECTIONS[failure.kind].retry;
/**
 * The machine-readable facts of a failure, in the public spelling. Every kind
 * reports `failure_kind` and `format`; a variant adds its own facts.
 */
export const targetFailureDetails = (failure) => {
    const common = {
        failure_kind: failure.kind,
        format: failure.format,
        ...(failure.offset === undefined ? {} : { offset: failure.offset }),
        ...(failure.field === undefined ? {} : { field: failure.field }),
    };
    switch (failure.kind) {
        case "truncated":
            return {
                ...common,
                ...(failure.extent === undefined
                    ? {}
                    : {
                        available_bytes: failure.extent.availableBytes,
                        required_bytes: failure.extent.requiredBytes,
                    }),
            };
        case "conflict":
            return {
                ...common,
                inputs: failure.inputs.map(({ field, path }) => ({ field, path })),
            };
        case "selection":
        case "unrecognized":
        case "unsupported":
        case "malformed":
        case "integrity":
        case "changed":
        case "access":
        case "io":
            return common;
        default:
            return unhandledTargetFailureCase(failure);
    }
};
/** The MCP spelling, which is also the adapter-independent one in Evidence. */
export const MCP_TARGET_FAILURE_SPELLING = {
    operation: (operation) => operation,
    provider: (providerId) => `open_binary with provider_id "${providerId}"`,
};
const listed = (names) => names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} or ${names.at(-1) ?? ""}`;
/** The clause that names the alternatives, or a generic one without any. */
const alternativeClause = (alternatives, spelling) => {
    const operations = (alternatives?.operations ?? []).map(spelling.operation);
    const providers = (alternatives?.providers ?? []).map(spelling.provider);
    if (operations.length > 0 && providers.length > 0)
        return `Use ${listed(operations)} for this target, or reopen it with ${listed(providers)}`;
    if (operations.length > 0)
        return `Use ${listed(operations)} for this target`;
    if (providers.length > 0)
        return `Reopen this target with ${listed(providers)}`;
    return "Choose another operation or provider for this target";
};
/**
 * Render what a caller does next in one adapter's spelling. This is the only
 * place a target failure's recovery text is written; the CLI and MCP differ
 * only in `spelling`.
 */
export const renderTargetFailureRecovery = (facts, spelling) => {
    const operation = spelling.operation(facts.operation);
    const { recovery } = TARGET_FAILURE_PROJECTIONS[facts.kind];
    switch (recovery) {
        case "fix_request":
            return "Correct the request so it names a valid target for this operation, then retry.";
        case "choose_another_tool":
            return `The selected target's ${facts.format} form is outside what ${operation} reads. ${alternativeClause(facts.alternatives, spelling)}.`;
        case "choose_another_target":
            return `The selected target's ${facts.format} bytes break that format's rules where ${operation} reads them. The request arguments are not at fault, so changing them will not help. ${alternativeClause(facts.alternatives, spelling)}, or select a well-formed copy.`;
        case "reacquire_complete_file":
            return `The selected target's ${facts.format} bytes end before a structure they declare. The request arguments are not at fault. Re-acquire the complete file and retry; do not pad or cut the bytes.`;
        case "replace_or_record_integrity":
            return "The target's bytes contradict a checksum or digest they declare. Get a fresh copy, or rerun with integrity_policy=record-and-continue to keep the observed bytes as untrusted.";
        case "check_input_pairing":
            return `The selected inputs (${facts.inputFields === undefined || facts.inputFields.length === 0 ? "all inputs" : facts.inputFields.join(", ")}) each parse but disagree, so neither is reported as damaged. Select inputs from the same build. If they are from the same build, either may be damaged or its layout may be outside coverage; each input can still be read on its own.`;
        case "retry_on_stable_copy":
            return "The target changed while it was read. Retry once it is stable, or copy it first.";
        case "fix_permissions":
            return "Host permissions denied the read. Grant read access to the selected path, then retry.";
        case "check_host":
            return facts.transient === true
                ? "The host reported a transient read failure. Retry with backoff."
                : "The host could not read the target. Check the device and file before retrying.";
        default:
            return unhandledTargetFailureCase(recovery);
    }
};
/** What a caller does next, for one failure of a known operation. */
export const targetFailureRecovery = (operation, failure, alternatives, spelling = MCP_TARGET_FAILURE_SPELLING) => renderTargetFailureRecovery({
    operation,
    kind: failure.kind,
    format: failure.format,
    ...(failure.kind === "conflict"
        ? { inputFields: failure.inputs.map(({ field }) => field) }
        : {}),
    transient: failure.kind === "io" && failure.transient,
    ...(alternatives === undefined ? {} : { alternatives }),
}, spelling);
