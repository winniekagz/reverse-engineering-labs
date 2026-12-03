import { writeWorkerControlFrame } from "../../process/writeWorkerControlFrame.js";
import { javaScriptMemberMutationAllowanceFromField, } from "../../domain/javascript/javascriptSemanticWorkAllowance.js";
import { fitJavaScriptRouteSourceFacts } from "../../domain/javascript/javascriptRouteResultBudget.js";
import { jsonValueByteLength } from "../../domain/jsonValueByteLength.js";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getHeapStatistics } from "node:v8";
import { readBoundedControlLines, } from "../../process/BoundedControlLines.js";
import { AnalysisResourceConstraintError } from "../../domain/analysisErrorCore.js";
import { isHostLimitFailure } from "../../domain/parseFailure.js";
import { javaScriptRuntime } from "../../domain/runtimeVersion.js";
import { javaScriptTransferByteBudget, writeJavaScriptAnalysisTransfer, } from "./JavaScriptAnalysisTransfer.js";
import { javaScriptWorkerStaticAnalysisSchema } from "./JavaScriptAnalysisWorkerSchemas.js";
import { JAVASCRIPT_ANALYSIS_WORKER_DEFAULTS as DEFAULTS, javaScriptCheckpointCeilingRemediation, javaScriptWorkerRequestSchema, javaScriptWorkerAdmissionSchema, javaScriptWorkerMessageSchema, } from "./JavaScriptAnalysisWorkerProtocol.js";
import { errorMessage } from "../../kernel/errorMessage.js";
import { sha256Hex } from "../../kernel/sha256Hex.js";
const retainedStatics = new Map();
let retainedStaticBytes = 0;
export const javaScriptStaticReuseKey = (request) => ({
    source: JSON.stringify([
        request.file.container_sha256,
        request.file.path,
        request.text_sha256,
        request.semantic_precision ?? null,
        request.member_mutation_allowance,
    ]),
    packageType: request.package_type,
});
const staticReuseCapacityBytes = () => javaScriptRuntime(process.versions).id === "node"
    ? Math.floor(getHeapStatistics().heap_size_limit / 8)
    : 0;
