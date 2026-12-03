import { VsixPackageService } from "../application/vsix/VsixPackageService.js";
import { VsixPackageProvider } from "../vsix/VsixPackageProvider.js";
/** Compose read-only .vsix inspection without install, execution, or network. */
export const createVsixPackageService = () => {
    const provider = new VsixPackageProvider();
    return new VsixPackageService(provider);
};
