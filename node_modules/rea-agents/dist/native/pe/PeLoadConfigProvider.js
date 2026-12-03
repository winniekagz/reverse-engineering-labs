import { maxFileBytesReadBudget, PE_FILE_CEILING_BYTES, } from "../../domain/artifactReadBudget.js";
import { projectPeBinaryFailure } from "./PeBinaryFailure.js";
import { closeArtifactResources, withStableArtifactHandle, assertArtifactReadActive, ArtifactResourceScope, } from "../../resources/index.js";
import { MAX_INSPECT_PE_LOAD_CONFIG_FILE_BYTES, peLoadConfigCallbackLimit, } from "../../domain/native/peLoadConfig.js";
import { err, ok } from "../../domain/result.js";
import { PE_LOAD_CONFIG_PROVIDER } from "../../domain/investigationProviders.js";
import { parsePeLoadConfigFromHandle, PE_LOAD_CONFIG_LIMITS, } from "./PeLoadConfigParser.js";
const OPERATION = "inspect_pe_load_config";
const PE_HEADER_PREFIX_BYTES = 4096;
/** Portable TLS/load-config reader over one bounded, identity-checked regular file. */
export class PeLoadConfigProvider {
    identity = PE_LOAD_CONFIG_PROVIDER;
    #resources = new ArtifactResourceScope();
    close() {
        return closeArtifactResources(() => this.#resources.close(), PE_LOAD_CONFIG_PROVIDER, OPERATION);
    }
    async inspect(input, options) {
        let observed;
        try {
            return await this.#resources.run(async () => withStableArtifactHandle(input.path, PE_FILE_CEILING_BYTES, {
                readBudget: maxFileBytesReadBudget(input.max_file_bytes, MAX_INSPECT_PE_LOAD_CONFIG_FILE_BYTES),
                retainBytes: (size) => Math.min(size, PE_HEADER_PREFIX_BYTES),
                signal: options?.signal,
                resourceScope: this.#resources,
                onIdentity: (identity) => {
                    observed = identity;
                },
            }, async (handle) => {
                assertArtifactReadActive(options?.signal);
                const report = await parsePeLoadConfigFromHandle(handle, {
                    path: input.path,
                    sha256: handle.sha256,
                    bytes: handle.size,
                }, input, options?.signal);
                assertArtifactReadActive(options?.signal);
                return ok(report);
            }));
        }
        catch (cause) {
            return err(peLoadConfigFailure(cause, input, observed));
        }
    }
}
const peLoadConfigFailure = (cause, input, observed) => projectPeBinaryFailure(cause, input, {
    operation: OPERATION,
    providerId: PE_LOAD_CONFIG_PROVIDER.id,
    fileCeiling: {
        name: "The PE whole-file ceiling (32-bit file offsets)",
        bytes: PE_FILE_CEILING_BYTES,
    },
    limits: PE_LOAD_CONFIG_LIMITS,
    // A running callback count knows only the budget it passed.
    limitRecovery: (_limit, failure) => ({
        retryable: false,
        limit: peLoadConfigCallbackLimit(failure.maximum_bytes),
    }),
}, observed);
