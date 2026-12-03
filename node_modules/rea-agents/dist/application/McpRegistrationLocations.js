import { lstat } from "node:fs/promises";
import { ConfigurationError } from "../domain/configurationErrors.js";
import { err, ok } from "../domain/result.js";
import { absoluteCallerPath } from "../filesystem/callerPath.js";
import { isEnoentError } from "./ClientConfigPath.js";
export const selectedPath = (path, context) => absoluteCallerPath(path, { cwd: context.cwd, platform: context.platform });
/** The client-root context of one registration selection. */
export const rootContext = ({ home, platform, environment, }) => ({
    home,
    platform,
    env: environment,
});
export const present = async (path) => {
    try {
        await lstat(path);
        return ok(true);
    }
    catch (cause) {
        if (isEnoentError(cause))
            return ok(false);
        return err(new ConfigurationError(`Cannot determine the registration location at ${path}. Repair its access or path before registering.`, { cause }));
    }
};
/** Fixed relative target precedence used by clients with a single project document. */
export const fixedProjectLocation = (candidates) => async (context) => {
    for (const candidate of candidates) {
        const configPath = selectedPath(candidate, context);
        const exists = await present(configPath);
        if (!exists.ok)
            return exists;
        if (exists.value)
            return ok({ configPath, projectRoot: context.cwd });
    }
    return ok({
        configPath: selectedPath(candidates[0], context),
        projectRoot: context.cwd,
    });
};
