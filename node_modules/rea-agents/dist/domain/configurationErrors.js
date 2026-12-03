import { AnalysisError, } from "./analysisErrorBase.js";
/** Runtime configuration could not be parsed safely. */
export class ConfigurationError extends AnalysisError {
    _tag = "ConfigurationError";
    settings;
    remediationAction;
    constructor(message, options) {
        super(message, options);
        this.remediationAction = options?.remediationAction;
        this.settings = (options?.settings ?? []).map((issue) => ({
            setting: issue.setting,
            constraint: issue.constraint,
            ...(issue.update_mode === undefined
                ? {}
                : { update_mode: issue.update_mode }),
            ...(issue.pending_restart === undefined
                ? {}
                : { pending_restart: issue.pending_restart }),
        }));
    }
}
/** No app or binary session exists for an analysis request. */
export class NoBinaryOpenError extends AnalysisError {
    _tag = "NoBinaryOpenError";
    constructor() {
        super("No app is open. Ask the user which app to investigate, then call open_binary with its local path.");
    }
}
/** A supplied target path could not be safely opened as a supported app or binary. */
export class BinaryTargetError extends AnalysisError {
    path;
    reason;
    _tag = "BinaryTargetError";
    constraint;
    field;
    infoPlist;
    probedPaths;
    remediationAction;
    /** The OS read-permission code of the cause, when the host denied access. */
    systemCode;
    constructor(path, reason, options) {
        super(`Cannot open artifact: ${reason}`, options);
        this.path = path;
        this.reason = reason;
        this.constraint = options?.constraint;
        this.field = options?.field;
        this.infoPlist = options?.infoPlist;
        this.probedPaths = options?.probedPaths;
        this.remediationAction = options?.remediationAction;
        this.systemCode = readPermissionCode(options?.cause);
    }
}
const readPermissionCode = (cause) => {
    const code = cause instanceof Error ? Reflect.get(cause, "code") : undefined;
    return code === "EACCES" || code === "EPERM" ? code : undefined;
};
