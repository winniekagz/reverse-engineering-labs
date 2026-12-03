import { z } from "zod";
import { logCliCommand } from "../cliLogging.js";
import { CLI_COMMANDS } from "../contracts/cliCommandNames.js";
import { ConfigurationError } from "../domain/configurationErrors.js";
import { HOST_PLATFORM } from "../platform/HostPlatform.js";
import { PERSISTED_SETTINGS, } from "../config/userConfig.js";
import { loadUserConfiguration, updateUserConfig, } from "../application/UserConfigurationStore.js";
import { userConfigFilePath } from "../application/UserConfigurationLocation.js";
import { registerCliCommand } from "./commandRegistry.js";
export const registerUserConfigCommands = (cli, logger, environment) => {
    registerCliCommand(cli, CLI_COMMANDS.config, {
        description: "Show or persist provider settings in the user config file",
        args: z.object({}),
        options: z.object({
            set: z
                .array(z.string())
                .default([])
                .describe("NAME=VALUE pairs to persist (repeatable); e.g. --set GHIDRA_INSTALL_DIR=/opt/ghidra"),
            unset: z
                .array(z.string())
                .default([])
                .describe("Setting names to remove from the config file (repeatable)"),
            get: z
                .string()
                .optional()
                .describe("Show the value and source for one provider setting"),
        }),
        run: async ({ options }) => logCliCommand(logger, CLI_COMMANDS.config, async () => {
            const persistable = PERSISTED_SETTINGS;
            const supported = `is not a persistable REA setting; supported: ${persistable.join(", ")}`;
            const rejectSetting = (setting, constraint) => {
                throw new ConfigurationError("Invalid rea config request", {
                    settings: [{ setting, constraint }],
                });
            };
            if (options.get !== undefined &&
                (options.set.length > 0 || options.unset.length > 0)) {
                rejectSetting("--get", "cannot be combined with --set or --unset");
            }
            const effectiveSettings = async () => {
                const read = await loadUserConfiguration(environment);
                if (!read.ok)
                    throw read.error;
                const result = {};
                for (const name of persistable) {
                    const value = read.value.environment[name];
                    if (value === undefined)
                        continue;
                    result[name] = {
                        value,
                        source: read.value.savedDefaults.has(name) ? "config" : "env",
                    };
                }
                return result;
            };
            if (options.get !== undefined) {
                if (!persistable.includes(options.get)) {
                    rejectSetting(options.get, supported);
                }
                const entry = (await effectiveSettings())[options.get];
                if (entry !== undefined)
                    return { setting: options.get, ...entry };
                const platform = HOST_PLATFORM.platform;
                const value = options.get === "HOPPER_LAUNCHER_PATH" &&
                    (platform === "darwin" || platform === "linux")
                    ? (await import("../hopperPaths/HopperLauncherDiscovery.js")).selectedHopperLauncherPath(undefined, platform, environment)
                    : null;
                return { setting: options.get, value, source: "auto-detect" };
            }
            if (options.set.length > 0 || options.unset.length > 0) {
                const settings = {};
                for (const pair of options.set) {
                    const eq = pair.indexOf("=");
                    if (eq <= 0) {
                        rejectSetting(pair, "--set expects NAME=VALUE");
                    }
                    const name = pair.slice(0, eq);
                    if (!persistable.includes(name)) {
                        rejectSetting(name, supported);
                    }
                    const value = pair.slice(eq + 1);
                    if (value.length === 0) {
                        rejectSetting(name, "must be a non-empty string");
                    }
                    settings[name] = value;
                }
                for (const name of options.unset) {
                    if (!persistable.includes(name)) {
                        rejectSetting(name, supported);
                    }
                }
                const path = userConfigFilePath(environment, HOST_PLATFORM.platform);
                const { removed } = await updateUserConfig(environment, settings, options.unset);
                return { path, saved: Object.keys(settings), removed };
            }
            return { settings: await effectiveSettings() };
        }),
    });
};