const releaseRetainedStatic = (source) => {
    const previous = retainedStatics.get(source);
    if (previous === undefined)
        return undefined;
    retainedStatics.delete(source);
    retainedStaticBytes -= previous.checkpoint.retainedBytes;
    return previous;
};
export const retainJavaScriptStaticCheckpoint = (key, facts) => {
    releaseRetainedStatic(key.source);
    // Skip encoding where reuse is disabled or no capacity remains.
    const capacity = staticReuseCapacityBytes();
    if (retainedStaticBytes >= capacity)
        return;
    let text;
    let retainedBytes;
    try {
        text = encodeJavaScriptStaticCheckpoint(facts);
        // UTF-16 strings and the retained call-path objects, conservatively.
        retainedBytes =
            2 * text.length +
                2 * (JSON.stringify(facts.electron.call_paths) ?? "").length;
    }
    catch {
        // Reuse is only an optimization: the normal pass recomputes and reports
        // the same refusal, so retention never fails preload discovery.
        return;
    }
    if (retainedStaticBytes + retainedBytes > capacity)
        return;
    retainedStatics.set(key.source, {
        packageType: key.packageType,
        checkpoint: {
            text,
            retainedBytes,
            parse_status: facts.parse_status,
            call_paths: facts.electron.call_paths,
        },
    });
    retainedStaticBytes += retainedBytes;
};
export const takeJavaScriptStaticCheckpoint = (key) => {
    const retained = releaseRetainedStatic(key.source);
    return retained?.packageType === key.packageType
        ? retained.checkpoint
        : undefined;
};
/** Validate, fit and bound static facts as the checkpoint the parent reads. */
export const encodeJavaScriptStaticCheckpoint = (facts) => {
    let value = javaScriptWorkerStaticAnalysisSchema.parse(facts);
    if (value.routes !== undefined) {
        const { routes, ...existing } = value;
        // This is schema-checked, producer-owned JSON. Interface optional
        // members can only make the size estimate conservative.
        const available = DEFAULTS.checkpointBytes -
            jsonValueByteLength(existing, DEFAULTS.checkpointBytes) -
            Buffer.byteLength(',"routes":');
        const admitted = fitJavaScriptRouteSourceFacts(routes, available);
        value =
            admitted === undefined ? existing : { ...existing, routes: admitted };
    }
    const text = JSON.stringify(value);
    const bytes = Buffer.byteLength(text);
    if (bytes > DEFAULTS.checkpointBytes)
        throw new AnalysisResourceConstraintError("analyze_javascript_application", "transport", `JavaScript static checkpoint exceeds its ${String(DEFAULTS.checkpointBytes)}-byte complete-fact ceiling. This release has no runtime override.`, {
            checkpoint_bytes: bytes,
            checkpoint_limit_bytes: DEFAULTS.checkpointBytes,
        }, {
            remediationAction: javaScriptCheckpointCeilingRemediation(DEFAULTS.checkpointBytes),
        });
    return text;
};
const send = async (input) => {
    await writeWorkerControlFrame(javaScriptWorkerMessageSchema.parse(input), DEFAULTS.protocolBytes, "JavaScript worker control frame exceeds its byte budget");
};
/** Serve sequential inert-source requests from a parent-owned private runtime root. */
export const serveJavaScriptAnalysisWorker = async (analyze) => {
    const root = process.cwd();
    const requests = readBoundedControlLines(process.stdin.iterator({ destroyOnReturn: false }), DEFAULTS.protocolBytes);
    await send({
        kind: "ready",
        heap_limit_bytes: javaScriptRuntime(process.versions).id === "node"
            ? getHeapStatistics().heap_size_limit
            : null,
    });
    try {
        for (;;) {
            const next = await requests.next();
            if (next.done)
                break;
            if (!next.value.ok) {
                if (next.value.error._tag === "ControlLineMalformedUtf8")
                    throw new TypeError("JavaScript worker request is not valid UTF-8");
                throw new RangeError("JavaScript worker request exceeds its byte budget");
            }
            const raw = JSON.parse(next.value.value);
            const request = javaScriptWorkerRequestSchema.parse(raw);
            // Function scope releases source AST/IR/results before accepting another job.
            await analyzeJob(root, request, analyze, requests);
            if (process.memoryUsage().heapUsed >
                getHeapStatistics().heap_size_limit / 2)
                global.gc?.();
        }
    }
    finally {
        await requests.return(undefined);
    }
};
const analyzeJob = async (root, request, analyze, requests) => {
    try {
        let resultBudgetBytes = 0;
        const source = await readFile(join(root, `${request.id}.source`), "utf8");
        if (sha256Hex(source) !== request.text_sha256)
            throw new TypeError("JavaScript worker source text digest does not match its request");
        const reuseKey = javaScriptStaticReuseKey(request);
        // Write one checkpoint and wait for the parent's semantic admission.
        const writeStaticCheckpoint = async (text) => {
            const bytes = Buffer.byteLength(text);
            await writeFile(join(root, `${request.id}.static.json`), text, {
                flag: "wx",
                mode: 0o600,
            });
            await send({
                kind: "static",
                id: request.id,
                bytes,
                sha256: sha256Hex(text),
            });
            const next = await requests.next();
            if (!next.done &&
                !next.value.ok &&
                next.value.error._tag === "ControlLineMalformedUtf8")
                throw new TypeError("JavaScript worker admission frame is not valid UTF-8");
            if (next.done || !next.value.ok)
                throw new TypeError("JavaScript worker admission frame is missing or oversized");
            const raw = JSON.parse(next.value.value);
            const admission = javaScriptWorkerAdmissionSchema.parse(raw);
            if (admission.id !== request.id)
                throw new TypeError("JavaScript worker admission names a different source job");
            return admission.semantic_result_budget_bytes;
        };
        const result = await analyze({
            ...request.file,
            text: { included: true, value: source },
        }, { nodes: request.node_budget, unknowns: request.unknown_budget }, {
            phase: async (phase) => send({ kind: "phase", id: request.id, phase }),
            checkpoint: async (facts) => (resultBudgetBytes = await writeStaticCheckpoint(encodeJavaScriptStaticCheckpoint(facts))),
            retainStatic: (facts) => {
                retainJavaScriptStaticCheckpoint(reuseKey, facts);
            },
            reusedStatic: () => takeJavaScriptStaticCheckpoint(reuseKey),
            checkpointReused: async (reused) => (resultBudgetBytes = await writeStaticCheckpoint(reused.text)),
        }, request.package_type, request.purpose, request.semantic_precision, javaScriptMemberMutationAllowanceFromField(request.member_mutation_allowance));
        await send({ kind: "phase", id: request.id, phase: "transfer" });
        const descriptor = result === null
            ? null
            : await writeJavaScriptAnalysisTransfer(join(root, `${request.id}.records`), result.module, result.projection, javaScriptTransferByteBudget(resultBudgetBytes));
        await send({ kind: "complete", id: request.id, descriptor });
    }
    catch (cause) {
        const hostLimit = isHostLimitFailure(cause);
        await send({
            kind: "failure",
            id: request.id,
            reason: cause instanceof AnalysisResourceConstraintError || hostLimit
                ? "resource"
                : cause instanceof TypeError
                    ? "output"
                    : "io",
            resource: cause instanceof AnalysisResourceConstraintError
                ? cause.resource
                : hostLimit
                    ? "memory"
                    : null,
            limits: cause instanceof AnalysisResourceConstraintError
                ? cause.reportedLimits
                : null,
            // The parent owns resource-error formatting; send its canonical reason.
            message: cause instanceof AnalysisResourceConstraintError
                ? cause.reason
                : errorMessage(cause),
        });
    }
};
