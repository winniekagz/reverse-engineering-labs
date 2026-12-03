import { createVsixPackageService } from "../composition/vsixPackage.js";
import { VSIX_PACKAGE_TOOL_CONTRACTS } from "../contracts/vsix/vsixPackageToolContracts.js";
import { contractNamed } from "./contractCliDescription.js";
import { registerContractCommand } from "./contractCommand.js";
import { deliverWithService } from "./contractCommandRunners.js";
/** Inspect operator-selected VS Code extensions through the same shared workflow as MCP. */
export const registerVsixPackageCommands = (cli, logger) => {
    registerContractCommand(cli, logger, contractNamed(VSIX_PACKAGE_TOOL_CONTRACTS, "inspect_vsix_package"), {
        description: "Inspect VS Code .vsix identity, activation, contributes and ZIP contents without install or network",
        positionals: ["path"],
        callerPaths: ["path"],
        evidenceDelivery: true,
        fields: { path: { description: "Local VS Code .vsix package" } },
    }, deliverWithService(createVsixPackageService, "rea-vsix-package"));
};
