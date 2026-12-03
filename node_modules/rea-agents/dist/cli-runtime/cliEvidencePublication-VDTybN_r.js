import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";
import { AsyncLocalStorage } from "node:async_hooks";

// dist/cli/cliEvidencePublication.js
var publication, withCliEvidencePublication, cliPublicationInvocation, recordCliEvidencePublication, clearCliEvidencePublication, cliEvidencePublicationReceipt, retainCliPublicationOnError;
function init_cliEvidencePublication() {
	return (init_cliEvidencePublication = __esmMin((() => {
		publication = new AsyncLocalStorage();
		withCliEvidencePublication = (run, invocation) => publication.run(invocation === undefined ? {} : { invocation }, run);
		cliPublicationInvocation = () => publication.getStore()?.invocation ?? {};
		recordCliEvidencePublication = (receipt) => {
			const context = publication.getStore();
			if (context !== undefined) context.receipt = receipt;
		};
		clearCliEvidencePublication = (expected) => {
			const context = publication.getStore();
			if (context?.receipt === expected) delete context.receipt;
		};
		cliEvidencePublicationReceipt = () => publication.getStore()?.receipt;
		retainCliPublicationOnError = (error, receipt = cliEvidencePublicationReceipt()) => {
			return receipt === undefined ? error : error.retainDiagnostics({ evidence_bundle: { ...receipt } });
		};
	})))();
}

export { clearCliEvidencePublication, cliEvidencePublicationReceipt, cliPublicationInvocation, init_cliEvidencePublication, recordCliEvidencePublication, retainCliPublicationOnError, withCliEvidencePublication };