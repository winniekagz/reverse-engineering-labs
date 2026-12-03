import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";

// dist/domain/javascript/javascriptModuleUnits.js
var isJavaScriptModuleUnit, isJavaScriptSourceModule;
function init_javascriptModuleUnits() {
	return (init_javascriptModuleUnits = __esmMin((() => {
		isJavaScriptModuleUnit = (node) => (node.kind === "javascript-asset" || node.kind === "javascript-module" || node.kind === "source-module") && !node.observations.some(({ properties }) => properties.semantic_role === "export-binding");
		isJavaScriptSourceModule = (node) => node.kind === "source-module" || node.observations.some(({ properties }) => properties.semantic_role === "source-module");
	})))();
}

export { init_javascriptModuleUnits, isJavaScriptModuleUnit, isJavaScriptSourceModule };