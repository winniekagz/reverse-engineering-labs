import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";
import { z } from "zod";

// dist/domain/analysisView/analysisViewPageFields.js
var analysisViewPageFields;
function init_analysisViewPageFields() {
	return (init_analysisViewPageFields = __esmMin((() => {
		analysisViewPageFields = (kind) => ({
			kind: z.literal(kind),
			offset: z.int().nonnegative().default(0),
			limit: z.int().positive().default(64)
		});
	})))();
}

export { analysisViewPageFields, init_analysisViewPageFields };