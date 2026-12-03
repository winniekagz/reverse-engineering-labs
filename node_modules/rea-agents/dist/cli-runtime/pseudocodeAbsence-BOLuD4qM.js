import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";
import { z } from "zod";

// dist/domain/native/pseudocodeAbsence.js
var pseudocodeAbsenceSchema;
function init_pseudocodeAbsence() {
	return (init_pseudocodeAbsence = __esmMin((() => {
		pseudocodeAbsenceSchema = z.discriminatedUnion("kind", [z.strictObject({
			kind: z.literal("provider-failure"),
			reason: z.string().min(1)
		}), z.strictObject({
			kind: z.literal("not-in-export"),
			reason: z.string().min(1)
		})]);
	})))();
}

export { init_pseudocodeAbsence, pseudocodeAbsenceSchema };