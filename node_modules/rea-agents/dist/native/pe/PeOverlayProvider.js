import { projectPeBinaryFailure } from "./PeBinaryFailure.js";
import { projectArtifactCloseFailure, readStableArtifact, assertArtifactReadActive, ArtifactResourceScope, } from "../../resources/index.js";
import { peOverlayFileLimit, } from "../../domain/native/peOverlay.js";
import { err, ok } from "../../domain/result.js";
import { PE_OVERLAY_PROVIDER } from "../../domain/investigationProviders.js";
import { parsePeOverlay } from "./PeOverlayParser.js";
const OPERATION = "inspect_pe_overlay";
/** Portable overlay reader over one bounded, identity-checked regular file. */
export class PeOverlayProvider {
    identity = PE_OVERLAY_PROVIDER;
    #resources = new ArtifactResourceScope();
    async close() {
        try {
            await this.#resources.close();
        }
        catch (cause) {
            throw projectArtifactCloseFailure(cause, PE_OVERLAY_PROVIDER.id, OPERATION);
        }
    }
    async inspect(input, options) {
        let snapshot;
        try {
            return await this.#resources.run(async () => {
                snapshot = await readStableArtifact(input.path, input.max_file_bytes, options?.signal, undefined, this.#resources);
                assertArtifactReadActive(options?.signal);
                const report = parsePeOverlay(snapshot.bytes, {
                    path: input.path,
                    sha256: snapshot.sha256,
                    bytes: snapshot.bytes.length,
                });
                assertArtifactReadActive(options?.signal);
                return ok(report);
            });
        }
        catch (cause) {
            return err(projectPeBinaryFailure(cause, input, {
                operation: OPERATION,
                providerId: PE_OVERLAY_PROVIDER.id,
                fileCeiling: {
                    parameterLimit: peOverlayFileLimit(input.max_file_bytes),
                },
            }, snapshot));
        }
    }
}
