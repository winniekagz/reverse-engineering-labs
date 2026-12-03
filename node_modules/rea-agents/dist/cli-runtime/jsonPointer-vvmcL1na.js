import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";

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

export { escapeJsonPointerToken, init_jsonPointer, jsonPointerSyntaxProblem, jsonPointerTokens, unescapeJsonPointerToken };