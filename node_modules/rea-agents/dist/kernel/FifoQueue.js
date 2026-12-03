/**
 * Arrival-ordered FIFO queue whose dequeue advances a head offset.
 * Compacting once half the backing slots are evicted keeps push/shift
 * amortized O(1) without shifting remaining elements on every dequeue.
 */
export class FifoQueue {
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
        if (this.#head >= this.#items.length)
            return undefined;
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
}
