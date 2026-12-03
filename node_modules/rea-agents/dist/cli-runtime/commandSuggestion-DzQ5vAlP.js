import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";

// dist/cli/commandSuggestion.js
var editDistance, suggestCommand;
function init_commandSuggestion() {
	return (init_commandSuggestion = __esmMin((() => {
		editDistance = (left, right) => {
			const row = Array.from({ length: right.length + 1 }, (_, index) => index);
			for (let i = 1; i <= left.length; i += 1) {
				let diagonal = row[0];
				row[0] = i;
				for (let j = 1; j <= right.length; j += 1) {
					const above = row[j];
					row[j] = left[i - 1] === right[j - 1] ? diagonal : 1 + Math.min(diagonal, above, row[j - 1]);
					diagonal = above;
				}
			}
			return row[right.length];
		};
		suggestCommand = (input, candidates) => {
			const threshold = input.length <= 4 ? 2 : Math.floor(input.length / 2);
			const lower = input.toLowerCase();
			let best;
			let bestScore = Infinity;
			for (const candidate of candidates) {
				const name = candidate.toLowerCase();
				const distance = editDistance(lower, name);
				const score = name.startsWith(lower) && name !== lower ? distance : name.includes(lower) ? 100 + distance : distance <= threshold ? 200 + distance : undefined;
				if (score !== undefined && score < bestScore) {
					bestScore = score;
					best = candidate;
				}
			}
			return best;
		};
	})))();
}

export { init_commandSuggestion, suggestCommand };