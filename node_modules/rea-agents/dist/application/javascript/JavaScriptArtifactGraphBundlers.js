import { compositeKey } from "../../domain/unicodeCodePointOrder.js";
import { addAstContainsEdge, artifactLocalIdentity, bundlerLookupKey, javascriptAnalysisCoverage, selfReferenceOmissions, } from "./JavaScriptArtifactGraphContext.js";
import { astObservationEvidence, staticInferenceEvidence, } from "./JavaScriptArtifactGraphEvidence.js";
/** Project Webpack/Rspack AST literals and disclose unrepresentable relationships. */
export const addJavaScriptBundlerNodes = (context) => {
    let selfAsyncChunks = 0;
    for (const analyzed of context.analysis.files) {
        const { file, javascript } = analyzed;
        const asset = context.assetNodes.get(file.path);
        if (javascript === null || asset === undefined)
            continue;
        const coverage = javascriptAnalysisCoverage(javascript);
        const records = [];
        for (const registration of javascript.bundler_registrations) {
            const input = {
                file,
                registration,
                coverage,
                limitations: javascript.limitations,
            };
            const chunk = createBundlerChunkNode(context, input);
            addAstContainsEdge(context, {
                source: asset,
                target: chunk,
                file,
                range: registration.location,
                coverage,
                properties: { bundler: registration.bundler },
            });
            for (const key of registration.chunk_keys)
                context.chunkNodes.set(bundlerLookupKey(file.path, registration.runtime, key), chunk);
            records.push({ file, registration, chunk, coverage });
            addBundlerModuleNodes(context, { ...input, chunk });
        }
        for (const record of records)
            selfAsyncChunks += addBundlerRuntimeEdges(context, record);
    }
    return selfReferenceOmissions(selfAsyncChunks, ["bundler async-chunk reference", "bundler async-chunk references"], "the requesting chunk");
};
const createBundlerChunkNode = (context, input) => {
    const { file, registration, coverage, limitations } = input;
    const chunkKey = `${registration.runtime}:${registration.chunk_keys.join(",")}`;
    return context.accumulator.addNode({
        kind: "javascript-chunk",
        identity: artifactLocalIdentity(file.sha256, "bundler-chunk", compositeKey([registration.runtime, registration.chunk_keys])),
        observations: [
            {
                label: chunkKey,
                properties: {
                    path: file.path,
                    bundler: registration.bundler,
                    runtime: registration.runtime,
                    chunk_keys: registration.chunk_keys,
                    unknown_chunk_keys: registration.unknown_chunk_keys,
                    runtime_require_name: registration.runtime_require_name,
                    runtime_module_cache_status: registration.runtime_module_cache_status,
                    entry_module_keys: registration.entry_module_keys,
                    unknown_entry_module_keys: registration.unknown_entry_module_keys,
                    async_chunk_keys: registration.async_chunk_keys,
                    unknown_async_chunk_keys: registration.unknown_async_chunk_keys,
                    module_count: registration.modules.length,
                },
                evidence: astObservationEvidence({
                    sha256: file.sha256,
                    path: file.path,
                    range: registration.location,
                    operation: "extract-bundler-registration",
                    coverage,
                    limitations,
                }),
            },
        ],
    });
};
const addBundlerModuleNodes = (context, input) => {
    const { file, registration, chunk, coverage, limitations } = input;
    const entryModuleKeys = new Set(registration.entry_module_keys);
    for (const moduleValue of registration.modules) {
        const module = context.accumulator.addNode({
            kind: "javascript-module",
            identity: artifactLocalIdentity(file.sha256, `${registration.runtime}:module`, moduleValue.module_key),
            observations: [
                {
                    label: moduleValue.module_key,
                    properties: {
                        path: file.path,
                        bundler: registration.bundler,
                        runtime: registration.runtime,
                        chunk_keys: registration.chunk_keys,
                        module_key: moduleValue.module_key,
                        factory_require_name: moduleValue.factory_require_name,
                        runtime_entry: entryModuleKeys.has(moduleValue.module_key),
                        source_sha256: moduleValue.source_sha256,
                        structural_fingerprint_sha256: moduleValue.structural_fingerprint_sha256,
                        structural_fingerprint_algorithm: moduleValue.structural_fingerprint_algorithm,
                        exports: moduleValue.exports,
                    },
                    evidence: astObservationEvidence({
                        sha256: file.sha256,
                        path: file.path,
                        range: moduleValue.location,
                        operation: "extract-bundler-module",
                        coverage,
                        limitations,
                    }),
                },
            ],
        });
        context.moduleNodes.set(bundlerLookupKey(file.path, registration.runtime, moduleValue.module_key), module);
        addAstContainsEdge(context, {
            source: chunk,
            target: module,
            file,
            range: moduleValue.location,
            coverage,
            properties: {
                bundler: registration.bundler,
                runtime: registration.runtime,
                chunk_keys: registration.chunk_keys,
                module_key: moduleValue.module_key,
            },
        });
    }
};
const addBundlerRuntimeEdges = (context, record) => {
    let selfAsyncChunks = 0;
    const { file, registration, chunk, coverage } = record;
    for (const moduleKey of registration.entry_module_keys) {
        const resolved = context.moduleNodes.get(bundlerLookupKey(file.path, registration.runtime, moduleKey));
        const target = resolved ?? unresolvedBundlerNode(context, record, "module", moduleKey);
        context.accumulator.addEdge({
            source_node_id: chunk.node_id,
            target_node_id: target.node_id,
            relation: "loads",
            properties: {
                kind: "bundler-entry-module",
                bundler: registration.bundler,
                runtime: registration.runtime,
                module_key: moduleKey,
                resolution_status: resolved === undefined ? "not-found" : "resolved",
            },
            evidence: staticInferenceEvidence({
                sha256: file.sha256,
                path: file.path,
                range: registration.location,
                operation: "resolve-bundler-entry-module",
                coverage,
                confidence: resolved === undefined ? "low" : "high",
            }),
        });
    }
    for (const chunkKey of registration.async_chunk_keys) {
        const lookup = bundlerLookupKey(file.path, registration.runtime, chunkKey);
        const resolved = context.chunkNodes.get(lookup);
        if (resolved?.node_id === chunk.node_id) {
            selfAsyncChunks++;
            continue;
        }
        const target = resolved ?? unresolvedBundlerNode(context, record, "chunk", chunkKey);
        context.accumulator.addEdge({
            source_node_id: chunk.node_id,
            target_node_id: target.node_id,
            relation: "imports",
            properties: {
                kind: "bundler-async-chunk",
                bundler: registration.bundler,
                runtime: registration.runtime,
                chunk_key: chunkKey,
                resolution_status: resolved === undefined ? "not-found" : "resolved",
            },
            evidence: staticInferenceEvidence({
                sha256: file.sha256,
                path: file.path,
                range: registration.location,
                operation: "resolve-bundler-async-chunk",
                coverage,
                confidence: resolved === undefined ? "low" : "high",
            }),
        });
    }
    return selfAsyncChunks;
};
const unresolvedBundlerNode = (context, record, kind, key) => {
    const reference = kind === "module" ? "entry-module" : "async-chunk";
    return context.accumulator.addNode({
        kind: `javascript-${kind}`,
        identity: artifactLocalIdentity(record.file.sha256, `${record.registration.runtime}:unresolved-${reference}`, key),
        observations: [
            {
                label: key,
                properties: {
                    semantic_role: `bundler-${kind}-reference`,
                    bundler: record.registration.bundler,
                    runtime: record.registration.runtime,
                    [`${kind}_key`]: key,
                    resolution_status: "not-found",
                },
                evidence: staticInferenceEvidence({
                    sha256: record.file.sha256,
                    path: record.file.path,
                    range: record.registration.location,
                    operation: `retain-unresolved-bundler-${reference}`,
                    coverage: record.coverage,
                    confidence: "low",
                }),
            },
        ],
    });
};
