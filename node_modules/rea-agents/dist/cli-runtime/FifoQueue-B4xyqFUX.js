import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";

// dist/kernel/FifoQueue.js
var FifoQueue;
function init_FifoQueue() {
	return (init_FifoQueue = __esmMin((() => {
		FifoQueue = class {
			#items = [];
			#head = 0;
			get size() {
				return this.#items.length - this.#head;
			}
			push(item) {
				this.#items.push(item);
			}
			peek() {
				return this.#items[this.#head];
			}
			shift() {
				if (this.#head >= this.#items.length) return undefined;
				const item = this.#items[this.#head];
				this.#items[this.#head] = undefined;
				this.#head += 1;
				if (this.#head * 2 >= this.#items.length) {
					this.#items = this.#items.slice(this.#head);
					this.#head = 0;
				}
				return item;
			}
			clear() {
				this.#items = [];
				this.#head = 0;
			}
			toArray() {
				return this.#items.slice(this.#head);
			}
		};
	})))();
}

export { FifoQueue, init_FifoQueue };