import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";

// dist/domain/appendAll.js
var appendAll;
function init_appendAll() {
	return (init_appendAll = __esmMin((() => {
		appendAll = (target, items) => {
			const source = target === items ? [...items] : items;
			for (const item of source) target.push(item);
			return target;
		};
	})))();
}

export { appendAll, init_appendAll };