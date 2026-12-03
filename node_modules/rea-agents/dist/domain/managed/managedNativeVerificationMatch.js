import { managedModuleRow } from "./managedModuleIdentity.js";
import { digestCanonicalValue } from "../canonicalDigest.js";
import { CoverageAccumulator } from "../coverageAccumulator.js";
import { machoRuntimeSymbolName } from "../native/machoSymbolName.js";
import { managedInspectionCoverage, } from "./managedArtifact.js";
export const collectNativeSymbols = (observations) => {
    const symbols = [];
    const modulePlatformsByEvidenceId = new Map();
    let accepted = 0;
    let unsupported = 0;
    let partialExports = false;
    const exportLimitations = [];
    for (const observation of observations) {
        modulePlatformsByEvidenceId.set(observation.evidence.evidence_id, observation.platform);
        if (!observation.supported) {
            unsupported += 1;
        }
        else {
            accepted += 1;
            for (const symbol of observation.symbols)
                symbols.push(symbol);
            if (observation.exportCoverage !== undefined) {
                if (!observation.exportCoverage.exhaustive)
                    partialExports = true;
                for (const limitation of observation.exportCoverage.limitations)
                    exportLimitations.push(`Native export Evidence ${observation.evidence.evidence_id}: ${limitation}`);
            }
        }
    }
    return {
        symbols,
        accepted,
        unsupported,
        partialExports,
        exportLimitations,
        modulePlatformsByEvidenceId,
    };
};
/** P/Invoke resolves a Mach-O export through dlsym, which names it without the symbol-table prefix. */
const lookupSymbolName = (native) => native.source === "macho-export"
    ? machoRuntimeSymbolName(native.name)
    : native.name;
const sameSymbolName = (expected, native) => expected === lookupSymbolName(native);
const moduleFilename = (value, caseSensitive, platform) => {
    const separators = platform === "elf" || platform === "mach-o" ? /\//u : /[\\/]/u;
    const filename = value.split(separators).at(-1) ?? value;
    return caseSensitive ? filename : filename.toLowerCase();
};
const isAbsoluteModulePath = (value, platform) => value.startsWith("/") ||
    (platform === "pe" &&
        (/^[a-z]:[\\/]/iu.test(value) || value.startsWith("\\\\")));
