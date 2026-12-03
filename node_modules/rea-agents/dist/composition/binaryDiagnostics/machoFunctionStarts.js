import { MachoFunctionStartsService } from "../../application/binaryDiagnostics/MachoFunctionStartsService.js";
import { MachoFunctionStartsProvider } from "../../native/apple/MachoFunctionStartsProvider.js";
export const createMachoFunctionStartsService = () => new MachoFunctionStartsService(new MachoFunctionStartsProvider());
