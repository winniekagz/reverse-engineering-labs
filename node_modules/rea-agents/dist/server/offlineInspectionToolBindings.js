import { retainAnalysisResultSources } from "../application/investigation/recordEvidenceSources.js";
import { compareWasmInterfaces } from "../application/wasm/WasmInterfaceComparisonService.js";
import { ok } from "../domain/result.js";
/**
 * MCP bindings for offline single-artifact inspection services (binary
 * diagnostics, language/runtime packages, archives, and databases).
 */
export const OFFLINE_INSPECTION_TOOL_BINDINGS = {
    byteEntropy: ((service) => ({
        inspect_byte_entropy: {
            admission: "sdk",
            summary: (input, options) => service.inspect(input, options),
        },
    })),
    peResources: ((service) => ({
        inspect_pe_resources: {
            admission: "application",
            run: (input, options) => service.inspect(input, options),
        },
    })),
    labviewArtifact: ((service) => ({
        inspect_labview_artifact: {
            admission: "application",
            summary: (input, options) => service.inspect(input, options),
        },
    })),
    nativeExports: ((service) => ({
        inspect_native_exports: {
            admission: "application",
            summary: (input, options) => service.inspect(input, options),
        },
    })),
    devicetree: ((service) => ({
        inspect_devicetree: {
            admission: "application",
            summary: (input, options) => service.inspect(input, options),
        },
    })),
    elfNotes: ((service) => ({
        inspect_elf_notes: {
            admission: "sdk",
            run: (input, options) => service.inspect(input, options),
        },
    })),
    elfDebugLink: ((service) => ({
        inspect_elf_debug_link: {
            admission: "application",
            run: (input, options) => service.inspect(input, options),
        },
    })),
    nativeInitializers: ((service) => ({
        inspect_native_initializers: {
            admission: "sdk",
            run: (input, options) => service.inspect(input, options),
        },
    })),
    elfUnwindRanges: ((service) => ({
        inspect_elf_unwind_ranges: {
            admission: "sdk",
            run: (input, options) => service.inspect(input, options),
        },
    })),
    appleIps: ((service) => ({
        inspect_apple_ips: {
            admission: "sdk",
            run: (input, options) => service.inspect(input, options),
        },
    })),
    kernelModule: ((service) => ({
        inspect_kernel_module: {
            admission: "sdk",
            run: (input, options) => service.inspect(input, options),
        },
    })),
    kernelBuildConfig: ((service) => ({
        inspect_kernel_build_config: {
            admission: "sdk",
            run: (input, options) => service.inspect(input, options),
        },
    })),
    peLoadConfig: ((service) => ({
        inspect_pe_load_config: {
            admission: "sdk",
            run: (input, options) => service.inspect(input, options),
        },
    })),
    peUnwindRanges: ((service) => ({
        inspect_pe_unwind_ranges: {
            admission: "sdk",
            run: (input, options) => service.inspect(input, options),
        },
    })),
    machoFunctionStarts: ((service) => ({
        inspect_macho_function_starts: {
            admission: "sdk",
            run: (input, options) => service.inspect(input, options),
        },
    })),
    peOverlay: ((service) => ({
        inspect_pe_overlay: {
            admission: "application",
            run: (input, options) => service.inspect(input, options),
        },
    })),
    releaseExposure: ((service) => ({
        audit_release_exposure: {
            admission: "sdk",
            run: (input, options) => service.inspect(input, options),
        },
    })),
    binaryHardening: ((service) => ({
        inspect_binary_hardening: {
            admission: "sdk",
            run: (input, options) => service.inspect(input, options),
        },
    })),
    peCertificates: ((service) => ({
        inspect_pe_certificates: {
            admission: "sdk",
            run: (input, options) => service.inspect(input, options),
        },
    })),
    peImports: ((service) => ({
        inspect_pe_imports: {
            admission: "sdk",
            run: (input, options) => service.inspect(input, options),
        },
    })),
    windowsShortcut: ((service) => ({
        inspect_windows_shortcut: {
            admission: "sdk",
            run: (input, options) => service.inspect(input, options),
        },
    })),
    recordedCrash: ((service) => ({
        inspect_recorded_crash: {
            admission: "application",
            run: (input, options) => service.inspect(input, options),
        },
    })),
    desktopApplication: ((service) => ({
        inspect_desktop_application: {
            admission: "application",
            summary: (input, options) => service.inspect(input, options),
        },
    })),
    modelArtifact: ((service, retention) => ({
        inspect_model_artifact: {
            admission: "sdk",
            run: (input, options) => service.inspect(input, options, retention),
        },
    })),
    gpuCodeObjects: ((service, retention) => ({
        inspect_gpu_code_objects: {
            admission: "sdk",
            run: (input, options) => service.inspect(input, options, retention),
        },
    })),
    evmInterface: ((service) => ({
        inspect_evm_interface: {
            admission: "application",
            summary: (input, options) => service.inspect(input, options),
        },
    })),
    goBinary: ((service, retention) => ({
        inspect_go_binary: {
            admission: "application",
            run: (input, options) => service.inspect(input, options, retention),
        },
    })),
    il2cppMetadata: ((service, retention) => ({
        inspect_il2cpp_metadata: {
            admission: "application",
            run: (input, options) => service.inspect(input, options, retention),
        },
    })),
    rustBinary: ((service, retention) => ({
        inspect_rust_binary: {
            admission: "application",
            run: (input, options) => service.inspect(input, options, retention),
        },
    })),
    nugetNupkg: ((service) => ({
        inspect_nuget_nupkg: {
            admission: "application",
            summary: (input, options) => service.inspect(input, options),
        },
    })),
    debPackage: ((service) => ({
        inspect_deb_package: {
            admission: "application",
            run: (input, options) => service.inspect(input, options),
        },
    })),
    vsixPackage: ((service) => ({
        inspect_vsix_package: {
            admission: "application",
            summary: (input, options) => service.inspect(input, options),
        },
    })),
    ociImageLayout: ((service) => ({
        inspect_oci_image_layout: {
            admission: "application",
            summary: (input, options) => service.inspect(input, options),
        },
    })),
    yaraMatches: ((service) => ({
        inspect_yara_matches: {
            admission: "application",
            run: (input, options) => service.inspect(input, options),
        },
    })),
    pythonPyc: ((service) => ({
        inspect_python_pyc: {
            admission: "application",
            summary: (input, options) => service.inspect(input, options),
        },
    })),
    erlangBeam: ((service) => ({
        inspect_erlang_beam: {
            admission: "application",
            summary: (input, options) => service.inspect(input, options),
        },
    })),
    v8CodeCache: ((service) => ({
        inspect_v8_code_cache: {
            admission: "sdk",
            run: (input, options) => service.inspect(input, options),
        },
    })),
    wasmArtifact: ((service, retention) => ({
        compare_wasm_interfaces: {
            admission: "sdk",
            run: async (rawInput, options) => {
                const result = retainAnalysisResultSources("compare_wasm_interfaces", retention.recordEvidence, await compareWasmInterfaces(rawInput, options, retention.evidenceById), { sourceOwner: "caller" });
                return result.ok ? ok(result.value.evidence) : result;
            },
        },
        inspect_wasm_artifact: {
            admission: "application",
            summary: (input, options) => service.inspect(input, options),
        },
    })),
    apkSignature: ((service, retention) => ({
        inspect_apk_signature: {
            admission: "sdk",
            run: (input, options) => service.inspect(input, options, retention),
        },
    })),
    sqliteDatabase: ((service) => ({
        inspect_sqlite_database: {
            admission: "application",
            run: (input, options) => service.inspect(input, options),
        },
    })),
    mavenGradleMetadata: ((service) => ({
        inspect_maven_gradle_metadata: {
            admission: "application",
            run: (input, options) => service.inspect(input, options),
        },
    })),
    dwarfUnits: ((service) => ({
        inspect_dwarf_units: {
            admission: "application",
            run: (input, options) => service.inspect(input, options),
        },
    })),
    elfDependencies: ((service) => ({
        inspect_elf_dependencies: {
            admission: "application",
            summary: (input, options) => service.inspect(input, options),
        },
    })),
    espNvs: ((service, retention) => ({
        inspect_esp_nvs: {
            admission: "application",
            run: (input, options) => service.inspect(input, options, retention),
        },
    })),
    firmwareVectorTable: ((service) => ({
        inspect_firmware_vector_table: {
            admission: "application",
            summary: (input, options) => service.inspect(input, options),
        },
    })),
};
