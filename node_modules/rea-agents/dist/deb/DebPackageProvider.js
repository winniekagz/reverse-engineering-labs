import { DEB_PACKAGE_PROVIDER_IDENTITY } from "./DebPackageProviderIdentity.js";
import { errorMessage } from "../kernel/errorMessage.js";
import { ArtifactResourceScope, completedStableArtifactObservation, projectArtifactCloseFailure, readStableArtifact, } from "../resources/index.js";
import { debPackageBudgetLimit, } from "../domain/deb/debPackage.js";
import { parseFailureAnalysisError, parseLimitConstraint, } from "../domain/parseFailureAnalysisError.js";
import { ProviderAdapterError } from "../domain/providerAdapterError.js";
import { err, ok } from "../domain/result.js";
import { classifyProviderFailure, } from "../providers/classifyProviderFailure.js";
import { fixedAllowanceOptions } from "../domain/fixedAllowanceRemediation.js";
import { DEB_PACKAGE_FIXED_ALLOWANCES, DebPackageAllowanceFailure, DebPackageCapacityFailure, DebPackageFormatFailure, } from "./DebPackage.errors.js";
import { parseDebPackage } from "./DebPackageParser.js";
const OPERATION = "inspect_deb_package";
const partialDiagnostics = (cause) => {
    if (!(cause instanceof DebPackageFormatFailure) &&
        !(cause instanceof DebPackageCapacityFailure) &&
        !(cause instanceof DebPackageAllowanceFailure))
        return {};
    const partial = cause.partial;
    if (partial === undefined)
        return {};
    // The partial report is already bounded by the caller's limits, so carry
    // it whole: control facts, scripts, member offsets and file rows read
    // before the refusal stay visible to CLI and MCP callers.
    return { diagnostics: { partial: partial } };
};
const capacityConstraint = (cause, details) => parseLimitConstraint(OPERATION, cause.resource === "max_file_bytes" ? "file-size" : "capacity", cause, {
    ...details,
    retryable: false,
    limit: debPackageBudgetLimit(cause.resource, cause.maximum),
    ...partialDiagnostics(cause),
});
/**
 * The refusal for a fixed reader allowance, such as ar name bytes or
 * relationship alternatives. No request budget raises it, so the recovery
 * names the allowance rather than an option.
 */
const allowanceConstraint = (cause, details) => parseLimitConstraint(OPERATION, "capacity", cause, {
    ...details,
    ...fixedAllowanceOptions(DEB_PACKAGE_FIXED_ALLOWANCES[cause.allowance], "parser", { limit: cause.maximum }),
    ...partialDiagnostics(cause),
});
/**
 * Debian's dialect for the shared provider failure classifier. Parser limit
 * and format refusals, and the recovery text for those limits, are the only
 * cases this provider names.
 */
const failureDialect = (input) => ({
    providerId: DEB_PACKAGE_PROVIDER_IDENTITY.id,
    operation: OPERATION,
    recognise: (cause, details) => {
        if (cause instanceof DebPackageCapacityFailure)
            return capacityConstraint(cause, details);
        if (cause instanceof DebPackageAllowanceFailure)
            return allowanceConstraint(cause, details);
        return parseFailureAnalysisError(OPERATION, input.path, cause, partialDiagnostics(cause));
    },
    file: {
        path: input.path,
        description: "deb",
        retainCompletedIdentity: true,
        fileSize: (limit, { cause, ...details }) => capacityConstraint(new DebPackageCapacityFailure("max_file_bytes", input.max_file_bytes, limit.message, undefined, { cause }), details),
    },
    unclassified: (cause, details) => new ProviderAdapterError(DEB_PACKAGE_PROVIDER_IDENTITY.id, OPERATION, {
        ...details,
        cause,
        diagnostics: {
            path: input.path,
            reason: errorMessage(cause),
        },
    }),
});
/** Portable parser over one bounded, identity-checked regular file. */
export class DebPackageProvider {
    identity = DEB_PACKAGE_PROVIDER_IDENTITY;
    #resources = new ArtifactResourceScope();
    async close() {
        try {
            await this.#resources.close();
        }
        catch (cause) {
            throw projectArtifactCloseFailure(cause, DEB_PACKAGE_PROVIDER_IDENTITY.id, OPERATION);
        }
    }
    async inspect(input, options) {
        let snapshot;
        try {
            const report = await this.#resources.run(async () => {
                snapshot = await readStableArtifact(input.path, input.max_file_bytes, options?.signal, undefined, this.#resources);
                return parseDebPackage(snapshot.bytes, {
                    path: input.path,
                    sha256: snapshot.sha256,
                    bytes: snapshot.bytes.length,
                }, input, options?.signal);
            });
            return ok(report);
        }
        catch (cause) {
            const failure = classifyProviderFailure(cause, failureDialect(input));
            // The read already completed; its byte identity stays on the parser refusal.
            if (snapshot !== undefined) {
                const observation = completedStableArtifactObservation(cause, input.path, snapshot);
                if (observation !== undefined)
                    failure.retainPartialObservation(observation);
            }
            return err(failure);
        }
    }
}
