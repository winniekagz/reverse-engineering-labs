import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";
import { z } from "zod";

// dist/domain/native/peAddressSpace.js
var peVaSchema, peImageBaseSchema, peVa, peImageBaseHex;
function init_peAddressSpace() {
	return (init_peAddressSpace = __esmMin((() => {
		peVaSchema = z.string().regex(/^0x[0-9a-f]+$/u);
		peImageBaseSchema = peVaSchema.optional().describe("Optional-header ImageBase as a hex VA; a VA field is this plus the matching RVA");
		peVa = (imageBase, rva) => `0x${(imageBase + BigInt(rva)).toString(16)}`;
		peImageBaseHex = (imageBase) => `0x${imageBase.toString(16)}`;
	})))();
}

export { init_peAddressSpace, peImageBaseHex, peImageBaseSchema, peVa, peVaSchema };