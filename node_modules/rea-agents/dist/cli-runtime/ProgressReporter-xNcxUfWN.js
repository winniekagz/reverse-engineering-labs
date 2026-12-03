import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";

// dist/ports/ProgressReporter.js
var createProgressReporter, silentProgressReporter;
function init_ProgressReporter() {
	return (init_ProgressReporter = __esmMin((() => {
		createProgressReporter = (sink, options = {}) => {
			const minimumIntervalMs = options.minimumIntervalMs ?? 100;
			const now = options.now ?? (() => performance.now());
			let lastCompleted = -1;
			const lastSentAt = new Map();
			let sequence = 0;
			return { async report(update) {
				if (!Number.isFinite(update.completed) || update.completed < 0) throw new TypeError("Progress completed must be a nonnegative number");
				if (update.total !== null && update.total < update.completed) throw new TypeError("Progress total cannot be less than completed");
				if (update.completed < lastCompleted) throw new TypeError("Progress cannot move backwards");
				lastCompleted = update.completed;
				const observedAt = now();
				if (update.terminal !== true && observedAt - (lastSentAt.get(update.phase) ?? Number.NEGATIVE_INFINITY) < minimumIntervalMs) return;
				lastSentAt.set(update.phase, observedAt);
				sequence += 1;
				await sink({
					...update,
					sequence
				});
			} };
		};
		silentProgressReporter = { report: () => Promise.resolve() };
	})))();
}

export { createProgressReporter, init_ProgressReporter };