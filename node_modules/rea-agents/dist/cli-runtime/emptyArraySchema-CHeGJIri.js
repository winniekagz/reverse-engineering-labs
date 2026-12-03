import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";
import { z } from "zod";

// dist/domain/emptyArraySchema.js
var emptyArraySchema;
function init_emptyArraySchema() {
	return (init_emptyArraySchema = __esmMin((() => {
		emptyArraySchema = z.array(z.never()).length(0);
	})))();
}

export { emptyArraySchema, init_emptyArraySchema };