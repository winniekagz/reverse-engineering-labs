import { realpath } from "node:fs/promises";
import { parse } from "jsonc-parser";
import { posix, win32 } from "node:path";
import { err, ok } from "../domain/result.js";
import { canonicalCallerPath } from "../filesystem/canonicalCallerPath.js";
import { PRODUCT_IDENTITY } from "../identity.js";
import { isRecord } from "../kernel/isRecord.js";
import { errorMessage } from "../kernel/errorMessage.js";
import { effectiveClientServer, } from "./ClientConfigurationDocument.js";
import { readConfigurationFile, readConfigurationText, } from "./ClientConfigurationFiles.js";
const key = PRODUCT_IDENTITY.mcpServerKey;
const trustLevels = new Set(["TRUST_FOLDER", "TRUST_PARENT", "DO_NOT_TRUST"]);
export const qwenMcpWorkspacePath = (directory, platform) => (platform === "win32" ? win32 : posix).join(directory, ".qwen", "settings.json");
const parseQwenTrust = (text) => {
    const errors = [];
    const value = parse(text, errors, { allowTrailingComma: true });
    if (errors.length > 0 ||
        !isRecord(value) ||
        Object.values(value).some((level) => typeof level !== "string" || !trustLevels.has(level)))
        throw new TypeError("Expected a map of folder trust rules");
    return value;
};
const qwenWorkspaceTrusted = async (settings, layers, directory, resources) => {
    let enabled = false;
    for (const { document } of layers) {
        const security = document.document.security;
        const trust = isRecord(security) ? security.folderTrust : undefined;
        if (isRecord(trust) && typeof trust.enabled === "boolean")
            enabled = trust.enabled;
    }
    if (!enabled)
        return ok(true);
    const trust = await readConfigurationText(settings.trust, resources);
    if (!trust.ok)
        return trust;
    if (trust.value === undefined)
        return ok(false);
    const paths = settings.platform === "win32" ? win32 : posix;
    const variants = async (path) => new Set([
        paths.resolve(path),
        await realpath(path).then((resolved) => paths.normalize(resolved), () => paths.resolve(path)),
    ]);
    try {
        // Qwen's persisted file reader accepts JSONC.
        const config = parseQwenTrust(trust.value);
        const locations = await variants(directory);
        let winningDepth = -1;
        let trusted = false;
        for (const [path, level] of Object.entries(config)) {
            const roots = await variants(level === "TRUST_PARENT" ? paths.dirname(path) : path);
            for (const root of roots) {
                const depth = paths
                    .relative(paths.parse(root).root, root)
                    .split(paths.sep)
                    .filter(Boolean).length;
                for (const location of locations) {
                    const relative = paths.relative(root, location);
                    if (relative === ".." ||
                        relative.startsWith(`..${paths.sep}`) ||
                        paths.isAbsolute(relative))
                        continue;
                    if (depth > winningDepth ||
                        (depth === winningDepth && level === "DO_NOT_TRUST")) {
                        trusted = level !== "DO_NOT_TRUST";
                        winningDepth = depth;
                    }
                }
            }
        }
        return ok(trusted);
    }
    catch (cause) {
        return err({
            kind: "malformed",
            path: settings.trust,
            detail: `Qwen Code folder trust could not be read from ${settings.trust}: ${errorMessage(cause)}`,
        });
    }
};
const exclusionPattern = (pattern) => {
    const expression = pattern
        .replace(/[.+^${}()|[\]\\]/gu, "\\$&")
        .replaceAll("*", ".*")
        .replaceAll("?", ".");
    return new RegExp(`^${expression}$`, "u").test(key);
};
/** Workspace aliases keep the physical file's owner and the native approval gate. */
const readQwenWorkspaceLayer = async (path, layers, platform, resources) => {
    const pathKey = async (name) => {
        const canonical = await canonicalCallerPath(name);
        return platform === "win32" ? canonical.toLowerCase() : canonical;
    };
    try {
        const projectKey = await pathKey(path);
        const aliases = await Promise.all(layers.map(async (layer) => ({ layer, key: await pathKey(layer.path) })));
        const alias = aliases.findLast(({ key }) => key === projectKey);
        if (alias !== undefined)
            return ok({ ...alias.layer, fromWorkspace: true });
    }
    catch (cause) {
        return err({
            kind: "unreadable",
            path,
            scope: "project",
            detail: `Qwen Code workspace settings identity could not be established at ${path}: ${errorMessage(cause)}.`,
        });
    }
    const project = await readConfigurationFile(path, "json", resources);
    if (!project.ok)
        return err({ ...project.error, scope: "project" });
    return ok(project.value === undefined
        ? undefined
        : {
            scope: "project",
            path,
            document: project.value,
            fromWorkspace: true,
        });
};
export const readQwenMcpSettings = async (paths, userDocument, projectDirectory, resources) => {
    const defaults = await readConfigurationFile(paths.defaults, "json", resources);
    if (!defaults.ok)
        return defaults;
    const system = await readConfigurationFile(paths.system, "json", resources);
    if (!system.ok)
        return system;
    const layer = (scope, path, document) => document === undefined ? [] : [{ scope, path, document }];
    const lower = [
        ...layer("defaults", paths.defaults, defaults.value),
        ...layer("user", paths.user, userDocument),
    ];
    const upper = layer("system", paths.system, system.value);
    const ordered = [...lower];
    if (projectDirectory !== undefined) {
        const workspace = await realpath(projectDirectory).catch(() => projectDirectory);
        const home = await realpath(paths.home).catch(() => paths.home);
        const path = qwenMcpWorkspacePath(projectDirectory, paths.platform);
        if (workspace !== home) {
            const trusted = await qwenWorkspaceTrusted(paths, [...lower, ...upper], workspace, resources);
            if (!trusted.ok)
                return trusted;
            if (trusted.value) {
                const project = await readQwenWorkspaceLayer(path, [...lower, ...upper], paths.platform, resources);
                if (!project.ok)
                    return project;
                if (project.value !== undefined)
                    ordered.push(project.value);
            }
        }
    }
    ordered.push(...upper);
    const selected = ordered.findLast(({ document }) => effectiveClientServer(document, key) !== undefined);
    const exclusion = ordered.findLast(({ document }) => {
        const mcp = document.document.mcp;
        return (isRecord(mcp) &&
            Array.isArray(mcp.excluded) &&
            mcp.excluded.some((pattern) => typeof pattern === "string" && exclusionPattern(pattern)));
    });
    return ok({
        ...(selected === undefined ? {} : { selected }),
        ...(exclusion === undefined ? {} : { exclusion }),
    });
};
export const qwenMcpRegistrationBlock = (view) => {
    if (view.exclusion !== undefined)
        return `Qwen Code mcp.excluded blocks ${key} in ${view.exclusion.path}. Ask the configuration owner to review the matching rule.`;
    const selected = view.selected;
    if (selected?.scope === "project")
        return `Qwen Code selects ${key} from ${selected.path}. Run qwen mcp list in the workspace to check its server approval.`;
    if (selected?.scope === "defaults")
        return `Qwen Code supplies ${key} through ${selected.path}. To change it, ask the configuration owner to update the defaults or create a user override that retains the settings you need.`;
    if (selected?.scope === "system")
        return `Qwen Code selects ${key} from the system settings in ${selected.path}. Ask the configuration owner to change that registration.`;
    return undefined;
};
