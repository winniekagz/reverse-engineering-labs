import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";

// dist/domain/valueCounts.js
var incrementCount, countValues;
function init_valueCounts() {
	return (init_valueCounts = __esmMin((() => {
		incrementCount = (counts, key) => {
			counts.set(key, (counts.get(key) ?? 0) + 1);
		};
		countValues = (values) => {
			const counts = new Map();
			for (const value of values) incrementCount(counts, value);
			return counts;
		};
	})))();
}

export { countValues, incrementCount, init_valueCounts };