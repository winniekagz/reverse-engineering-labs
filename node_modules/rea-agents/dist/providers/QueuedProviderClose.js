export class QueuedProviderClose {
    #requested = false;
    #attempt;
    /** Admission stays closed even when cleanup needs another attempt. */
    get requested() {
        return this.#requested;
    }
    closeAfter(tail, cleanup) {
        this.#requested = true;
        this.#attempt ??= tail
            .then(async () => {
            const failure = await cleanup();
            if (failure !== undefined)
                throw failure;
        })
            .catch((cause) => {
            this.#attempt = undefined;
            throw cause;
        });
        return this.#attempt;
    }
}