const hasModulePathSeparator = (value, platform) => (platform === "pe" ? /[\\/]/u.test(value) : value.includes("/"));
const unixModuleCandidates = (value, suffix) => {
    const suffixIndex = value.indexOf(suffix);
    const containsSuffix = suffixIndex >= 0 &&
        (suffixIndex + suffix.length === value.length ||
            value[suffixIndex + suffix.length] === ".");
    const hasPath = value.includes("/");
    const libPrefix = (name) => hasPath ? null : `lib${name}`;
    const suffixedName = `${value}${suffix}`;
    const libSuffixedName = libPrefix(suffixedName);
    const libName = libPrefix(value);
    if (containsSuffix)
        return [
            value,
            ...(libName === null ? [] : [libName]),
            suffixedName,
            ...(libSuffixedName === null ? [] : [libSuffixedName]),
        ];
    return [
        suffixedName,
        ...(libSuffixedName === null ? [] : [libSuffixedName]),
        value,
        ...(libName === null ? [] : [libName]),
    ];
};
/** Candidate module names documented for each native loader platform. */
const moduleCandidates = (value, platform) => {
    if (isAbsoluteModulePath(value, platform))
        return [value];
    if (platform === "pe")
        return /\.(dll|exe)$/iu.test(value) || value.endsWith(".")
            ? [value]
            : [value, `${value}.dll`];
    if (platform === "elf")
        return unixModuleCandidates(value, ".so");
    if (platform === "mach-o")
        return unixModuleCandidates(value, ".dylib");
    return [value];
};
const plausiblePlatformCandidates = (value) => {
    return [
        ...new Set([
            ...moduleCandidates(value, "pe"),
            ...moduleCandidates(value, "elf"),
            ...moduleCandidates(value, "mach-o"),
        ]),
    ];
};
const moduleValueCompatibility = (expected, observed, platform) => {
    const exactCandidates = moduleCandidates(expected, platform);
    const expectedIsAbsolutePath = isAbsoluteModulePath(expected, platform);
    if (expectedIsAbsolutePath) {
        const observedIsAbsolutePath = isAbsoluteModulePath(observed, platform);
        if (!observedIsAbsolutePath) {
            const hasMatchingFilename = exactCandidates.some((candidate) => moduleFilename(candidate, platform !== "pe", platform) ===
                moduleFilename(observed, platform !== "pe", platform));
            return hasMatchingFilename ? "unknown" : "mismatch";
        }
        const fold = platform === "pe";
        const normalize = (path) => fold ? path.replaceAll("\\", "/").toLowerCase() : path;
        return exactCandidates.some((candidate) => normalize(candidate) === normalize(observed))
            ? "match"
            : platform !== "pe" &&
                platform !== "elf" &&
                exactCandidates.some((candidate) => normalize(candidate).toLowerCase() ===
                    normalize(observed).toLowerCase())
                ? "unknown"
                : "mismatch";
    }
    if (hasModulePathSeparator(expected, platform)) {
        const isObservedAbsolute = isAbsoluteModulePath(observed, platform);
        if (!isObservedAbsolute && exactCandidates.includes(observed))
            return "match";
        const normalizePath = (path) => platform === "pe" ? path.replaceAll("\\", "/").toLowerCase() : path;
        if (!isObservedAbsolute &&
            platform === "pe" &&
            exactCandidates.some((candidate) => normalizePath(candidate) === normalizePath(observed)))
            return "match";
        if (isObservedAbsolute) {
            if (exactCandidates.some((candidate) => normalizePath(observed).endsWith(`/${normalizePath(candidate)}`)))
                return "match";
        }
        const sameFilename = exactCandidates.some((candidate) => moduleFilename(candidate, false, platform) ===
            moduleFilename(observed, false, platform));
        return sameFilename ? "unknown" : "mismatch";
    }
    const observedFilename = moduleFilename(observed, true, platform);
    if (exactCandidates.includes(observedFilename))
        return "match";
    const caseFoldedCandidates = exactCandidates.map((candidate) => moduleFilename(candidate, false, platform));
    const observedFolded = moduleFilename(observed, false, platform);
    if (!caseFoldedCandidates.includes(observedFolded)) {
        if (platform === null &&
            plausiblePlatformCandidates(expected)
                .map((candidate) => moduleFilename(candidate, false, platform))
                .includes(observedFolded))
            return "unknown";
        return "mismatch";
    }
    if (platform === "elf")
        return "mismatch";
    if (platform === "pe")
        return "match";
    return "unknown";
};
const moduleCompatibility = (scope, symbol, platform) => {
    if (scope === null ||
        scope.trim().length === 0 ||
        moduleFilename(scope, false, platform).length === 0)
        return "unknown";
    const observedValues = isAbsoluteModulePath(scope, platform)
        ? [symbol.module_path]
        : [symbol.module_name, symbol.module_path];
    const values = observedValues.filter((value) => value !== null && moduleFilename(value, false, platform).length > 0);
    if (values.length === 0)
        return "unknown";
    const results = values.map((value) => moduleValueCompatibility(scope, value, platform));
    if (results.includes("match"))
        return "match";
    if (results.includes("unknown"))
        return "unknown";
    return "mismatch";
};
const candidateNames = (managed, platform) => {
    if (managed.import_name.length === 0)
        return [];
    const names = new Set([managed.import_name]);
    // Unix P/Invoke lookup uses the declared entry point directly, regardless of
    // marshalling charset or calling convention. Keep Windows decorations local
    // to PE or an unresolved native platform; metadata flags remain unchanged.
    if (!managed.no_mangle && (platform === "pe" || platform === null)) {
        if (managed.char_set === "unicode" ||
            (platform === "pe" && managed.char_set === "auto"))
            names.add(`${managed.import_name}W`);
        if (managed.char_set === "ansi" ||
            (platform === "pe" && managed.char_set === "not-specified"))
            names.add(`${managed.import_name}A`);
        if (managed.call_convention === "stdcall") {
            names.add(`_${managed.import_name}`);
            names.add(`_${managed.import_name}@0`);
        }
    }
    return [...names];
};
const pinvokeCandidates = (managed, symbols, modulePlatformsByEvidenceId) => {
    const namesByPlatform = new Map();
    return symbols.filter((symbol) => {
        const platform = modulePlatformsByEvidenceId.get(symbol.evidence_id) ?? null;
        let names = namesByPlatform.get(platform);
        if (names === undefined) {
            names = candidateNames(managed, platform);
            namesByPlatform.set(platform, names);
        }
        return names.some((name) => sameSymbolName(name, symbol));
    });
};
const matchPinvoke = (managed, symbols, supportedNativeEvidence, modulePlatformsByEvidenceId) => {
    const allCandidates = pinvokeCandidates(managed, symbols, modulePlatformsByEvidenceId);
    const [first, ...remaining] = allCandidates;
    if (first === undefined)
        return {
            match: {
                status: "unresolved",
                basis: supportedNativeEvidence > 0
                    ? "no-native-candidate"
                    : "unsupported-native-evidence",
                confidence: "unknown",
                matched_native: null,
                candidates: [],
            },
        };
    const candidates = [first, ...remaining];
    let exact;
    let exactUnknownModule;
    let firstUnknownModule;
    let decorated;
    for (const symbol of candidates) {
        const relation = moduleCompatibility(managed.import_scope_name, symbol, modulePlatformsByEvidenceId.get(symbol.evidence_id) ?? null);
        const isExactName = managed.import_name === lookupSymbolName(symbol);
        if (relation === "match") {
            if (isExactName && exact === undefined)
                exact = symbol;
            if (decorated === undefined)
                decorated = symbol;
        }
        else if (relation === "unknown") {
            if (isExactName && exactUnknownModule === undefined)
                exactUnknownModule = symbol;
            if (firstUnknownModule === undefined)
                firstUnknownModule = symbol;
        }
    }
    const unknownModule = exactUnknownModule ?? firstUnknownModule;
    const selected = exact ?? decorated ?? first;
    if (exact !== undefined)
        return {
            match: {
                status: "verified",
                basis: selected.source === "macho-export"
                    ? "exact-export-name"
                    : "exact-function-name",
                confidence: "observed",
                matched_native: selected,
                candidates,
            },
        };
    // Preserve an exact-name candidate's uncertainty, but an unrelated unknown
    // module must not displace an observed module match for a decorated name.
    if (unknownModule !== undefined &&
        (exactUnknownModule !== undefined || decorated === undefined))
        return {
            match: {
                status: "unresolved",
                basis: "module-identity-unknown",
                confidence: "unknown",
                matched_native: unknownModule,
                candidates,
            },
        };
    if (decorated !== undefined)
        return {
            match: {
                basis: "decorated-name-candidate",
                status: "inferred",
                confidence: "inferred",
                matched_native: selected,
                candidates,
            },
        };
    return {
        match: {
            status: "contradicted",
            basis: "module-mismatch",
            confidence: "unknown",
            matched_native: selected,
            candidates,
        },
    };
};
const pinvokeLimitations = (match, managed) => [
    ...(managed.import_scope_name === null ||
        managed.import_scope_name.trim().length === 0
        ? ["Managed declaration does not name an import scope/module."]
        : []),
    ...(match.status === "inferred"
        ? [
            "Native symbol matched a decorated candidate rather than the exact declared import name.",
        ]
        : []),
    ...(match.status === "contradicted"
        ? [
            "A symbol name candidate exists, but the supplied native Evidence module identity does not match the managed import scope.",
        ]
        : []),
    ...(match.status === "unresolved"
        ? match.basis === "module-identity-unknown"
            ? [
                "A native name candidate exists, but a required module identity is unavailable; module correspondence is unknown.",
            ]
            : [
                "No supplied native export/function Evidence matched this declared import.",
            ]
        : []),
];
export const verifyPinvoke = ({ item, managedEvidenceId, native, }) => {
    const managed = {
        token: item.token,
        member_token: item.member_token,
        member_name: item.member_name,
        import_name: item.import_name,
        import_scope_name: item.import_scope_name,
        no_mangle: item.no_mangle,
        char_set: item.char_set,
        call_convention: item.call_convention,
        declaration_verification: item.verification,
    };
    const selection = matchPinvoke(item, native.symbols, native.accepted, native.modulePlatformsByEvidenceId);
    const limitations = pinvokeLimitations(selection.match, item);
    const context = {
        item_id: `mnv_pinvoke_${digestCanonicalValue({
            managedEvidenceId,
            token: item.token,
            importName: item.import_name,
            importScope: item.import_scope_name,
            candidates: selection.match.candidates,
        }, "Managed/native verification")}`,
        managed,
        evidence_links: [
            managedEvidenceId,
            ...new Set(selection.match.candidates.map(({ evidence_id: id }) => id)),
        ],
        limitations,
    };
    return {
        verification: { ...context, ...selection.match },
    };
};
const countStatuses = (items) => ({
    verified: items.filter(({ status }) => status === "verified").length,
    inferred: items.filter(({ status }) => status === "inferred").length,
    unresolved: items.filter(({ status }) => status === "unresolved").length,
    contradicted: items.filter(({ status }) => status === "contradicted").length,
});
export const buildVerificationResult = ({ managedEvidence, managed, native, pinvokeImports, nativeObservationCount, nativeEvidenceIds, }) => {
    const counts = countStatuses(pinvokeImports);
    const nativeBodyUnresolved = managed.native_implementations.filter(({ boundary_kind: kind }) => kind !== "pinvoke" && kind !== "runtime-provided").length;
    // An unavailable boundary inspection read no P/Invoke declarations, so the
    // verification cannot tell what it would cover: unknown wins beside the
    // known gaps of skipped native Evidence or non-exhaustive exports.
    const coverageAcc = new CoverageAccumulator()
        .merge(managedInspectionCoverage(managed.coverage.state))
        .recordComplete();
    if (native.unsupported !== 0)
        coverageAcc.recordOmission("unsupported native observations were skipped");
    if (native.partialExports)
        coverageAcc.recordOmission("native exports are partial");
    const status = coverageAcc.finalize().status;
    const coverage = {
        status: status === "complete" ? "complete-within-inputs" : status,
    };
    return {
        algorithm: {
            name: "rea-managed-native-verification",
            token_identity: "build-local",
            token_to_address_mapping: "not-inferred",
        },
        managed_boundary: {
            evidence_id: managedEvidence.evidence_id,
            artifact_sha256: managed.artifact.sha256,
            artifact_path: managed.artifact.path,
            mvid: managedModuleRow(managed)?.mvid ?? null,
            metadata_status: managed.metadata.status,
            pinvoke_imports_total: managed.pinvoke_imports.length,
            native_implementations_total: managed.native_implementations.length,
            coverage_state: managed.coverage.state,
        },
        native_observations: {
            total: nativeObservationCount,
            accepted: native.accepted,
            unsupported: native.unsupported,
            symbols: native.symbols.length,
        },
        summary: {
            ...counts,
            native_body_unresolved: nativeBodyUnresolved,
        },
        pinvoke_imports: [...pinvokeImports],
        native_implementations: {
            runtime_provided: managed.native_implementations.filter(({ boundary_kind }) => boundary_kind === "runtime-provided").length,
            unresolved: nativeBodyUnresolved,
            reason: "Managed metadata tokens and RVAs are not translated to native provider addresses by this workflow; C++/CLI, ReadyToRun, and native-body mappings require explicit provider-supported bridge evidence.",
        },
        coverage,
        evidence_links: [managedEvidence.evidence_id, ...nativeEvidenceIds],
        limitations: [
            "P/Invoke verification checks declared import names against supplied native export or function-name Evidence only.",
            "A matching native symbol verifies that a candidate export/function was observed; it does not prove CLR binding, marshaling behavior, call reachability, or runtime loading.",
            "Missing supplied native symbols are reported as unresolved, not proof that a dependency cannot exist.",
            "Managed metadata tokens and method RVAs are not interpreted as native addresses.",
            ...(managed.coverage.state === "complete"
                ? []
                : ["Managed boundary input is partial or unavailable."]),
            ...(native.unsupported === 0
                ? []
                : [
                    "Some native Evidence operations were unsupported by this workflow.",
                ]),
            ...(native.partialExports
                ? ["Some native export inventories are not exhaustive."]
                : []),
            ...native.exportLimitations,
        ],
    };
};
