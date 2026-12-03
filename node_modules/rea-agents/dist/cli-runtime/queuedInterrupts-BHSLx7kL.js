import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";
import { setImmediate } from "node:timers/promises";

// dist/process/queuedInterrupts.js
var dispatchQueuedInterrupts;
function init_queuedInterrupts() {
	return (init_queuedInterrupts = __esmMin((() => {
		dispatchQueuedInterrupts = async () => {
			await setImmediate();
			await setImmediate();
		};
	})))();
}

export { dispatchQueuedInterrupts, init_queuedInterrupts };