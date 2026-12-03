import { Budget } from "../domain/budget.js";
import { browserScenarioEventSchema, } from "../domain/browserScenarioCaptureValues.js";
import { DEFAULT_BROWSER_SCENARIO_CAPTURE_LIMITS } from "../domain/browserScenarioCaptureLimits.js";
import { captureNetworkBody, } from "./network/PlaywrightNetworkContent.js";
import { PlaywrightScenarioNetwork } from "./network/PlaywrightScenarioNetwork.js";
import { CONTENT_TYPE_HEADER } from "../domain/browserNetworkMediaType.js";
// Conservative allocation accounting includes UTF-16 storage and worst-case
// JSON escaping. Check before schema cloning; never serialize to measure.
const MAX_LISTENER_OWNERS = 2048;
const allocationCost = (value, remaining) => {
    if (typeof value === "string")
        return value.length * 8 + 2;
    if (value === null || typeof value !== "object")
        return 32;
    let cost = 2;
    for (const key in value) {
        if (!Object.hasOwn(value, key))
            continue;
        const item = value[key];
        cost += key.length * 8 + 4 + allocationCost(item, remaining - cost);
        if (cost > remaining)
            break;
    }
    return cost;
};
const retainedEventCost = (event, limit) => {
    const { sequence: _sequence, step_index: _stepIndex, ...unindexed } = event;
    return allocationCost(unindexed, limit) + 128;
};
/** Count parsed text without allocating another serialization or copying bodies. */
const eventTextUnits = (value) => {
    if (typeof value === "string")
        return value.length;
    if (value === null || typeof value !== "object")
        return 0;
    let units = 0;
    for (const key in value)
        if (Object.hasOwn(value, key))
            units += eventTextUnits(value[key]);
    return units;
};
/** Arrival-ordered Playwright event capture with current-step attribution. */
export class PlaywrightScenarioEvents {
    items = [];
    /** Keep only the observed redaction mode for retained bodies, outside Evidence. */
    networkBodyRedaction = new WeakMap();
    retained;
    dropped = 0;
    omittedKinds = new Map();
    omittedNetwork = new Map();
    stepIndex = 0;
    sequence = 0;
    enabled;
    secrets;
    limits;
    ownsContext;
    pages = new WeakSet();
    incompleteFamilies = new Set();
    network;
    stopNetwork;
    stopListeners = new Map();
    sealed = false;
    sourcePrivacyIncomplete = false;
    opaqueRedirectObserved = false;
    eventPrivacyFinalized = false;
    finalizationCompleted = false;
    constructor(options) {
        const network = options.network ?? {
            request_body: false,
            response_body: false,
            header_values: false,
        };
        this.enabled = new Set(options.enabled);
        if (network.request_body || network.response_body || network.header_values)
            this.enabled = new Set([...this.enabled, "network"]);
        this.secrets = options.secrets;
        this.limits = options.limits ?? DEFAULT_BROWSER_SCENARIO_CAPTURE_LIMITS;
        this.retained = new Budget(this.limits.max_total_event_allocation_bytes);
        this.ownsContext = options.ownsContext === true;
        this.pages.add(options.page);
        if (this.ownsContext && this.enabled.size > 0) {
            const context = options.context ?? options.page.context();
            const onPage = (page) => this.popup(page);
            context.on("page", onPage);
            this.retainListener(context, () => context.off("page", onPage));
        }
        if (this.enabled.has("network")) {
            const context = options.context ?? options.page.context();
            const collector = new PlaywrightScenarioNetwork({
                selection: network,
                limits: this.limits,
                secrets: options.secrets,
                emit: (event, bodyRedaction) => this.push(event, bodyRedaction),
                admitText: (kind, values) => this.admitProducerText(kind, values, true),
                admitContentBody: (input) => this.admitContentBody(input),
                omitNetwork: (id, kind, reason) => this.omitNetwork(id, kind, reason),
                omitEvent: (kind, reason) => this.omitEvent(kind, reason),
                ...(options.signal === undefined ? {} : { signal: options.signal }),
            });
            this.network = collector;
            const inScope = (request) => {
                if (this.ownsContext)
                    return true;
                try {
                    return this.pages.has(request.frame().page());
                }
                catch (cause) {
                    // Initial popup navigations can lack a frame. Never guess ownership
                    // from a URL in a shared context; connect captures are attach-limited.
                    void cause;
                    return false;
                }
            };
            const onRequest = (request) => {
                if (inScope(request))
                    collector.request(request);
            };
            const onResponse = (response) => {
                if (inScope(response.request()))
                    collector.response(response);
            };
            const onFailed = (request) => {
                if (inScope(request))
                    collector.failed(request);
            };
            const onFinished = (request) => {
                if (inScope(request))
                    collector.finished(request);
            };
            context.on("request", onRequest);
            context.on("response", onResponse);
            context.on("requestfailed", onFailed);
            context.on("requestfinished", onFinished);
            this.stopNetwork = () => {
                context.off("request", onRequest);
                context.off("response", onResponse);
                context.off("requestfailed", onFailed);
                context.off("requestfinished", onFinished);
            };
        }
        this.observePage(options.page);
    }
    setStep(index) {
        this.stepIndex = index;
    }
    /** Manual page fetch can conceal a redirect response from Playwright. */
    opaqueRequestRedirect() {
        if (!this.sealed && this.enabled.has("network"))
            this.opaqueRedirectObserved = true;
    }
    nextSequence() {
        return this.sequence + 1;
    }
    lastSequence() {
        return this.sequence;
    }
    /** Selected event content and its final privacy projection have both settled. */
    captureFinalized() {
        return this.finalizationCompleted;
    }
    /** Drain selected network content and freeze the result before browser teardown. */
    async finish() {
        this.stopNetwork?.();
        this.stopNetwork = undefined;
        for (const owner of this.stopListeners.keys())
            this.releaseListeners(owner);
        this.pages = new WeakSet();
        try {
            await this.network?.finish();
        }
        finally {
            try {
                await this.finalizeEventPrivacy();
            }
            finally {
                this.sealed = true;
            }
        }
        this.finalizationCompleted = true;
    }
    /** Report selected popup event families with unrecoverable pre-discovery gaps. */
    limitations() {
        const popupGaps = [...this.incompleteFamilies].map((family) => `Popup ${family} events before Page discovery are unavailable; later events are retained.`);
        const gaps = [...popupGaps, ...(this.network?.limitations() ?? [])];
        if (this.opaqueRedirectObserved)
            gaps.push("A request step received an opaque redirect; its response status and Location may be unavailable in network events.");
        if (this.sourcePrivacyIncomplete)
            gaps.push("Source transaction URLs or content were withheld because marked response values were unavailable.");
        if (this.dropped > 0)
            gaps.push("Browser event collection reached a selected resource budget; per-kind omissions and affected network transaction IDs are listed in events.omissions, and event coverage is incomplete.");
        return this.enabled.has("network") && !this.ownsContext
            ? [
                "Shared-context network capture excludes requests without a known root or descendant Page frame.",
                ...gaps,
            ]
            : gaps;
    }
    result() {
        const omittedKinds = new Map([...this.omittedKinds].map(([kind, omission]) => [
            kind,
            { count: omission.count, reasons: new Set(omission.reasons) },
        ]));
        return {
            retained: this.items.length,
            dropped: this.dropped,
            items: this.items,
            omissions: {
                by_kind: [...omittedKinds]
                    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
                    .map(([kind, omission]) => ({
                    kind,
                    count: omission.count,
                    reasons: [...omission.reasons].sort(),
                })),
                network_transactions: [...this.omittedNetwork]
                    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
                    .map(([transaction_id, omission]) => ({
                    transaction_id,
                    omitted_kinds: [...omission.kinds].sort(),
                    reasons: [...omission.reasons].sort(),
                })),
                network_transaction_range: this.network?.omittedTransactionRange() ?? null,
            },
        };
    }
    /** Apply final known secrets to retained event text independently of source readiness. */
    async finalizeEventPrivacy() {
        if (this.eventPrivacyFinalized)
            return;
        const sources = this.network?.sourcePrivacy() ?? new Map();
        const learnedSecrets = this.secrets.hasLearnedResponseSecrets();
        if (sources.size === 0 && !learnedSecrets)
            return;
        let retained = 0;
        for (const original of this.items) {
            const sourceReady = "transaction_id" in original
                ? sources.get(original.transaction_id)
                : undefined;
            if (sourceReady === undefined && !learnedSecrets) {
                this.items[retained++] = original;
                continue;
            }
            const ready = sourceReady ?? true;
            if (!ready)
                this.sourcePrivacyIncomplete = true;
            const oldCost = retainedEventCost(original, this.limits.max_event_allocation_bytes);
            this.retained.refund(oldCost);
            const available = Math.min(this.limits.max_event_allocation_bytes, this.retained.remaining);
            const extra = eventTextUnits(original.kind === "network-content"
                ? {
                    headers: original.headers,
                    message: original.body.state === "unavailable"
                        ? original.body.message
                        : "",
                }
                : original);
            let reason = "transaction_id" in original &&
                this.secrets.redactionAllocationCost(extra, "response") + 4096 >
                    this.limits.max_network_metadata_allocation_bytes
                ? "max-network-metadata-allocation-bytes"
                : undefined;
            const bodyCopy = original.kind === "network-content" &&
                original.body.state === "captured"
                ? Math.max(this.secrets.redactionAllocationCost(original.body.bytes, "response"), Math.ceil(original.body.bytes / 3) * 4 * 8 + 2)
                : 0;
            const workingCost = oldCost +
                this.secrets.redactionAllocationCost(extra, "response") +
                bodyCopy +
                4096;
            reason ??=
                workingCost > this.limits.max_event_allocation_bytes
                    ? "max-event-allocation-bytes"
                    : workingCost > available
                        ? "max-total-event-allocation-bytes"
                        : undefined;
            let event = original;
            if (reason === undefined) {
                event =
                    "transaction_id" in original
                        ? await this.protectNetworkEvent(original, ready, Math.max(1, available))
                        : this.protectTextEvent(original);
                const cost = retainedEventCost(event, this.limits.max_event_allocation_bytes);
                reason =
                    cost > this.limits.max_event_allocation_bytes
                        ? "max-event-allocation-bytes"
                        : this.retained.tryCharge(cost)
                            ? undefined
                            : "max-total-event-allocation-bytes";
                if (reason === undefined) {
                    this.items[retained++] = event;
                    continue;
                }
            }
            this.omitEvent(original.kind, reason);
            if ("transaction_id" in original)
                this.omitNetwork(original.transaction_id, original.kind, reason);
        }
        this.items.length = retained;
        this.eventPrivacyFinalized = true;
    }
    protectUrl(value) {
        const url = this.secrets.sanitizeUrl(value.url, "response");
        return { ...url, redacted: url.redacted || value.redacted };
    }
    protectTextEvent(event) {
        switch (event.kind) {
            case "console":
                return {
                    ...event,
                    url: event.url === null ? null : this.protectUrl(event.url),
                    level: this.secrets.redact(event.level, "response"),
                    text: this.secrets.redact(event.text, "response"),
                };
            case "page-error":
                return {
                    ...event,
                    message: this.secrets.redact(event.message, "response"),
                    stack: event.stack === null
                        ? null
                        : this.secrets.redact(event.stack, "response"),
                };
            case "websocket-frame-sent":
            case "websocket-frame-received":
                return event.payload_type === "text"
                    ? {
                        ...event,
                        url: this.protectUrl(event.url),
                        payload_text: this.secrets.redact(event.payload_text, "response"),
                    }
                    : { ...event, url: this.protectUrl(event.url) };
            case "websocket-opened":
            case "websocket-closed":
                return { ...event, url: this.protectUrl(event.url) };
            case "download-cancelled":
                return {
                    ...event,
                    url: this.protectUrl(event.url),
                    suggested_filename: this.secrets.redact(event.suggested_filename, "response"),
                };
            default:
                return {
                    ...event,
                    url: event.url === null ? null : this.protectUrl(event.url),
                    name: event.name === null
                        ? null
                        : this.secrets.redact(event.name, "response"),
                };
        }
    }
    async protectNetworkEvent(event, ready, available) {
        const message = "Source transaction data was withheld because its marked response fields could not be read safely.";
        if (event.kind === "network-content") {
            if (!ready) {
                return {
                    ...event,
                    headers: event.headers.state === "not_requested"
                        ? event.headers
                        : { state: "unavailable", message },
                    body: event.body.state === "not_requested" ||
                        event.body.state === "not_exposed"
                        ? event.body
                        : { state: "unavailable", reason: "body-read-failed", message },
                };
            }
            const headers = event.headers.state === "unavailable"
                ? {
                    ...event.headers,
                    message: this.secrets.redact(event.headers.message, "response"),
                }
                : event.headers.state !== "captured"
                    ? event.headers
                    : {
                        state: "captured",
                        items: event.headers.items.map((item) => {
                            const name = this.secrets.redact(item.name, "response"), value = item.value === null
                                ? null
                                : this.secrets.redact(item.value, "response");
                            return {
                                ...item,
                                name,
                                value,
                                redacted: item.redacted ||
                                    name !== item.name ||
                                    value !== item.value,
                            };
                        }),
                    };
            let body = event.body;
            if (body.state === "unavailable")
                body = {
                    ...body,
                    message: this.secrets.redact(body.message, "response"),
                };
            if (body.state === "captured") {
                const prior = body;
                const readOptions = {
                    redactionScope: "response",
                    timeoutMs: 5000,
                    maxBodyBytes: this.limits.max_network_body_bytes,
                    maxBodyAllocationBytes: Math.min(this.limits.max_network_body_allocation_bytes, available),
                    maxHeaderAllocationBytes: this.limits.max_network_header_allocation_bytes,
                    maxMetadataAllocationBytes: this.limits.max_network_metadata_allocation_bytes,
                };
                const protectedBody = await captureNetworkBody(async () => Buffer.from(prior.content, "base64"), event.phase, () => ({
                    value: prior.media_type,
                    redaction: this.networkBodyRedaction.get(event) ?? "unknown",
                    declarationNames: [CONTENT_TYPE_HEADER],
                }), this.secrets, readOptions);
                body =
                    protectedBody.state === "omitted"
                        ? { state: "unavailable", reason: "body-read-failed", message }
                        : protectedBody;
                if (body.state === "captured")
                    body = { ...body, redacted: body.redacted || prior.redacted };
            }
            return { ...event, headers, body };
        }
        if (!("transaction_id" in event) || !("url" in event))
            return event;
        const url = ready
            ? this.protectUrl(event.url)
            : { url: "", origin: null, query_parameter_names: [], redacted: true };
        const metadata = {
            url: { ...url, redacted: url.redacted || event.url.redacted },
            method: this.secrets.redact(event.method, "response"),
            resource_type: this.secrets.redact(event.resource_type, "response"),
            header_names: event.header_names.map((name) => ready
                ? this.secrets.redact(name, "response")
                : "[REDACTED:source-unavailable]"),
        };
        return event.kind === "request-failed"
            ? {
                ...event,
                ...metadata,
                failure: ready
                    ? this.secrets.redact(event.failure, "response")
                    : message,
            }
            : { ...event, ...metadata };
    }
    push(event, bodyRedaction) {
        this.sequence += 1;
        const cost = allocationCost(event, this.limits.max_event_allocation_bytes) + 128;
        const reason = this.admissionReason(cost) ??
            (this.retained.tryCharge(cost)
                ? undefined
                : "max-total-event-allocation-bytes");
        if (reason !== undefined) {
            this.omitEvent(event.kind, reason);
            return { status: "omitted", sequence: this.sequence, reason };
        }
        const parsed = browserScenarioEventSchema.parse({
            ...event,
            sequence: this.sequence,
            step_index: this.stepIndex,
        });
        if (bodyRedaction !== undefined)
            this.networkBodyRedaction.set(parsed, bodyRedaction);
        this.items.push(parsed);
        return { status: "retained", sequence: this.sequence };
    }
    admitText(kind, ...values) {
        return this.admitProducerText(kind, values, false).status === "retained";
    }
    /** Admit conservative output cost before running redaction or cloning. */
    admitProducerText(kind, values, networkMetadata) {
        let cost = 4096;
        for (const value of values) {
            cost += this.secrets.redactionAllocationCost(value.length);
        }
        const reason = networkMetadata &&
            cost > this.limits.max_network_metadata_allocation_bytes
            ? "max-network-metadata-allocation-bytes"
            : this.admissionReason(cost);
        if (reason !== undefined) {
            this.sequence += 1;
            this.omitEvent(kind, reason);
            return { status: "omitted", sequence: this.sequence, reason };
        }
        return { status: "retained", sequence: this.sequence + 1 };
    }
    admissionReason(cost) {
        if (this.sealed || this.items.length >= this.limits.max_events)
            return "max-events";
        if (cost > this.limits.max_event_allocation_bytes)
            return "max-event-allocation-bytes";
        if (cost > this.retained.remaining)
            return "max-total-event-allocation-bytes";
        return undefined;
    }
    admitContentBody(input) {
        const kind = "network-content";
        const eventCost = allocationCost({
            kind,
            sequence: this.sequence + 1,
            step_index: this.stepIndex,
            transaction_id: input.transactionId,
            source_event_sequence: input.sourceEventSequence,
            phase: input.phase,
            headers: input.headers,
            body: {
                state: "captured",
                representation: input.phase === "request"
                    ? "browser-exposed-request-bytes"
                    : "playwright-response-body-bytes",
                encoding: "base64",
                content: null,
                bytes: input.observedBytes,
                sha256: "0".repeat(64),
                media_type: null,
                media_type_source: "content-type-header",
                redacted: false,
            },
        }, this.limits.max_event_allocation_bytes) -
            64 +
            input.allocationBytes +
            (input.mediaType === undefined
                ? 0
                : Math.max(input.mediaType.length * 8 + 2, this.secrets.redactionAllocationCost(input.mediaType.length))) +
            128;
        const reason = this.admissionReason(eventCost);
        if (reason !== undefined) {
            this.sequence += 1;
            this.omitEvent(kind, reason);
            return { status: "omitted", sequence: this.sequence, reason };
        }
        return { status: "retained", sequence: this.sequence + 1 };
    }
    omitEvent(kind, reason) {
        this.dropped += 1;
        let omission = this.omittedKinds.get(kind);
        if (omission === undefined) {
            omission = { count: 0, reasons: new Set() };
            this.omittedKinds.set(kind, omission);
        }
        omission.count += 1;
        omission.reasons.add(reason);
    }
    omitNetwork(transactionId, kind, reason) {
        let omission = this.omittedNetwork.get(transactionId);
        if (omission === undefined) {
            omission = { kinds: new Set(), reasons: new Set() };
            this.omittedNetwork.set(transactionId, omission);
        }
        omission.kinds.add(kind);
        omission.reasons.add(reason);
    }
    admitOwner(kind) {
        if (this.stopListeners.size < MAX_LISTENER_OWNERS)
            return true;
        this.sequence += 1;
        this.omitEvent(kind, "max-listener-owners");
        return false;
    }
    retainListener(owner, stop) {
        let stops = this.stopListeners.get(owner);
        if (stops === undefined) {
            stops = new Set();
            this.stopListeners.set(owner, stops);
        }
        stops.add(stop);
    }
    releaseListeners(owner) {
        const stops = this.stopListeners.get(owner);
        this.stopListeners.delete(owner);
        for (const stop of stops ?? [])
            stop();
    }
    observePage(page) {
        if (this.enabled.size > 0) {
            const onClose = () => {
                this.releaseListeners(page);
            };
            page.on("close", onClose);
            this.retainListener(page, () => page.off("close", onClose));
        }
        if (this.enabled.has("console")) {
            const onConsole = (message) => this.console(message);
            page.on("console", onConsole);
            this.retainListener(page, () => page.off("console", onConsole));
        }
        if (this.enabled.has("page-errors")) {
            const onError = (error) => {
                if (!this.admitText("page-error", error.message, error.stack ?? ""))
                    return;
                this.push({
                    kind: "page-error",
                    message: this.secrets.redact(error.message),
                    stack: error.stack === undefined ? null : this.secrets.redact(error.stack),
                });
            };
            page.on("pageerror", onError);
            this.retainListener(page, () => page.off("pageerror", onError));
        }
        if (this.enabled.has("websockets")) {
            const onWebSocket = (socket) => this.webSocket(socket);
            page.on("websocket", onWebSocket);
            this.retainListener(page, () => page.off("websocket", onWebSocket));
        }
        if (this.enabled.has("frames")) {
            const onAttached = (frame) => this.frame("frame-attached", frame);
            const onDetached = (frame) => this.frame("frame-detached", frame);
            const onNavigated = (frame) => this.frame("frame-navigated", frame);
            page.on("frameattached", onAttached);
            page.on("framedetached", onDetached);
            page.on("framenavigated", onNavigated);
            this.retainListener(page, () => page.off("frameattached", onAttached));
            this.retainListener(page, () => page.off("framedetached", onDetached));
            this.retainListener(page, () => page.off("framenavigated", onNavigated));
        }
        if (this.enabled.has("workers")) {
            const onWorker = (worker) => this.worker(worker);
            page.on("worker", onWorker);
            this.retainListener(page, () => page.off("worker", onWorker));
        }
        // Any selected family needs descendant discovery in shared contexts.
        // Popup lifecycle records remain gated on their own selector below.
        if (this.enabled.size > 0) {
            const onPopup = (popup) => this.popup(popup);
            page.on("popup", onPopup);
            this.retainListener(page, () => page.off("popup", onPopup));
        }
        if (this.enabled.has("downloads")) {
            const onDownload = (download) => this.download(download);
            page.on("download", onDownload);
            this.retainListener(page, () => page.off("download", onDownload));
        }
    }
    safeUrl(value) {
        return this.secrets.sanitizeUrl(value);
    }
    console(message) {
        const rawText = message.text();
        const location = message.location();
        if (!this.admitText("console", rawText, location.url, message.type()))
            return;
        this.push({
            kind: "console",
            level: this.secrets.redact(message.type()),
            text: this.secrets.redact(rawText),
            url: location.url === "" ? null : this.safeUrl(location.url),
        });
    }
    webSocket(socket) {
        if (!this.admitOwner("websocket-opened"))
            return;
        if (!this.admitText("websocket-opened", socket.url()))
            return;
        const url = this.safeUrl(socket.url());
        this.push({ kind: "websocket-opened", url });
        const onSent = ({ payload }) => this.webSocketFrame("websocket-frame-sent", url, payload);
        const onReceived = ({ payload }) => this.webSocketFrame("websocket-frame-received", url, payload);
        const onClose = () => {
            this.push({ kind: "websocket-closed", url });
            this.releaseListeners(socket);
        };
        socket.on("framesent", onSent);
        socket.on("framereceived", onReceived);
        socket.on("close", onClose);
        this.retainListener(socket, () => socket.off("framesent", onSent));
        this.retainListener(socket, () => socket.off("framereceived", onReceived));
        this.retainListener(socket, () => socket.off("close", onClose));
    }
    webSocketFrame(kind, url, payload) {
        const bytes = Buffer.byteLength(payload);
        const isText = typeof payload === "string";
        if (!isText) {
            this.push({
                kind,
                url,
                payload_type: "binary",
                payload_bytes: bytes,
                payload_text: null,
                truncated: false,
            });
            return;
        }
        if (!this.admitText(kind, payload))
            return;
        const text = this.secrets.redact(payload);
        this.push({
            kind,
            url,
            payload_type: "text",
            payload_bytes: bytes,
            payload_text: text,
            truncated: false,
        });
    }
    frame(kind, frame) {
        if (!this.admitText(kind, frame.url(), frame.name()))
            return;
        this.push({
            kind,
            url: frame.url() === "" ? null : this.safeUrl(frame.url()),
            name: frame.name() === "" ? null : this.secrets.redact(frame.name()),
        });
    }
    worker(worker) {
        if (!this.admitOwner("worker-created") ||
            !this.admitText("worker-created", worker.url()))
            return;
        const details = {
            url: this.safeUrl(worker.url()),
            name: null,
        };
        this.push({ kind: "worker-created", ...details });
        const onClose = () => {
            this.push({ kind: "worker-closed", ...details });
            this.releaseListeners(worker);
        };
        worker.on("close", onClose);
        this.retainListener(worker, () => worker.off("close", onClose));
    }
    popup(page) {
        if (this.pages.has(page))
            return;
        if (!this.admitOwner("popup-opened"))
            return;
        this.pages.add(page);
        for (const family of [
            "frames",
            "workers",
            "websockets",
            "downloads",
        ])
            if (this.enabled.has(family))
                this.incompleteFamilies.add(family);
        if (this.enabled.has("popups")) {
            const url = page.url();
            if (this.admitText("popup-opened", url))
                this.push({
                    kind: "popup-opened",
                    url: url === "" ? null : this.safeUrl(url),
                    name: null,
                });
            const onClose = () => {
                if (!this.admitText("popup-closed", page.url()))
                    return;
                this.push({
                    kind: "popup-closed",
                    url: page.url() === "" ? null : this.safeUrl(page.url()),
                    name: null,
                });
            };
            page.on("close", onClose);
            this.retainListener(page, () => page.off("close", onClose));
        }
        this.observePage(page);
    }
    download(download) {
        if (this.admitText("download-cancelled", download.suggestedFilename(), download.url()))
            this.push({
                kind: "download-cancelled",
                suggested_filename: this.secrets.redact(download.suggestedFilename()),
                url: this.safeUrl(download.url()),
            });
        void download.cancel().catch((cause) => {
            // best-effort cleanup: download cancellation must not reject unhandled.
            void cause;
        });
    }
}
