import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";

// dist/native/pe/PeRvaSpans.js
var PE_RVA_END, fitsPeRvaSpan, appendPeConsumedSpan;
function init_PeRvaSpans() {
	return (init_PeRvaSpans = __esmMin((() => {
		PE_RVA_END = 4294967296;
		fitsPeRvaSpan = (rva, size) => Number.isSafeInteger(rva) && rva >= 0 && Number.isSafeInteger(size) && size > 0 && rva <= 4294967296 - size;
		appendPeConsumedSpan = (spans, offset, bytes) => {
			const last = spans.at(-1);
			if (last !== undefined && last.offset + last.bytes === offset) last.bytes += bytes;
			else spans.push({
				offset,
				bytes
			});
		};
	})))();
}

export { PE_RVA_END, appendPeConsumedSpan, fitsPeRvaSpan, init_PeRvaSpans };