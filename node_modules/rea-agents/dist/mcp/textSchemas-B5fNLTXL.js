import { t as __esmMin } from "./rolldown-runtime-BYLsi1D2.js";
import { z } from "zod";

// dist/domain/textSchemas.js
var nonEmptyTextSchema;
function init_textSchemas() {
	return (init_textSchemas = __esmMin((() => {
		nonEmptyTextSchema = z.string().min(1);
	})))();
}

export { nonEmptyTextSchema as n, init_textSchemas as t };