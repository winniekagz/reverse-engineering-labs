import { t as __esmMin } from "./rolldown-runtime-BYLsi1D2.js";
import { ct as init_coverage, lt as joinCoverageStatus } from "./jsonValue-O0HcoC5D.js";

// dist/domain/coverageAccumulator.js
var CoverageAccumulator, knownCoverage;
function init_coverageAccumulator() {
	return (init_coverageAccumulator = __esmMin((() => {
		init_coverage();
		CoverageAccumulator = class {
			#statuses = [];
			#reasons = [];
			/** Record a verified complete facet or region. */
			recordComplete() {
				this.#statuses.push("complete");
				return this;
			}
			/** Record a known omission, truncation, or unexamined region. */
			recordOmission(reason) {
				this.#statuses.push("partial");
				this.#reasons.push(reason);
				return this;
			}
			/** Record a condition whose completeness could not be established. */
			recordUnknown(reason) {
				this.#statuses.push("unknown");
				this.#reasons.push(reason);
				return this;
			}
			/** Fold another coverage status into this accumulator. */
			merge(status, reason) {
				this.#statuses.push(status);
				if (reason !== undefined && status !== "complete") {
					this.#reasons.push(reason);
				}
				return this;
			}
			/** Fold all recorded observations into one coverage status and reason list. */
			finalize() {
				if (this.#statuses.length === 0) {
					return {
						status: "unknown",
						reasons: [...this.#reasons]
					};
				}
				return {
					status: joinCoverageStatus(this.#statuses),
					reasons: [...this.#reasons]
				};
			}
			/** Finalize to `"complete" | "partial"` for producers that never emit `"unknown"`. */
			finalizeKnown() {
				return this.finalize().status === "complete" ? "complete" : "partial";
			}
			/** Finalize to `"complete" | "unknown"` for producers that never emit `"partial"`. */
			finalizeCompleteOrUnknown() {
				return this.finalize().status === "complete" ? "complete" : "unknown";
			}
		};
		knownCoverage = (isComplete, omissionReason = "incomplete observation") => {
			const acc = new CoverageAccumulator().recordComplete();
			if (!isComplete) acc.recordOmission(omissionReason);
			return acc.finalizeKnown();
		};
	})))();
}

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

export { knownCoverage as a, init_coverageAccumulator as i, init_appendAll as n, CoverageAccumulator as r, appendAll as t };