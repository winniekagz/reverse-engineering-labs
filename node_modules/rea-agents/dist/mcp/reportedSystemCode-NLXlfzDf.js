import { t as __esmMin } from "./rolldown-runtime-BYLsi1D2.js";
import { a as init_analysisErrorBase, t as AnalysisError } from "./analysisErrorBase-CNypp4Z8.js";

// dist/domain/providerAdapterError.js
var ProviderAdapterError, closedAnalysisClientError;
function init_providerAdapterError() {
	return (init_providerAdapterError = __esmMin((() => {
		init_analysisErrorBase();
		ProviderAdapterError = class extends AnalysisError {
			providerId;
			operation;
			_tag = "ProviderAdapterError";
			userMessage;
			remediationAction;
			constructor(providerId, operation, options = {}) {
				super(`Provider ${providerId} adapter failed during ${operation}`, options);
				this.providerId = providerId;
				this.operation = operation;
				this.userMessage = options.userMessage;
				this.remediationAction = options.remediationAction;
			}
			get providerWide() {
				return true;
			}
		};
		closedAnalysisClientError = (providerId, operation) => new ProviderAdapterError(providerId, operation, {
			userMessage: `The ${providerId} analysis client for this session was closed before ${operation} ran.`,
			remediationAction: "Open the target again with open_binary, or rerun the CLI command, then send the request to the new session.",
			diagnostics: { reason: "client_closed" }
		});
	})))();
}

// dist/domain/providerCleanupError.js
var ProviderCleanupError;
function init_providerCleanupError() {
	return (init_providerCleanupError = __esmMin((() => {
		init_providerAdapterError();
		ProviderCleanupError = class extends ProviderAdapterError {
			userMessage = "Provider cleanup could not be fully confirmed. Review the reported local resources before opening another target.";
			/** Producer-attested completed output; ordinary partial observations cannot recover success. */
			completedObservation;
			constructor(providerId, resources, diagnostics, options) {
				const { operation = "close_binary", completedObservation, ...errorOptions } = options ?? {};
				super(providerId, operation, {
					...errorOptions,
					diagnostics
				});
				this.completedObservation = completedObservation;
				this.markCleanupIncomplete(true);
				this.setCleanupResources(resources);
			}
		};
	})))();
}

// dist/kernel/reportedSystemCode.js
var readStringCode, reportedSystemCode, systemCodeFromError;
function init_reportedSystemCode() {
	return (init_reportedSystemCode = __esmMin((() => {
		readStringCode = (value) => {
			if (!("code" in value)) return undefined;
			const code = value.code;
			return typeof code === "string" ? code : undefined;
		};
		reportedSystemCode = (cause) => typeof cause === "object" && cause !== null ? readStringCode(cause) : undefined;
		systemCodeFromError = (cause) => cause instanceof Error ? readStringCode(cause) : undefined;
	})))();
}

export { init_providerCleanupError as a, init_providerAdapterError as c, ProviderCleanupError as i, reportedSystemCode as n, ProviderAdapterError as o, systemCodeFromError as r, closedAnalysisClientError as s, init_reportedSystemCode as t };