import { RecordedCrashService } from "../../application/binaryDiagnostics/RecordedCrashService.js";
import { PwntoolsRecordedCrashProvider } from "../../native/pwntools/PwntoolsRecordedCrashProvider.js";
import { HOST_PLATFORM, } from "../../platform/HostPlatform.js";
/** Compose recorded-core inspection without acquiring a debugger or toolchain. */
export const createRecordedCrashService = (environment = process.env, host = HOST_PLATFORM) => new RecordedCrashService(new PwntoolsRecordedCrashProvider(environment, undefined, undefined, host));
