import { userInfo } from "node:os";
/** Resolve selected home values in precedence order, reading only what is needed. */
export const selectedHomeDirectory = (platform, read) => {
    const nonempty = (name) => {
        const value = read(name);
        return value === "" ? undefined : value;
    };
    if (platform !== "win32")
        return nonempty("HOME") ?? nonempty("USERPROFILE");
    const profile = nonempty("USERPROFILE");
    if (profile !== undefined)
        return profile;
    const drive = nonempty("HOMEDRIVE");
    if (drive !== undefined) {
        const path = nonempty("HOMEPATH");
        if (path !== undefined)
            return `${drive}${path}`;
    }
    return nonempty("HOME");
};
/** Settings consulted before selecting a home, including omitted values. */
export const selectedHomeDirectorySettings = (platform, environment) => {
    const names = [];
    selectedHomeDirectory(platform, (name) => {
        names.push(name);
        return environment[name];
    });
    return names;
};
/** Resolve the caller's selected home before consulting the host account. */
export const homeDirectoryFromEnvironment = (environment, platform) => selectedHomeDirectory(platform, (name) => environment[name]) ??
    userInfo().homedir;
