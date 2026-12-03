import { t as __esmMin } from "./rolldown-runtime-BYLsi1D2.js";

// dist/domain/jsonPointer.js
var escapeJsonPointerToken, unescapeJsonPointerToken, jsonPointerSyntaxProblem, jsonPointerTokens;
function init_jsonPointer() {
	return (init_jsonPointer = __esmMin((() => {
		escapeJsonPointerToken = (token) => token.replaceAll("~", "~0").replaceAll("/", "~1");
		unescapeJsonPointerToken = (token) => token.replaceAll("~1", "/").replaceAll("~0", "~");
		jsonPointerSyntaxProblem = (pointer) => {
			if (pointer === "") return null;
			if (!pointer.startsWith("/")) return "missing-slash";
			return /~(?![01])/u.test(pointer) ? "invalid-escape" : null;
		};
		jsonPointerTokens = (pointer) => pointer === "" ? [] : pointer.slice(1).split("/").map(unescapeJsonPointerToken);
	})))();
}

export { unescapeJsonPointerToken as a, jsonPointerTokens as i, init_jsonPointer as n, jsonPointerSyntaxProblem as r, escapeJsonPointerToken as t };