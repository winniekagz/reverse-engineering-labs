import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";

// dist/providers/QueuedProviderClose.js
var QueuedProviderClose;
function init_QueuedProviderClose() {
	return (init_QueuedProviderClose = __esmMin((() => {
		QueuedProviderClose = class {
			#requested = false;
			#attempt;
			/** Admission stays closed even when cleanup needs another attempt. */
			get requested() {
				return this.#requested;
			}
			closeAfter(tail, cleanup) {
				this.#requested = true;
				this.#attempt ??= tail.then(async () => {
					const failure = await cleanup();
					if (failure !== undefined) throw failure;
				}).catch((cause) => {
					this.#attempt = undefined;
					throw cause;
				});
				return this.#attempt;
			}
		};
	})))();
}

export { QueuedProviderClose, init_QueuedProviderClose };