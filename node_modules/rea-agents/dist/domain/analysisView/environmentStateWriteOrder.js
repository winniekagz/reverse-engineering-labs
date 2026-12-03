/** Serving's order of the state's entity keys, which orders a type's collections by their first entity, and each type's collections in the order serving first knew them, which emptying does not change. */
export class ServedOrder {
    #keys = [];
    #known = new Map();
    /** The keys in state order. */
    get keys() {
        return this.#keys;
    }
    /** Hold the Evidence's entities in their own order. */
    reset(keys) {
        this.#keys = [...keys];
    }
    /** Add a key at `at` of its collection's `members`, beside them as serving places it, or last when the collection is empty. */
    place(key, members, at) {
        const anchor = at < members.length
            ? this.#keys.indexOf(members[at])
            : members.length > 0
                ? this.#keys.indexOf(members.at(-1)) + 1
                : this.#keys.length;
        this.#keys.splice(anchor, 0, key);
    }
    /** Put these keys, in this order, in the places they already hold among the others. */
    arrange(keys) {
        if (keys.length === 0)
            return;
        const wanted = new Set(keys);
        let next = 0;
        for (let index = 0; index < this.#keys.length; index++) {
            if (wanted.has(this.#keys[index]))
                this.#keys[index] = keys[next++];
        }
    }
    remove(key) {
        const index = this.#keys.indexOf(key);
        if (index !== -1)
            this.#keys.splice(index, 1);
    }
    remember(type, collection) {
        const collections = this.#known.get(type) ?? new Set();
        this.#known.set(type, collections.add(collection));
    }
    /** Every collection of a type the state has held, in the order serving remembers them. */
    known(type) {
        return [...(this.#known.get(type) ?? [])];
    }
}
