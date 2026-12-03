import { Client, SdkError, SdkErrorCode } from "@modelcontextprotocol/client";
import { OwnedMcpClient } from "./process/OwnedMcpClient.js";
import { formatCommandHelp } from "./cli/help.js";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { jsonLinesErrorRecord } from "./cli/jsonLines.js";
import { CLI_DOCUMENT_OUTPUT_FORMATS, missingCliOutputValueMessage, renderCliDocument, } from "./cli/cliOutput.js";
import { parseMcpOutputSchemaProfile } from "./config/mcpOutputSchemaProfile.js";
import { parseMcpToolFamilies } from "./config/mcpToolFamilies.js";
import { parseMcpToolCatalogProfile } from "./config/mcpToolCatalogProfile.js";
import { DISCOVER_TOOLS, HOT_TOOL_NAMES, progressiveCatalogIdentity, } from "./contracts/catalog/catalogDiscovery.js";
import { RECORDED_CATALOG_DIGEST_PROFILES, } from "./contracts/catalog/recordedCatalogDigests.js";
import { RECORDED_MCP_CATALOG_SHA256, } from "./recordedMcpCatalog.js";
import { err, ok } from "./domain/result.js";
import { AnalysisError } from "./domain/analysisErrorBase.js";
import { PRODUCT_IDENTITY } from "./identity.js";
import { parseMcpStartupBudgets, } from "./config/mcpStartupBudgets.js";
import { MCP_STARTUP_POLICY, mcpDoctorDeadlineRecovery, } from "./config/mcpStartupPolicy.js";
import { MCP_DOCTOR_ALIAS, MCP_DOCTOR_OPTIONS, } from "./cli/mcpDoctorOptions.js";
import { MCP_TARGET_FREE_ENVIRONMENT_OVERRIDES } from "./config/mcpTargetEnvironment.js";
import { OwnedMcpStdioTransport } from "./process/OwnedMcpStdioTransport.js";
import { isRecord } from "./kernel/isRecord.js";
import { sha256Hex } from "./kernel/sha256Hex.js";
import { resolveMcpOutputSchemaProfile } from "./contracts/mcpSchemaPresentation.js";
import { errorMessage } from "./kernel/errorMessage.js";
const OUTPUT_FORMATS = CLI_DOCUMENT_OUTPUT_FORMATS;
const MCP_DOCTOR_COMMAND = "rea mcp doctor";
const MCP_DOCTOR_DESCRIPTION = "Validate MCP adapter startup and tool listing";
const MCP_DOCTOR_SCOPE = "Checks this REA adapter using the current runtime; does not verify a client's registered command or launch environment.";
/** Help flags derived from `MCP_DOCTOR_OPTIONS` plus its alias. */
const HELP_FLAGS = new Set(["--help", "-h"]);
/**
 * Answer an advertised help request without starting a diagnostic session.
 * Global options are omitted because this dispatcher entry accepts only the
 * options above; the hint says so explicitly.
 */
