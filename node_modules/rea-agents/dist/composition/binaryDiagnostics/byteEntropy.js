import { ByteEntropyService } from "../../application/binaryDiagnostics/ByteEntropyService.js";
/** Provider-free local byte analysis. */
export const createByteEntropyService = (resources) => new ByteEntropyService(undefined, resources);
