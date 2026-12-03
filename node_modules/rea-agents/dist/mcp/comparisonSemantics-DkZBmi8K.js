import { t as __esmMin } from "./rolldown-runtime-BYLsi1D2.js";
import { c as serializeCanonicalValue, s as init_canonicalDigest } from "./unicodeCodePointOrder-BrzhbN1A.js";

// dist/domain/comparisonSemantics.js
var absenceClaimable, canonicalJson;
function init_comparisonSemantics() {
	return (init_comparisonSemantics = __esmMin((() => {
		init_canonicalDigest();
		absenceClaimable = (coverage) => coverage.status === "complete" && coverage.truncated !== true && (coverage.omitted_count === undefined || coverage.omitted_count === 0);
		canonicalJson = (value, context = "Comparison") => {
			const encoded = serializeCanonicalValue(value);
			if (encoded === undefined) throw new TypeError(`${context} could not canonicalize data`);
			return encoded;
		};
	})))();
}

export { canonicalJson as n, init_comparisonSemantics as r, absenceClaimable as t };