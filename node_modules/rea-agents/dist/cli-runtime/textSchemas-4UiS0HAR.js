import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";
import { z } from "zod";

// dist/domain/textSchemas.js
var nonEmptyTextSchema;
function init_textSchemas() {
	return (init_textSchemas = __esmMin((() => {
		nonEmptyTextSchema = z.string().min(1);
	})))();
}

export { init_textSchemas, nonEmptyTextSchema };