import { t as __esmMin } from "./rolldown-runtime-BYLsi1D2.js";

// dist/contracts/toolEffects.js
var toolEffects, evidenceEffects, nativeEvidenceEffects, artifactInspectionEffects, browserEvidenceEffects, providerEffects, providerRemoteEffects, providerNetworkEvidenceEffects, providerUiNetworkEvidenceEffects, annotationsFromEffects, TARGET_CONTENT_FREE_TOOLS, toolReturnsTargetContent, toolContractMetadata;
function init_toolEffects() {
	return (init_toolEffects = __esmMin((() => {
		toolEffects = (overrides = {}) => ({
			mutatesTarget: false,
			mutatesSession: false,
			writesFilesystem: false,
			launchesProcess: false,
			accessesNetwork: false,
			changesUiState: false,
			mayDiscardData: false,
			executesForeignCode: false,
			mutatesDevice: false,
			idempotent: true,
			...overrides
		});
		evidenceEffects = toolEffects({ mutatesSession: true });
		nativeEvidenceEffects = toolEffects({
			mutatesSession: true,
			launchesProcess: true
		});
		artifactInspectionEffects = toolEffects({
			mutatesSession: true,
			launchesProcess: true,
			writesFilesystem: true
		});
		browserEvidenceEffects = toolEffects({
			mutatesSession: true,
			accessesNetwork: true
		});
		providerEffects = (session, global) => ({
			session,
			global
		});
		providerRemoteEffects = {
			launchesProcess: true,
			writesFilesystem: true,
			accessesNetwork: true
		};
		providerNetworkEvidenceEffects = providerEffects(evidenceEffects, providerRemoteEffects);
		providerUiNetworkEvidenceEffects = providerEffects(evidenceEffects, {
			...providerRemoteEffects,
			changesUiState: true
		});
		annotationsFromEffects = (value) => ({
			readOnlyHint: !(value.mutatesTarget || value.mutatesSession || value.writesFilesystem || value.launchesProcess || value.accessesNetwork || value.changesUiState || value.mayDiscardData || value.executesForeignCode || value.mutatesDevice),
			destructiveHint: value.mayDiscardData || value.executesForeignCode || value.mutatesDevice,
			idempotentHint: value.idempotent,
			openWorldHint: value.launchesProcess || value.accessesNetwork
		});
		TARGET_CONTENT_FREE_TOOLS = new Set([
			"inspect_analysis_settings",
			"update_analysis_settings",
			"export_evidence_bundle",
			"search_guidance",
			"read_guidance_section",
			"guided_workflows",
			"record_unknown"
		]);
		toolReturnsTargetContent = (name) => !TARGET_CONTENT_FREE_TOOLS.has(name);
		toolContractMetadata = (name, audit) => {
			const sessionEffects = "session" in audit ? audit.session : audit;
			const effects = "session" in audit ? toolEffects({
				...audit.session,
				...audit.global
			}) : audit;
			return {
				title: name.split("_").map((word) => word[0]?.toUpperCase() + word.slice(1)).join(" "),
				effects,
				sessionEffects,
				annotations: annotationsFromEffects(effects),
				returnsTargetContent: toolReturnsTargetContent(name)
			};
		};
	})))();
}

export { init_toolEffects as a, providerNetworkEvidenceEffects as c, toolContractMetadata as d, toolEffects as f, evidenceEffects as i, providerRemoteEffects as l, artifactInspectionEffects as n, nativeEvidenceEffects as o, toolReturnsTargetContent as p, browserEvidenceEffects as r, providerEffects as s, annotationsFromEffects as t, providerUiNetworkEvidenceEffects as u };