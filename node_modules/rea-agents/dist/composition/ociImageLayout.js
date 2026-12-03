import { OciImageLayoutService } from "../application/oci/OciImageLayoutService.js";
import { OciImageLayoutProvider } from "../oci/OciImageLayoutProvider.js";
/** Compose read-only OCI image-layout inspection without registry access or execution. */
export const createOciImageLayoutService = () => {
    const provider = new OciImageLayoutProvider();
    return new OciImageLayoutService(provider);
};
