import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";
import { posix } from "node:path";

// dist/domain/javascript/javascriptSyntheticUrlRoot.js
var createSyntheticUrlRoot, parentPrefixLength;
function init_javascriptSyntheticUrlRoot() {
	return (init_javascriptSyntheticUrlRoot = __esmMin((() => {
		createSyntheticUrlRoot = (reference) => {
			const depth = reference.split(/[\\/]/u).length + 1;
			const root = `/${"source/".repeat(depth)}`;
			return {
				root,
				relativePath(resolvedPath, resolveAlternative) {
					const alternativeRoot = `/${"anchor/".repeat(depth)}`;
					const alternativePath = resolveAlternative(alternativeRoot);
					if (alternativePath === null) return null;
					const primary = posix.relative(root, resolvedPath);
					const alternative = posix.relative(alternativeRoot, alternativePath);
					return parentPrefixLength(alternative) > parentPrefixLength(primary) ? alternative : primary;
				}
			};
		};
		parentPrefixLength = (path) => /^(?:\.\.\/)*(?:\.\.$)?/u.exec(path)?.[0].length ?? 0;
	})))();
}

export { createSyntheticUrlRoot, init_javascriptSyntheticUrlRoot };