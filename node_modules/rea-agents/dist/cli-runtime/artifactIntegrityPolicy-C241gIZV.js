import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";
import { z } from "zod";

// dist/domain/artifactIntegrityPolicy.js
var artifactIntegrityPolicySchema;
function init_artifactIntegrityPolicy() {
	return (init_artifactIntegrityPolicy = __esmMin((() => {
		artifactIntegrityPolicySchema = z.enum(["fail", "record-and-continue"]).default("fail");
	})))();
}

export { artifactIntegrityPolicySchema, init_artifactIntegrityPolicy };