const renderMcpDoctorHelp = () => formatCommandHelp(MCP_DOCTOR_COMMAND, {
    description: MCP_DOCTOR_DESCRIPTION,
    options: MCP_DOCTOR_OPTIONS,
    alias: MCP_DOCTOR_ALIAS,
    hint: `${MCP_DOCTOR_SCOPE} This entry accepts only the options above.`,
});
const observedMcpServer = (client) => {
    const identity = client.getServerVersion();
    return {
        name: identity?.name ?? null,
        version: identity?.version ?? null,
        protocol_version: client.getNegotiatedProtocolVersion() ?? null,
    };
};
const failedMcpDoctorReport = (checks, server = null) => ({
    healthy: false,
    adapter: "production-stdio",
    server,
    inventory: null,
    identity: null,
    request_flow: { tool: "binary_session", ok: false },
    checks,
});
/** Diagnose the actual production stdio adapter with one startup-bounded SDK session. */
export const runProductionMcpDoctor = async (options) => {
    const parsedBudgets = parseMcpStartupBudgets(options.environment);
    if (!parsedBudgets.ok)
        return {
            ...failedMcpDoctorReport(parsedBudgets.error.settings.map((issue) => ({
                name: issue.setting,
                ok: false,
                detail: issue.constraint,
            }))),
            diagnostics: {
                stderr: "",
                stderr_bytes: 0,
                stderr_truncated: false,
            },
        };
    const expectation = await doctorExpectationForEnvironment(options.environment);
    const budget = parsedBudgets.value.doctor;
    const budgetMs = budget.milliseconds;
    const deadline = performance.now() + budgetMs;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("Production MCP doctor deadline expired")), Math.max(1, Math.ceil(deadline - performance.now())));
    const stderr = captureStderr();
    const transport = new DoctorStdioTransport({
        command: options.command,
        arguments: [...options.args],
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        // The caller supplies the complete base. Use the process owner's
        // platform-aware overlay to remove target selection before launching.
        hostEnvironment: options.environment,
        env: MCP_TARGET_FREE_ENVIRONMENT_OVERRIDES,
        // A server can start its own providers in separate process groups.
        sweepTokenOwnedProcesses: true,
    }, stderr.append);
    const client = new OwnedMcpClient({ name: "rea-mcp-doctor", version: "1" });
    let result;
    let cleanupFailure;
    try {
        await client.connect(transport, requestOptions(deadline, controller.signal));
        result = await inspectProductionMcpSession(client, deadline, controller.signal, expectation, budget);
    }
    catch (cause) {
        result = failedMcpDoctorReport([
            doctorTransportCheck(cause, budget, controller.signal),
        ]);
    }
    finally {
        clearTimeout(timer);
        // The owned transport is the only cleanup owner; Client.close would only
        // delegate to it. An interrupted connect can also clear the client's
        // transport reference before its startup child is closed.
        try {
            await transport.close();
        }
        catch (cause) {
            cleanupFailure = { cause };
        }
    }
    if (cleanupFailure !== undefined)
        result = {
            ...result,
            healthy: false,
            checks: [
                ...result.checks,
                {
                    name: "cleanup",
                    ok: false,
                    detail: cleanupFailureDetail(cleanupFailure.cause),
                },
            ],
        };
    // This reporter keeps the documented stderr prefix, including a withheld
    // partial character; the transport's own retention serves cleanup errors.
    return { ...result, diagnostics: stderr.value() };
};
/** The doctor's bounded stdio session, owning the process family it starts. */
class DoctorStdioTransport extends OwnedMcpStdioTransport {
    constructor(options, onStderr) {
        super(options, {
            provider: "mcp-doctor",
            operation: "mcp_doctor",
            label: "MCP doctor",
            maxFrameBytes: 8 * 1024 * 1024,
            maxOperationBytes: 32 * 1024 * 1024,
            // Retain only stderr, with the byte budget the report promises.
            maxDiagnosticBytes: {
                stdout: 0,
                stderr: MCP_STARTUP_POLICY.doctorStderrBytes,
            },
            onStderr,
        });
    }
}
/** A valid scope can intentionally omit the target-free session request. */
const MCP_DOCTOR_SESSION_SCOPE_DETAIL = "binary_session is outside the selected tool families; include the session family for request-flow and identity checks";
const listPromptsWhenAdvertised = (client, request) => client.getServerCapabilities()?.prompts
    ? client.listPrompts(undefined, request)
    : Promise.resolve({ prompts: [] });
