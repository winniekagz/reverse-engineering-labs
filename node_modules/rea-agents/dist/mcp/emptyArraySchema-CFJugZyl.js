import { t as __esmMin } from "./rolldown-runtime-BYLsi1D2.js";
import { z } from "zod";

// dist/domain/emptyArraySchema.js
var emptyArraySchema;
function init_emptyArraySchema() {
	return (init_emptyArraySchema = __esmMin((() => {
		emptyArraySchema = z.array(z.never()).length(0);
	})))();
}

export { init_emptyArraySchema as n, emptyArraySchema as t };