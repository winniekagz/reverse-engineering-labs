import { posix } from "node:path";
import { YaraMatchesService } from "../application/yara/YaraMatchesService.js";
import { AnalysisCapabilityUnavailableError } from "../domain/analysisErrorCore.js";
import { err, ok } from "../domain/result.js";
import { INSPECT_YARA_MATCHES_OPERATION } from "../domain/yara/yaraMatches.js";
import { absoluteCallerPath } from "../filesystem/callerPath.js";
import { HOST_PLATFORM } from "../platform/HostPlatform.js";
import { YARA_COMMAND_REMEDIATION, YARA_COMMAND_SETTING, YARA_PROVIDER_IDENTITY, } from "../yara/YaraProviderIdentity.js";
import { YaraMatchesProvider, } from "../yara/YaraMatchesProvider.js";
import { resolveWindowsProviderExecutable } from "./resolveWindowsProviderExecutable.js";
/**
 * Bind the configured yara executable. Relative paths are resolved against the
 * caller's working directory before the provider switches the child to the
 * filesystem root; Windows bare names are resolved on PATH.
 */
const selectYaraCommand = (environment, platform) => () => {
    const command = environment[YARA_COMMAND_SETTING] ?? "yara";
    if (command.trim() === "")
        return err(new AnalysisCapabilityUnavailableError(YARA_PROVIDER_IDENTITY.id, INSPECT_YARA_MATCHES_OPERATION, `${YARA_COMMAND_SETTING} is set but empty.`, { remediationAction: YARA_COMMAND_REMEDIATION }));
    if (platform !== "win32")
        return ok(command.includes("/") && !posix.isAbsolute(command)
            ? absoluteCallerPath(command, { platform })
            : command);
    const resolved = resolveWindowsProviderExecutable(command, environment);
    if (resolved.ok)
        return resolved;
    return err(new AnalysisCapabilityUnavailableError(YARA_PROVIDER_IDENTITY.id, INSPECT_YARA_MATCHES_OPERATION, resolved.error.kind === "not_found"
        ? `The yara command ${command} was not found on PATH.`
        : `PATHEXT contains an invalid extension (${resolved.error.extension}).`, { remediationAction: YARA_COMMAND_REMEDIATION }));
};
/**
 * Compose caller-supplied YARA scanning. Construction performs no lookup,
 * acquisition or target I/O; the command is selected when a scan starts.
 */
export const createYaraMatchesService = (environment = process.env, settings, platform = HOST_PLATFORM.platform) => {
    const snapshot = { ...environment };
    return new YaraMatchesService(new YaraMatchesProvider({
        environment: snapshot,
        platform,
        selectCommand: selectYaraCommand(snapshot, platform),
    }), snapshot, settings);
};
