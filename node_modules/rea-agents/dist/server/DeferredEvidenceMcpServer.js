import { EvidenceMcpServerCore, } from "./EvidenceMcpServerCore.js";
import { currentMcpRequestSignal } from "./ErrorEvidenceTransport.js";
import { promptArgumentsSchema } from "./promptArguments.js";
import { SERVER_START_FAILED } from "./serverStartFailure.js";
import { OwnerCancellation } from "../domain/analysisErrorCore.js";
import { isToolFamilyAdvertised } from "../contracts/toolFamilyIds.js";
import { serverInstructions } from "./serverInstructions.js";
/** Borrow the build-owned wire projection while retaining the canonical parser. */
const recordedProjection = (schema, projection) => ({
    "~standard": {
        ...schema["~standard"],
        jsonSchema: { input: () => projection, output: () => projection },
    },
});
/** One SDK server, with async canonical validation installed on first use. */
export class DeferredEvidenceMcpServer extends EvidenceMcpServerCore {
    initialize;
    tools = new Map();
    prompts = new Map();
    loading;
    /** Close cancels in-flight startup rather than waiting for it to finish. */
    startup = new AbortController();
    closing = false;
    closeAttempt;
    protocolClosed = false;
    runtimeClosed = false;
    runtimeCleanup;
    materializing = false;
    canAdvertise;
    constructor(catalog, delivery, initialize, options = {}) {
        const families = options.toolFamilies;
        const recordedCompactTools = options.outputProfile === "compact"
            ? new Set(Object.keys(catalog.compactOutputSchemas ?? {}))
            : undefined;
        const advertisesTool = (tool) => isToolFamilyAdvertised(families, catalog.toolFamilies[tool]);
        super(catalog.info, {
            // For a scoped connection the SDK advertises the capabilities of the
            // admitted registrations, including whether there are any prompts.
            capabilities: families === undefined ? catalog.capabilities : {},
            instructions: families === undefined
                ? catalog.instructions
                : serverInstructions(true, advertisesTool),
            ...(options.maximumInputElements === undefined
                ? {}
                : { maxToolInputElements: options.maximumInputElements }),
        }, undefined, delivery, options.compactPresentation, 
        // The recorded output shape supplies the SDK's result codec.
        // Listings omit it (or serve its recorded compact form) and the
        // canonical runtime validates results.
        options.outputProfile === "compact" ? "recorded" : "off", 
        // Scoped digests belong to the canonical runtime, which attaches them
        // before serving any tool or prompt that can report an identity.
        families === undefined
            ? (options.identity ?? catalog.identity)
            : undefined, families, recordedCompactTools, options.toolsListPageBudget);
        this.initialize = initialize;
        this.canAdvertise = advertisesTool;
        // The runtime attaches the session ledger; until then nothing is retained.
        this.serveRetainedEvidence(undefined);
        for (const name of catalog.evidenceReferenceAlternatives)
            this.registerEvidenceReferenceAlternative(name);
        for (const tool of catalog.tools) {
            const { name, inputSchema, outputSchema, ...metadata } = tool;
            let binding;
            const input = {
                "~standard": {
                    version: 1,
                    vendor: "rea",
                    jsonSchema: { input: () => inputSchema, output: () => inputSchema },
                    validate: async (value) => {
                        await this.ensureRuntime();
                        const canonical = binding.registered.inputSchema;
                        if (canonical === undefined || canonical === input)
                            throw new Error(SERVER_START_FAILED);
                        return canonical["~standard"].validate(value);
                    },
                },
            };
            const advertisedOutputSchema = options.outputProfile === "compact"
                ? (catalog.compactOutputSchemas?.[name] ?? outputSchema)
                : outputSchema;
            const output = advertisedOutputSchema === undefined
                ? undefined
                : {
                    "~standard": {
                        version: 1,
                        vendor: "rea",
                        jsonSchema: {
                            input: () => advertisedOutputSchema,
                            output: () => advertisedOutputSchema,
                        },
                        validate: async (value) => {
                            await this.ensureRuntime();
                            const canonical = binding.registered.outputSchema;
                            if (canonical === undefined || canonical === output)
                                throw new Error(SERVER_START_FAILED);
                            return canonical["~standard"].validate(value);
                        },
                    },
                };
            const registered = super.bindTool(name, {
                ...metadata,
                inputSchema: input,
                ...(output === undefined ? {} : { outputSchema: output }),
            }, (async (args, ctx) => {
                await this.ensureRuntime();
                ctx.mcpReq.signal.throwIfAborted();
                if (binding.callback === undefined)
                    throw new Error(SERVER_START_FAILED);
                return binding.callback(args, ctx);
            }));
            if (!advertisesTool(name))
                registered.disable();
            binding = {
                registered,
                input: inputSchema,
                output: advertisedOutputSchema,
            };
            this.tools.set(name, binding);
        }
        const completion = {
            complete: async (...args) => {
                await this.ensureRuntime();
                currentMcpRequestSignal()?.throwIfAborted();
                if (this.promptCompletion === undefined)
                    throw new Error(SERVER_START_FAILED);
                return this.promptCompletion.complete(...args);
            },
        };
        for (const prompt of catalog.prompts) {
            const { name, parameters, title, description } = prompt;
            if (families !== undefined) {
                const required = catalog.promptRequirements[name];
                if (required === undefined)
                    throw new Error(SERVER_START_FAILED);
                if (!required.every(advertisesTool))
                    continue;
            }
            let binding;
            const argsSchema = promptArgumentsSchema({ arguments: parameters }, completion);
            const registered = super.registerCanonicalPrompt(name, {
                ...(title === undefined ? {} : { title }),
                ...(description === undefined ? {} : { description }),
                argsSchema,
            }, async (args, ctx) => {
                await this.ensureRuntime();
                ctx.mcpReq.signal.throwIfAborted();
                if (binding.callback === undefined)
                    throw new Error(SERVER_START_FAILED);
                return binding.callback(args, ctx);
            });
            binding = { registered };
            this.prompts.set(name, binding);
        }
    }
    advertisesTool(name) {
        return this.canAdvertise(name);
    }
    ensureRuntime() {
        if (this.closing)
            return Promise.reject(new Error("MCP connection is closed"));
        this.loading ??= Promise.resolve()
            .then(() => this.initialize(this, this.startup.signal))
            .catch(() => {
            throw new Error(SERVER_START_FAILED);
        });
        return this.loading;
    }
    /** Register an awaitable cleanup capability before runtime startup can fail. */
    ownRuntimeCleanup(close) {
        this.runtimeCleanup = close;
    }
    /** Materialize canonical registrations and close hooks into this server. */
    materialize(build) {
        this.materializing = true;
        try {
            build();
            if (this.tools.size !== 0 || this.prompts.size !== 0)
                throw new Error("MCP catalog does not match runtime registrations");
        }
        finally {
            this.materializing = false;
        }
    }
    closeRuntimeHooks() {
        return this.closeRegisteredHooks();
    }
    /**
     * Recorded tools already list their presented description; keep it rather
     * than project every canonical input schema when the runtime materializes.
     */
    describeTool(name, advertised) {
        const recorded = this.tools.get(name)?.registered.description;
        if (this.materializing && recorded !== undefined)
            return { description: recorded };
        return super.describeTool(name, advertised);
    }
    bindTool(name, config, callback) {
        const binding = this.tools.get(name);
        if (!this.materializing ||
            binding === undefined ||
            config.inputSchema === undefined ||
            (config.outputSchema === undefined) !== (binding.output === undefined))
            throw new Error("Unexpected MCP runtime registration");
        const canonical = callback;
        const guarded = async (args, ctx) => {
            ctx.mcpReq.signal.throwIfAborted();
            await this.ensureRuntime();
            ctx.mcpReq.signal.throwIfAborted();
            return canonical(args, ctx);
        };
        binding.callback = guarded;
        const { inputSchema: _input, outputSchema: _output, ...metadata } = config;
        binding.registered.update({
            ...metadata,
            paramsSchema: recordedProjection(config.inputSchema, binding.input),
            ...(config.outputSchema === undefined || binding.output === undefined
                ? {}
                : {
                    outputSchema: recordedProjection(config.outputSchema, binding.output),
                }),
            callback: guarded,
        });
        this.tools.delete(name);
        return binding.registered;
    }
    registerCanonicalPrompt(name, config, callback) {
        const binding = this.prompts.get(name);
        if (!this.materializing || binding === undefined)
            throw new Error("Unexpected MCP runtime prompt");
        const canonical = callback;
        binding.callback = async (args, ctx) => {
            ctx.mcpReq.signal.throwIfAborted();
            await this.ensureRuntime();
            ctx.mcpReq.signal.throwIfAborted();
            return canonical(args, ctx);
        };
        binding.registered.update({
            ...config,
            callback: binding.callback,
        });
        this.prompts.delete(name);
        return binding.registered;
    }
    bindPromptCompletion(completion) {
        return super.bindPromptCompletion({
            complete: async (...args) => {
                await this.ensureRuntime();
                currentMcpRequestSignal()?.throwIfAborted();
                return completion.complete(...args);
            },
        });
    }
    sendToolListChanged() {
        if (!this.materializing)
            super.sendToolListChanged();
    }
    sendPromptListChanged() {
        if (!this.materializing)
            super.sendPromptListChanged();
    }
    close() {
        this.closing = true;
        if (!this.startup.signal.aborted)
            this.startup.abort(OwnerCancellation.ownerClosed);
        this.closeAttempt ??= Promise.resolve()
            .then(() => this.finishClose())
            .catch((cause) => {
            this.closeAttempt = undefined;
            throw cause;
        });
        return this.closeAttempt;
    }
    async finishClose() {
        const errors = [];
        if (!this.protocolClosed) {
            try {
                await this.closeProtocol();
                this.protocolClosed = true;
            }
            catch (cause) {
                errors.push(cause);
            }
        }
        await this.loading?.catch(() => undefined);
        if (!this.runtimeClosed && this.runtimeCleanup !== undefined) {
            try {
                await this.runtimeCleanup();
                this.runtimeClosed = true;
            }
            catch (cause) {
                errors.push(cause);
            }
        }
        if (errors.length > 0)
            throw new AggregateError(errors, "MCP runtime cleanup failed");
    }
}