const inspectProductionMcpSession = async (client, deadline, signal, expectation, budget) => {
    const server = observedMcpServer(client);
    const initialization = {
        name: "initialize",
        ok: server.name === PRODUCT_IDENTITY.mcpServerKey &&
            server.version === PRODUCT_IDENTITY.packageVersion &&
            server.protocol_version !== null,
        detail: `${server.name ?? "unknown"}@${server.version ?? "unknown"}; protocol=${server.protocol_version ?? "unknown"}`,
    };
    const request = requestOptions(deadline, signal);
    // The SDK logs to stdout when listPrompts is called without the advertised
    // capability, which corrupts the doctor's structured output. An absent
    // capability is an empty prompt inventory for this diagnostic.
    const catalogs = await Promise.all([
        client.listTools(undefined, request),
        listPromptsWhenAdvertised(client, request),
    ]).then(ok, (cause) => err(cause));
    if (!catalogs.ok)
        return failedMcpDoctorReport([initialization, doctorTransportCheck(catalogs.error, budget, signal)], server);
    const [tools, prompts] = catalogs.value;
    const sessionTool = tools.tools.find(({ name }) => name === "binary_session");
    // The reply is checked against the canonical output contract, not the
    // listing: the default output profile omits output schemas and `compact`
    // widens them, so the listed schema cannot establish a valid reply.
    const toolDefinition = {
        ...(sessionTool ?? {
            name: "binary_session",
            inputSchema: { type: "object" },
        }),
        outputSchema: expectation.binarySessionOutputSchema,
    };
    // A scope without the session family cannot serve request flow at all;
    // every other case still probes the call so the report names the real cause.
    const requestFlow = expectation.expectedToolNames.includes("binary_session")
        ? await client
            .callTool({ name: "binary_session", arguments: {} }, { ...requestOptions(deadline, signal), toolDefinition })
            .then(ok, (cause) => err({
            kind: "request-flow",
            detail: doctorTransportDetail(cause, budget, signal),
        }))
        : err({
            kind: "request-flow",
            detail: MCP_DOCTOR_SESSION_SCOPE_DETAIL,
        });
    const inventory = {
        tools: compareInventory(expectation.expectedToolNames, tools.tools.map(({ name }) => name)),
        prompts: compareInventory(expectation.expectedPromptNames, prompts.prompts.map(({ name }) => name)),
    };
    const observedIdentity = parseIdentityToolResult(requestFlow.ok ? requestFlow.value.structuredContent : undefined);
    const { catalog } = expectation;
    const checks = [
        initialization,
        ...Object.entries(inventory).map(([name, comparison]) => inventoryCheck(name, comparison)),
        {
            name: "server-identity",
            ok: observedIdentity.packageVersion === PRODUCT_IDENTITY.packageVersion &&
                observedIdentity.catalogDigest === catalog.digests.combined_sha256,
            // Identity is carried by the request-flow reply; without one it is unobserved, not missing.
            detail: requestFlow.ok
                ? `package=${observedIdentity.packageVersion ?? "missing"}; catalog=${observedIdentity.catalogDigest ?? "missing"}`
                : `identity not observed: ${requestFlow.error.detail}`,
        },
        {
            name: "request-flow",
            ok: requestFlow.ok && requestFlow.value.isError !== true,
            detail: requestFlow.ok
                ? "binary_session target-free request"
                : requestFlow.error.detail,
        },
    ];
    return {
        healthy: checks.every(({ ok }) => ok),
        adapter: "production-stdio",
        server,
        inventory,
        identity: {
            expected_package_version: PRODUCT_IDENTITY.packageVersion,
            observed_package_version: observedIdentity.packageVersion,
            expected_catalog_digest: catalog.digests.combined_sha256,
            observed_catalog_digest: observedIdentity.catalogDigest,
        },
        request_flow: {
            tool: "binary_session",
            ok: requestFlow.ok && requestFlow.value.isError !== true,
        },
        checks,
    };
};
/**
 * Dispatcher entry for `rea mcp doctor`, kept separate from Incur MCP setup.
 * @public
 */
