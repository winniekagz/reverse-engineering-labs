/**
 * A Transport that wraps another and forwards every member of the SDK
 * contract. Subclasses override only the hooks they observe, so a wrapper can
 * never silently drop session, protocol-version or stream facts.
 */
export class ForwardingTransport {
    transport;
    onclose;
    onerror;
    onmessage;
    hasPerRequestStream;
    constructor(transport) {
        this.transport = transport;
        if (transport.hasPerRequestStream !== undefined)
            this.hasPerRequestStream = transport.hasPerRequestStream;
        transport.onmessage = (message, extra) => this.receive(message, extra);
        transport.onerror = (error) => this.onerror?.(error);
        transport.onclose = () => this.closed();
    }
    /** A message the wrapped transport received; forwarded unchanged by default. */
    receive(message, extra) {
        this.onmessage?.(message, extra);
    }
    /** The wrapped transport closed; forwarded unchanged by default. */
    closed() {
        this.onclose?.();
    }
    get sessionId() {
        return this.transport.sessionId;
    }
    set sessionId(value) {
        this.transport.sessionId = value;
    }
    start() {
        return this.transport.start();
    }
    close() {
        return this.transport.close();
    }
    setProtocolVersion(version) {
        this.transport.setProtocolVersion?.(version);
    }
    setSupportedProtocolVersions(versions) {
        this.transport.setSupportedProtocolVersions?.(versions);
    }
    send(message, options) {
        return this.transport.send(message, options);
    }
}
