import { t as __esmMin } from "./rolldown-runtime-BYLsi1D2.js";

// dist/browser/ScenarioActionSequence.js
var notExecutedActionError;
function init_ScenarioActionSequence() {
	return (init_ScenarioActionSequence = __esmMin((() => {
		notExecutedActionError = (stoppedBy) => stoppedBy === "failed" ? "not executed after an earlier action failure" : "not executed after scenario request cancellation";
	})))();
}

export { notExecutedActionError as n, init_ScenarioActionSequence as t };