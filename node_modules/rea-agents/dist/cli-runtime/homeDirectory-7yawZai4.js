import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";
import { userInfo } from "node:os";

// dist/config/homeDirectory.js
var selectedHomeDirectory, selectedHomeDirectorySettings, homeDirectoryFromEnvironment;
function init_homeDirectory() {
	return (init_homeDirectory = __esmMin((() => {
		selectedHomeDirectory = (platform, read) => {
			const nonempty = (name) => {
				const value = read(name);
				return value === "" ? undefined : value;
			};
			if (platform !== "win32") return nonempty("HOME") ?? nonempty("USERPROFILE");
			const profile = nonempty("USERPROFILE");
			if (profile !== undefined) return profile;
			const drive = nonempty("HOMEDRIVE");
			if (drive !== undefined) {
				const path = nonempty("HOMEPATH");
				if (path !== undefined) return `${drive}${path}`;
			}
			return nonempty("HOME");
		};
		selectedHomeDirectorySettings = (platform, environment) => {
			const names = [];
			selectedHomeDirectory(platform, (name) => {
				names.push(name);
				return environment[name];
			});
			return names;
		};
		homeDirectoryFromEnvironment = (environment, platform) => selectedHomeDirectory(platform, (name) => environment[name]) ?? userInfo().homedir;
	})))();
}

export { homeDirectoryFromEnvironment, init_homeDirectory, selectedHomeDirectorySettings };