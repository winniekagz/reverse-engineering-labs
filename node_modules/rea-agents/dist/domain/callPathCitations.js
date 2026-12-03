/** The one shape of a cited path; size accounting measures its skeleton too. */
const citedPathRecord = (nodes, edges, evidenceLinks) => ({
    hops: edges.length,
    nodes,
    edges,
    evidence_links: evidenceLinks,
});
const jsonBytes = (value) => Buffer.byteLength(JSON.stringify(value));
/**
 * Owner of cited path parts. Each node and edge record is built once per graph
 * position and keeps its exact serialized size, so a candidate path is
 * measured from cached parts before any path is assembled, and every returned
 * path shares those records.
 */
export class CitedPathParts {
    snapshots;
    #nodes = new Map();
    #edges = new Map();
    #links = new Map();
    constructor(snapshots) {
        this.snapshots = snapshots;
    }
    /** Exact serialized size of the path that {@link assemble} would return. */
    measure(addresses) {
        const parts = this.#parts(addresses);
        const skeleton = jsonBytes(citedPathRecord([], [], []));
        const listBytes = (sizes) => sizes.reduce((sum, size) => sum + size, 0) +
            Math.max(0, sizes.length - 1);
        return (skeleton +
            String(parts.edges.length).length -
            1 +
            listBytes(parts.nodes.map(({ bytes }) => bytes)) +
            listBytes(parts.edges.map(({ bytes }) => bytes)) +
            listBytes(parts.links.map((link) => this.#linkBytes(link))));
    }
    assemble(addresses) {
        const parts = this.#parts(addresses);
        return citedPathRecord(parts.nodes.map(({ value }) => value), parts.edges.map(({ value }) => value), parts.links);
    }
    #parts(addresses) {
        const nodes = addresses.map((address, index) => this.#node(address, index > 0 ? addresses[index - 1] : undefined));
        const edges = addresses.slice(0, -1).map((source, index) => {
            const target = addresses[index + 1];
            if (target === undefined)
                throw new TypeError("Call path has an invalid edge");
            return this.#edge(source, target);
        });
        const links = [
            ...new Set(edges
                .flatMap(({ value }) => value.evidence_links)
                .concat(nodes.flatMap(({ value }) => value.evidence_links))),
        ];
        return { nodes, edges, links };
    }
    #node(address, previous) {
        const snapshot = this.snapshots.get(address);
        // A node without its own dossier is cited by its caller's Evidence.
        const key = snapshot === undefined ? `${previous ?? ""}>${address}` : address;
        let node = this.#nodes.get(key);
        if (node === undefined) {
            const value = {
                address,
                name: snapshot?.dossier.procedure.name ?? null,
                evidence_links: snapshotLinks(snapshot ??
                    (previous === undefined ? undefined : this.snapshots.get(previous))),
            };
            node = { value, bytes: jsonBytes(value) };
            this.#nodes.set(key, node);
        }
        return node;
    }
    #edge(source, target) {
        const key = `${source}>${target}`;
        let edge = this.#edges.get(key);
        if (edge === undefined) {
            const value = {
                source,
                target,
                evidence_links: snapshotLinks(this.snapshots.get(source)),
            };
            edge = { value, bytes: jsonBytes(value) };
            this.#edges.set(key, edge);
        }
        return edge;
    }
    #linkBytes(link) {
        let bytes = this.#links.get(link);
        if (bytes === undefined) {
            bytes = jsonBytes(link);
            this.#links.set(link, bytes);
        }
        return bytes;
    }
}
export const snapshotLinks = (snapshot) => {
    if (snapshot === undefined)
        throw new TypeError("Every call-path claim requires supporting Evidence");
    return [snapshot.evidence.evidence_id];
};
