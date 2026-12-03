import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";

// dist/domain/artifactReadBudget.js
var PE_FILE_CEILING_BYTES, DEFAULT_STATIC_READ_BYTES, maxFileBytesReadBudget;
function init_artifactReadBudget() {
	return (init_artifactReadBudget = __esmMin((() => {
		PE_FILE_CEILING_BYTES = 0xffffffff;
		DEFAULT_STATIC_READ_BYTES = 67108864;
		maxFileBytesReadBudget = (maximumBytes, ceilingBytes, defaultBytes = DEFAULT_STATIC_READ_BYTES) => ({
			parameter: "max_file_bytes",
			maximumBytes,
			defaultBytes,
			minimumBytes: 64,
			ceilingBytes
		});
	})))();
}

export { PE_FILE_CEILING_BYTES, init_artifactReadBudget, maxFileBytesReadBudget };