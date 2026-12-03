import { BinaryLayoutService } from "../../application/binaryDiagnostics/BinaryLayoutService.js";
import { PwntoolsLayoutProvider } from "../../native/pwntools/PwntoolsLayoutProvider.js";
import { HOST_PLATFORM, } from "../../platform/HostPlatform.js";
/** Compose the offline adapter without import-time I/O or dependency acquisition. */
export const createBinaryLayoutService = (environment = process.env, host = HOST_PLATFORM) => new BinaryLayoutService(new PwntoolsLayoutProvider(environment, undefined, undefined, host));
