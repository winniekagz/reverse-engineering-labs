import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";

// dist/application/binaryDiagnostics/artifactRange.js
var insideArtifact;
function init_artifactRange() {
	return (init_artifactRange = __esmMin((() => {
		insideArtifact = (fileBytes) => ({ offset, bytes }) => offset <= fileBytes - bytes;
	})))();
}

export { init_artifactRange, insideArtifact };