/** Own the exact close capabilities of every published SDK instance. */
export class OwnedMcpServers {
    servers = new Map();
    accepting = true;
    create(factory, closeServer) {
        if (!this.accepting)
            throw new Error("MCP connection is closed");
        const server = factory();
        const close = closeServer === undefined
            ? server.close.bind(server)
            : () => closeServer(server);
        const ownedClose = async () => {
            await close();
            this.servers.delete(server);
        };
        this.servers.set(server, ownedClose);
        // A materialized runtime shares an SDK instance with the protocol owner.
        if (closeServer === undefined)
            server.close = ownedClose;
        return server;
    }
    /** Seal publication before snapshotting; failed close capabilities stay owned. */
    closeAll() {
        this.accepting = false;
        return Promise.allSettled([...this.servers.values()].map((close) => Promise.resolve().then(close)));
    }
}
