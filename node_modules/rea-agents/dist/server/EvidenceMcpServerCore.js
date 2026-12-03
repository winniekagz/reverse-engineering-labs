import { DEFAULT_MCP_MAX_INPUT_ELEMENTS } from "../config/mcpInputBudget.js";
import { DEFAULT_MCP_TOOLS_LIST_PAGE_BUDGET, } from "../config/mcpToolsListPageBudget.js";
import { advertiseToolInput, } from "../contracts/advertisedTool.js";
import { hasGuaranteedObjectOutputRoot, omitAdvertisedOutputJsonSchema, transformAdvertisedInputJsonSchema, } from "../contracts/toolSchemaMetadata.js";
import { projectedErrorEncoding, } from "./ToolResultDelivery.js";
import { RequestTrackingMcpServer } from "./RequestTrackingMcpServer.js";
import { AnalysisTargetFailureError } from "../domain/analysisErrorCore.js";
import { DISCOVER_TOOLS } from "../contracts/catalog/catalogDiscovery.js";
import { ProgressiveToolCatalog } from "./ProgressiveToolCatalog.js";
import { canReferenceInlineEvidence } from "./evidenceInputRegistration.js";
import { currentMcpToolRequest } from "./McpToolRequest.js";
import { advertisedToolPresentation, resolveMcpOutputSchemaProfile, COMPACT_INPUT_SCHEMA_PRESENTATION, } from "../contracts/mcpSchemaPresentation.js";
import { ErrorEvidenceTransport } from "./ErrorEvidenceTransport.js";
import { isRecord } from "../kernel/isRecord.js";
import { RETAINED_SUMMARY_VIEW_TOOL } from "./retainedSummaryDelivery.js";
import { registerRetainedEvidenceResource } from "./retainedEvidenceResource.js";
/** Capture caller selections and issues at the canonical SDK validation boundary. */
const captureInputValidation = (tool, schema, pageable, record) => {
    const standard = schema["~standard"];
    // Zod issues feed field-level diagnostics; the delivery selection is
    // captured for every vendor, since every admitted call has its own.
    const zod = standard.vendor === "zod";
    return {
        ...schema,
        "~standard": {
            ...standard,
            validate: (value) => {
                const context = currentMcpToolRequest();
                const capture = (result) => {
                    if (zod && context?.tool === tool && result.issues !== undefined)
                        context.validation = {
                            issues: result.issues,
                            input: value,
                        };
                    if (zod && result.issues === undefined)
                        context?.captureCallerParameters(tool, value, result.value);
                    if (result.issues === undefined && context?.tool === tool)
                        context.deliverySelection = {
                            detail: isRecord(value) ? value.detail : undefined,
                            pageable,
                            record: record(),
                        };
                    return result;
                };
                const result = standard.validate(value);
                return result instanceof Promise
                    ? result.then(capture)
                    : capture(result);
            },
        },
    };
};
/** A Zod schema whose standard interface exposes a JSON Schema projection. */
const hasAdvertisedInputJsonSchema = (value) => {
    if (typeof value !== "object" || value === null)
        return false;
    const standard = Reflect.get(value, "~standard");
    if (typeof standard !== "object" || standard === null)
        return false;
    const jsonSchema = Reflect.get(standard, "jsonSchema");
    return (typeof jsonSchema === "object" &&
        jsonSchema !== null &&
        Reflect.get(jsonSchema, "input") !== undefined);
};
/** Bind oversized MCP error recovery to this server's Evidence ledger. */
export class EvidenceMcpServerCore extends RequestTrackingMcpServer {
    recordEvidence;
    delivery;
    advertisedToolFamilies;
    toolsListPageBudget;
    registrations = new Map();
    closeHooks = [];
    transportCloseHooks = [];
    transportOncloseInstalled = false;
    progressiveCatalog;
    discoveryTool;
    catalogChangeDepth = 0;
    catalogChanged = false;
    analysisSettings;
    /** Transport-owned Evidence uses the same lifetime as application writes. */
    withAdmittedAnalysis;
    identity;
    /** Register an awaitable cleanup hook settled during {@link close}. */
    registerCloseHook(close, options = {}) {
        this.closeHooks.push({
            close,
            failureMessage: options.failureMessage,
            alwaysAggregate: options.alwaysAggregate === true,
        });
    }
    /** Register a synchronous cleanup notification fired when the transport closes. */
    registerTransportCloseHook(onClose) {
        this.transportCloseHooks.push(onClose);
        if (this.transportOncloseInstalled)
            return;
        this.transportOncloseInstalled = true;
        const previousOnclose = this.server.onclose;
        this.server.onclose = () => {
            try {
                previousOnclose?.();
            }
            finally {
                for (const hook of this.transportCloseHooks) {
                    try {
                        hook();
                    }
                    catch {
                        // Hooks own their own error logging; one failure must not block the rest.
                    }
                }
            }
        };
    }
    /** Close only the underlying MCP protocol/transport without running registered hooks. */
    closeProtocol() {
        return super.close();
    }
    /** Settle all registered close hooks without closing the underlying transport. */
    async closeRegisteredHooks() {
        if (this.closeHooks.length === 0)
            return;
        await this.settleCloseTasks(this.closeHooks.map((hook) => hook.close()));
    }
    async close() {
        await this.settleCloseTasks([
            super.close(),
            ...this.closeHooks.map((hook) => hook.close()),
        ]);
    }
    async settleCloseTasks(tasks) {
        const results = await Promise.allSettled(tasks);
        const failures = results.flatMap((result) => result.status === "rejected" ? [result.reason] : []);
        if (failures.length === 0)
            return;
        const alwaysAggregateHook = [...this.closeHooks]
            .reverse()
            .find((hook) => hook.alwaysAggregate);
        if (alwaysAggregateHook !== undefined)
            throw new AggregateError(failures, alwaysAggregateHook.failureMessage ?? "REA server cleanup failed");
        if (failures.length === 1)
            throw failures[0];
        const message = [...this.closeHooks]
            .reverse()
            .find((hook) => hook.failureMessage !== undefined)?.failureMessage ??
            "REA server cleanup failed";
        throw new AggregateError(failures, message);
    }
    /** Composition supplies identity without importing the canonical schema graph. */
    get catalogIdentity() {
        if (this.identity === undefined)
            throw new Error("MCP catalog identity has not been configured");
        return this.progressiveCatalog?.identity ?? this.identity;
    }
    /** Install discovery after canonical registrations, before connecting. */
    enableProgressiveCatalog() {
        if (this.progressiveCatalog !== undefined)
            return;
        const { name, ...config } = DISCOVER_TOOLS;
        // Transport discovery has no target or analysis lifecycle. Domain tools
        // continue through registerTool and their original named handlers. Its
        // advertisement still follows the selected input presentation.
        const adapter = super.registerTool(name, { ...config, ...this.presentInput(name, config) }, (input, context) => {
            context.mcpReq.signal.throwIfAborted();
            return catalog.discover(input);
        });
        const catalog = new ProgressiveToolCatalog(this.registrations, adapter, this.catalogIdentity, (change) => {
            this.catalogChangeDepth++;
            try {
                change();
            }
            finally {
                this.catalogChangeDepth--;
                if (this.catalogChangeDepth === 0 && this.catalogChanged) {
                    this.catalogChanged = false;
                    super.sendToolListChanged();
                }
            }
        }, () => this.delivery);
        this.discoveryTool = adapter;
        this.progressiveCatalog = catalog;
    }
    sendToolListChanged() {
        if (this.catalogChangeDepth > 0)
            this.catalogChanged = true;
        else
            super.sendToolListChanged();
    }
    evidenceLookup;
    servesRetainedEvidence = false;
    /**
     * Serve `rea://evidence/{evidence_id}` from the session ledger. The
     * template is registered once, before connecting, so the resource
     * capability is advertised; a deferred server registers it before its
     * runtime, and its ledger lookup attaches with the runtime.
     */
    serveRetainedEvidence(lookup) {
        if (lookup !== undefined)
            this.evidenceLookup = lookup;
        if (this.servesRetainedEvidence)
            return;
        this.servesRetainedEvidence = true;
        registerRetainedEvidenceResource(this, () => ({
            lookup: this.evidenceLookup,
            budgetBytes: this.delivery.resultBudgetBytes,
        }));
    }
    /** Attach the process-owned session only after lazy runtime construction. */
    attachRuntime(recordEvidence, delivery, identity) {
        if (this.identity !== undefined &&
            this.identity.digests.combined_sha256 !== identity.digests.combined_sha256)
            throw new Error("MCP catalog identity does not match runtime");
        this.recordEvidence = recordEvidence;
        this.delivery = delivery;
        this.identity = identity;
    }
    promptCompletion;
    bindPromptCompletion(completion) {
        this.promptCompletion = completion;
        return completion;
    }
    registerCanonicalPrompt(name, config, callback) {
        return super.registerPrompt(name, config, callback);
    }
    presentation;
    maximumInputElements;
    evidenceReferenceAlternatives = new Set();
    registerEvidenceReferenceAlternative(name) {
        this.evidenceReferenceAlternatives.add(name);
    }
    constructor(info, options, recordEvidence, delivery, compactPresentation = COMPACT_INPUT_SCHEMA_PRESENTATION, outputSchemaProfile = resolveMcpOutputSchemaProfile(undefined), identity, advertisedToolFamilies = undefined, recordedTools, toolsListPageBudget = DEFAULT_MCP_TOOLS_LIST_PAGE_BUDGET) {
        const maximumInputElements = options.maxToolInputElements ?? DEFAULT_MCP_MAX_INPUT_ELEMENTS;
        super(info, { ...options, maxToolInputElements: maximumInputElements });
        this.recordEvidence = recordEvidence;
        this.delivery = delivery;
        this.advertisedToolFamilies = advertisedToolFamilies;
        this.toolsListPageBudget = toolsListPageBudget;
        this.maximumInputElements = maximumInputElements;
        this.presentation = advertisedToolPresentation(outputSchemaProfile, compactPresentation, recordedTools);
        this.identity = identity;
    }
    /**
     * Compact advertised input schemas and bound or omit output-schema
     * advertisements. Canonical parsers and contracts remain registered; both
     * output profiles validate successful structured results locally.
     * The signatures mirror the SDK's registrations so call sites keep their
     * inferred handler argument types.
     */
    registerTool(name, config, callback) {
        if (canReferenceInlineEvidence(config.inputSchema))
            this.registerEvidenceReferenceAlternative(name);
        const advertised = this.advertisesTool(name);
        const presented = advertised ? this.presentInput(name, config) : config;
        const outputSchema = this.presentation.output === undefined &&
            config.outputSchema !== undefined &&
            hasGuaranteedObjectOutputRoot(config.outputSchema)
            ? omitAdvertisedOutputJsonSchema(config.outputSchema)
            : config.outputSchema;
        const registeredConfig = advertised
            ? {
                ...config,
                ...(presented.description === undefined
                    ? {}
                    : { description: presented.description }),
                ...(presented.inputSchema === undefined
                    ? {}
                    : {
                        inputSchema: captureInputValidation(name, presented.inputSchema, this.advertisesTool(RETAINED_SUMMARY_VIEW_TOOL), () => this.recordEvidence),
                    }),
                ...(outputSchema === undefined ? {} : { outputSchema }),
            }
            : outputSchema === undefined
                ? config
                : { ...config, outputSchema };
        const scoped = async (input, context) => {
            const request = currentMcpToolRequest();
            request?.beginHandler();
            try {
                const normalized = (original) => request === undefined
                    ? original
                    : {
                        ...original,
                        mcpReq: {
                            ...original.mcpReq,
                            signal: AbortSignal.any([
                                request.cancellation.signal,
                                original.mcpReq.signal,
                            ]),
                        },
                    };
                const invoke = () => config.inputSchema === undefined
                    ? callback(normalized(input))
                    : callback(input, normalized(context));
                let result;
                try {
                    result = await (this.analysisSettings === undefined
                        ? invoke()
                        : this.analysisSettings.run(invoke));
                }
                catch (cause) {
                    // The SDK flattens a thrown handler failure into one text block and
                    // JSON-RPC errors are for protocol faults, so a target failure that
                    // escapes a handler is still returned as a projected tool result.
                    // Its message can name target bytes, so it is marked as such.
                    if (!(cause instanceof AnalysisTargetFailureError))
                        throw cause;
                    result = this.delivery.toErrorToolResult(cause, true);
                }
                if (request !== undefined)
                    request.projectedErrorEncoding = projectedErrorEncoding(result);
                return result;
            }
            finally {
                request?.finishHandler();
            }
        };
        const registered = this.bindTool(name, registeredConfig, scoped);
        if (!advertised)
            registered.disable();
        return registered;
    }
    /**
     * The input schema and tool description this server advertises for one
     * registration: the compact presentation, whose guidance joins the
     * description. A registration without an input schema is unchanged. Every
     * listed tool, including
     * transport discovery, takes this one path.
     */
    presentInput(name, config) {
        const { description, inputSchema } = config;
        const { input } = this.presentation;
        if (inputSchema === undefined || !hasAdvertisedInputJsonSchema(inputSchema))
            return config;
        let draft2020;
        const projectDraft2020 = () => {
            if (draft2020 !== undefined)
                return draft2020;
            const projected = inputSchema["~standard"].jsonSchema.input({ target: "draft-2020-12" });
            draft2020 = isRecord(projected)
                ? advertiseToolInput(description, projected, input)
                : { description, inputSchema: undefined };
            return draft2020;
        };
        return {
            ...this.describeTool(name, () => projectDraft2020().description),
            inputSchema: transformAdvertisedInputJsonSchema(inputSchema, (projected) => advertiseToolInput(description, projected, input).inputSchema, (target) => target === "draft-2020-12"
                ? projectDraft2020().inputSchema
                : undefined),
        };
    }
    /**
     * The listed description: guidance the compact input schema omits follows
     * the registered description. Reading it projects the schema.
     */
    describeTool(_name, advertised) {
        const described = advertised();
        return described === undefined ? {} : { description: described };
    }
    /** Whether this process advertises one named operation. */
    advertisesTool(_name) {
        return true;
    }
    /** Provider probes consult the registration scope before doing work. */
    advertisesFamily(family) {
        return (this.advertisedToolFamilies === undefined ||
            this.advertisedToolFamilies.has(family));
    }
    bindTool(name, config, callback) {
        const registered = super.registerTool(name, config, callback);
        this.registrations.set(name, registered);
        return registered;
    }
    /** Snapshot currently enabled (advertised) tools for unknown-tool hints. */
    advertisedToolCatalog() {
        const tools = [];
        for (const [name, registered] of this.registrations) {
            if (registered.enabled)
                tools.push({ name, description: registered.description });
        }
        const discoveryAvailable = this.progressiveCatalog !== undefined &&
            this.discoveryTool?.enabled === true;
        if (discoveryAvailable)
            tools.push({
                name: DISCOVER_TOOLS.name,
                description: this.discoveryTool?.description ?? DISCOVER_TOOLS.description,
            });
        return {
            tools,
            discoveryAvailable,
            ...(discoveryAvailable && this.progressiveCatalog !== undefined
                ? { unloadedTools: this.progressiveCatalog.unloadedTools() }
                : {}),
        };
    }
    /** Preserve the SDK transport lifecycle while retaining oversized errors. */
    connect(transport) {
        // HTTP reuses the analysis server after draining the previous transport.
        // Reset visibility while disconnected, before the next initialize/list.
        if (!this.isConnected())
            this.progressiveCatalog?.reset();
        return super.connect(new ErrorEvidenceTransport(transport, () => this.recordEvidence, () => this.delivery, () => this.withAdmittedAnalysis, this.presentation.output, this.maximumInputElements, this.evidenceReferenceAlternatives, this.toolsListPageBudget, () => this.advertisedToolCatalog()));
    }
}
