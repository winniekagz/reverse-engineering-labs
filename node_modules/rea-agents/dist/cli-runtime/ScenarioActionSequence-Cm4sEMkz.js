import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";

// dist/browser/ScenarioActionSequence.js
var notExecutedActionError;
function init_ScenarioActionSequence() {
	return (init_ScenarioActionSequence = __esmMin((() => {
		notExecutedActionError = (stoppedBy) => stoppedBy === "failed" ? "not executed after an earlier action failure" : "not executed after scenario request cancellation";
	})))();
}

export { init_ScenarioActionSequence, notExecutedActionError };