export const runProductionMcpDoctorCli = async (arguments_, input) => {
    const started = performance.now();
    const parsed = parseOutputArguments(arguments_);
    if (!parsed.ok) {
        if (parsed.help)
            return { output: `${renderMcpDoctorHelp()}\n`, exitCode: 0 };
        const failure = parsed.fullOutput
            ? { ok: false, error: parsed.error }
            : parsed.error;
        return {
            output: renderCliDocument(parsed.format === "jsonl" ? jsonLinesErrorRecord(failure) : failure, parsed.format, input.stdoutIsTerminal),
            exitCode: 1,
        };
    }
    const report = await runProductionMcpDoctor({
        command: process.execPath,
        args: [resolve(input.dispatcherPath), "mcp"],
        cwd: input.packageRoot,
        environment: process.env,
    });
    const result = { ...report, scope: MCP_DOCTOR_SCOPE };
    const outputValue = parsed.fullOutput
        ? {
            ok: result.healthy,
            ...(result.healthy ? { data: result } : { error: result }),
            meta: {
                command: MCP_DOCTOR_COMMAND,
                duration: `${Math.round(performance.now() - started)}ms`,
            },
        }
        : result;
    return {
        output: renderCliDocument(parsed.format === "jsonl" && !result.healthy
            ? jsonLinesErrorRecord(outputValue)
            : outputValue, parsed.format, input.stdoutIsTerminal),
        exitCode: result.healthy ? 0 : 1,
    };
};
/** Compare exact names while retaining actionable mismatch locations. */
const compareInventory = (expectedNames, observedNames) => {
    const expected = new Set(expectedNames);
    const observed = new Set(observedNames);
    return {
        expected: expectedNames.length,
        observed: observedNames.length,
        missing: [...expected].filter((name) => !observed.has(name)).sort(),
        unexpected: [...observed].filter((name) => !expected.has(name)).sort(),
        duplicates: [...observed]
            .filter((name) => observedNames.filter((candidate) => candidate === name).length > 1)
            .sort(),
    };
};
const inventoryCheck = (name, comparison) => ({
    name: `inventory:${name}`,
    ok: comparison.expected === comparison.observed &&
        comparison.missing.length === 0 &&
        comparison.unexpected.length === 0 &&
        comparison.duplicates.length === 0,
    detail: `expected=${String(comparison.expected)} observed=${String(comparison.observed)} missing=${comparison.missing.join(",") || "none"} unexpected=${comparison.unexpected.join(",") || "none"} duplicates=${comparison.duplicates.join(",") || "none"}`,
});
const parseIdentityToolResult = (input) => {
    if (!isRecord(input) || !isRecord(input.result))
        return { packageVersion: null, catalogDigest: null };
    const identity = input.result.server_identity;
    if (!isRecord(identity))
        return { packageVersion: null, catalogDigest: null };
    const packageIdentity = identity.package;
    const catalog = identity.catalog;
    const digests = isRecord(catalog) ? catalog.digests : undefined;
    return {
        packageVersion: isRecord(packageIdentity) && typeof packageIdentity.version === "string"
            ? packageIdentity.version
            : null,
        catalogDigest: isRecord(digests) && typeof digests.combined_sha256 === "string"
            ? digests.combined_sha256
            : null,
    };
};
const parseOutputArguments = (arguments_) => {
    // Keep the first error while collecting output choices. Help wins when
    // encountered in option position, outside a consumed format value.
    let format = "toon";
    let fullOutput = false;
    let error;
    for (let index = 0; index < arguments_.length; index += 1) {
        const argument = arguments_[index];
        if (argument === "--json") {
            format = "json";
            continue;
        }
        const inline = argument.startsWith("--format=")
            ? argument.slice("--format=".length)
            : undefined;
        if (argument === "--format" || inline !== undefined) {
            const candidate = inline ?? arguments_[index + 1];
            if (inline === undefined)
                index += 1;
            if (candidate === undefined || candidate === "")
                error ??= {
                    code: "MISSING_OUTPUT_VALUE",
                    message: missingCliOutputValueMessage("--format"),
                };
            else if (isOutputFormat(candidate))
                format = candidate;
            else
                error ??= {
                    code: "VALIDATION_ERROR",
                    message: `Invalid output format: ${candidate}`,
                };
            continue;
        }
        if (argument === "--full-output") {
            fullOutput = true;
            continue;
        }
        if (HELP_FLAGS.has(argument))
            return { ok: false, help: true };
        error ??= {
            code: "VALIDATION_ERROR",
            message: `Unknown mcp doctor option: ${argument}`,
        };
    }
    if (error !== undefined)
        return { ok: false, help: false, format, fullOutput, error };
    return { ok: true, format, fullOutput };
};
const isOutputFormat = (value) => OUTPUT_FORMATS.some((candidate) => candidate === value);
const requestOptions = (deadline, signal) => ({
    signal,
    timeout: Math.max(1, Math.ceil(deadline - performance.now())),
});
let cachedVerifiedCatalog;
const readVerifiedRecordedMcpCatalog = () => {
    if (cachedVerifiedCatalog !== undefined)
        return cachedVerifiedCatalog ?? undefined;
    if (RECORDED_MCP_CATALOG_SHA256 === undefined) {
        cachedVerifiedCatalog = null;
        return undefined;
    }
    try {
        const bytes = readFileSync(new URL("./mcp-catalog.json", import.meta.url));
        if (sha256Hex(bytes) !== RECORDED_MCP_CATALOG_SHA256) {
            cachedVerifiedCatalog = null;
            return undefined;
        }
        const parsed = JSON.parse(bytes.toString("utf8"));
        if (!isRecord(parsed) || parsed.version !== 1) {
            cachedVerifiedCatalog = null;
            return undefined;
        }
        cachedVerifiedCatalog = parsed;
        return cachedVerifiedCatalog;
    }
    catch {
        cachedVerifiedCatalog = null;
        return undefined;
    }
};
const doctorExpectationForEnvironment = async (environment) => {
    const outputProfile = parseMcpOutputSchemaProfile(environment.REA_MCP_OUTPUT_SCHEMA_PROFILE);
    const resolvedOutputProfile = resolveMcpOutputSchemaProfile(outputProfile.ok ? outputProfile.value : undefined);
    // An invalid selection fails child startup, which the transport check
    // reports with the server's diagnostics; expect the complete catalog so a
    // failed start is never mistaken for a scope mismatch.
    const families = parseMcpToolFamilies(environment.REA_MCP_TOOL_FAMILIES);
    const selection = families.ok && families.value !== undefined
        ? new Set(families.value)
        : undefined;
    const catalogProfile = parseMcpToolCatalogProfile(environment.REA_MCP_TOOL_CATALOG_PROFILE);
    const progressive = catalogProfile.ok && catalogProfile.value === "hot-cold";
    if (selection === undefined &&
        RECORDED_CATALOG_DIGEST_PROFILES !== undefined) {
        const recorded = readVerifiedRecordedMcpCatalog();
        const sessionTool = recorded?.tools.find(({ name }) => name === "binary_session");
        if (recorded !== undefined &&
            sessionTool !== undefined &&
            isRecord(sessionTool.outputSchema)) {
            const baseCatalog = {
                counts: recorded.identity.counts,
                digests: RECORDED_CATALOG_DIGEST_PROFILES[resolvedOutputProfile],
            };
            const toolNames = recorded.tools.map(({ name }) => name);
            return {
                catalog: progressive
                    ? progressiveCatalogIdentity(baseCatalog)
                    : baseCatalog,
                expectedToolNames: progressive
                    ? [
                        ...toolNames.filter((name) => HOT_TOOL_NAMES.has(name)),
                        DISCOVER_TOOLS.name,
                    ]
                    : toolNames,
                expectedPromptNames: recorded.prompts.map(({ name }) => name),
                binarySessionOutputSchema: sessionTool.outputSchema,
            };
        }
    }
    const { buildLiveMcpDoctorExpectation } = await import("./contracts/catalog/mcpDoctorCatalog.js");
    return buildLiveMcpDoctorExpectation(selection, resolvedOutputProfile, progressive);
};
const captureStderr = () => {
    const retained = Buffer.allocUnsafe(MCP_STARTUP_POLICY.doctorStderrBytes);
    let retainedBytes = 0;
    let bytes = 0;
    let truncated = false;
    return {
        append(chunk) {
            const buffer = Buffer.isBuffer(chunk)
                ? chunk
                : Buffer.from(String(chunk), "utf8");
            bytes += buffer.byteLength;
            const remaining = retained.byteLength - retainedBytes;
            const copied = Math.min(remaining, buffer.byteLength);
            if (copied > 0) {
                buffer.copy(retained, retainedBytes, 0, copied);
                retainedBytes += copied;
            }
            if (copied < buffer.byteLength)
                truncated = true;
        },
        value: () => ({
            stderr: truncated
                ? new StringDecoder("utf8").write(retained.subarray(0, retainedBytes))
                : retained.toString("utf8", 0, retainedBytes),
            stderr_bytes: bytes,
            stderr_truncated: truncated,
        }),
    };
};
/** Report the transport's typed cleanup reason and the resources it retains. */
const cleanupFailureDetail = (cause) => {
    const detail = `MCP stdio cleanup failed: ${errorMessage(cause)}`;
    if (!(cause instanceof AnalysisError) || !cause.cleanupIncomplete)
        return detail;
    const reason = cause.diagnostics?.reason;
    return [
        typeof reason === "string" ? `${detail} (${reason})` : detail,
        ...(cause.cleanupResources.length === 0
            ? []
            : [`retained resources: ${cause.cleanupResources.join(", ")}`]),
    ].join("; ");
};
/**
 * Name the applied doctor deadline when an owned abort or SDK request timeout
 * fires. Remote failure text is not a deadline. Codex's 30 second startup
 * figure stays client guidance and is not this deadline.
 */
const doctorTransportDetail = (cause, budget, signal) => {
    const message = errorMessage(cause);
    const timedOut = (signal.aborted && cause === signal.reason) ||
        (cause instanceof SdkError && cause.code === SdkErrorCode.RequestTimeout);
    return timedOut ? `${message} ${mcpDoctorDeadlineRecovery(budget)}` : message;
};
const doctorTransportCheck = (cause, budget, signal) => ({
    name: "transport",
    ok: false,
    detail: doctorTransportDetail(cause, budget, signal),
});
