import { inspectElectronPage, listElectronTargets, } from "../application/javascript/ElectronObservationService.js";
import { captureElectronScenario } from "../application/javascript/ElectronActiveObservationService.js";
import { analyzeJavaScriptApplicationValidated } from "../application/javascript/JavaScriptApplicationService.js";
import { reconcileJavaScriptRuntimeEvidence } from "../application/javascript/JavaScriptRuntimeReconciliationService.js";
import { javascriptSourceAnalysis } from "../composition/javascriptSourceAnalysis.js";
import { projectRetainedAnalysis, summarizeRetainedAnalysis, } from "../application/analysisView/AnalysisViewService.js";
import { requireAnalysisViewRetention, } from "../application/analysisView/AnalysisViewRetention.js";
import { recordEvidenceSources } from "../application/investigation/recordEvidenceSources.js";
import { analysisInputErrorFromIssues } from "../domain/inputIssueProjection.js";
import { err, ok } from "../domain/result.js";
import { optionalProviderUnavailable, } from "../ports/OptionalObservationProviders.js";
import { browserScenarioSchema } from "../domain/browserScenario.js";
import { captureBrowserScenario } from "../application/BrowserScenarioCaptureService.js";
import { listJavaScriptRuntimeTargets, observeJavaScriptRuntime, } from "../application/javascript/JavaScriptRuntimeObservationService.js";
import { analyzeWebBundle, captureWebScreenshot, compareWebCaptureEvidence, compareWebScreenshotEvidence, discoverWebMcpTools, inspectWebPage, listBrowserTargets, observeWebSession, } from "../application/BrowserObservationService.js";
/** Browser observation runs through an optional provider; when it failed to load, every call reports it unavailable before admission. */
export const bindBrowserObservationTools = ({ browser, loadFailure }, retention) => {
    const optional = { unavailable: loadFailure };
    return {
        list_browser_targets: {
            admission: "sdk",
            ...optional,
            run: (input, options) => listBrowserTargets(browser, input, options),
        },
        inspect_web_page: {
            admission: "sdk",
            ...optional,
            // Delivery detail never reaches the capture, so its Evidence identity
            // is the same for every detail.
            run: async ({ detail, ...request }, options) => {
                if (detail === "summary") {
                    const ready = requireAnalysisViewRetention("inspect_web_page", retention);
                    if (!ready.ok)
                        return ready;
                }
                const inspected = await inspectWebPage(browser, request, options);
                return inspected.ok && detail === "summary"
                    ? summarizeRetainedAnalysis(inspected.value, retention)
                    : inspected;
            },
        },
        analyze_web_bundle: {
            admission: "sdk",
            ...optional,
            run: async ({ detail, view, ...request }, options) => {
                if (detail === "summary") {
                    const ready = requireAnalysisViewRetention("analyze_web_bundle", retention);
                    if (!ready.ok)
                        return ready;
                }
                const analyzed = await analyzeWebBundle(browser, request, options);
                return analyzed.ok && detail === "summary"
                    ? projectRetainedAnalysis(analyzed.value, retention, view ?? { kind: "summary" })
                    : analyzed;
            },
        },
        observe_web_session: {
            admission: "sdk",
            ...optional,
            run: (input, options) => observeWebSession(browser, input, options),
        },
        discover_webmcp_tools: {
            admission: "sdk",
            ...optional,
            run: (input, options) => discoverWebMcpTools(browser, input, options),
        },
        compare_web_captures: {
            // The comparison admits the raw request once: inline captures parse as
            // the comparison input, and retained references resolve first.
            admission: "application",
            ...optional,
            run: (input) => compareWebCaptureEvidence(browser, input, retention.evidenceById),
        },
        capture_web_screenshot: {
            admission: "sdk",
            ...optional,
            run: (input, options) => captureWebScreenshot(browser, input, options),
        },
        compare_web_screenshots: {
            admission: "sdk",
            ...optional,
            run: (input) => compareWebScreenshotEvidence(browser, input),
        },
    };
};
/** Passive Electron observation tools. */
export const bindElectronObservationTools = ({ provider, loadFailure, }) => ({
    list_electron_targets: {
        admission: "sdk",
        unavailable: loadFailure,
        run: (input, options) => listElectronTargets(provider, input, options),
    },
    inspect_electron_page: {
        admission: "sdk",
        unavailable: loadFailure,
        run: (input, options) => inspectElectronPage(provider, input, options),
    },
});
/** Active Electron scenario capture tool. */
export const bindElectronScenarioTools = ({ provider, loadFailure, }) => ({
    capture_electron_scenario: {
        admission: "sdk",
        unavailable: loadFailure,
        run: (input, options) => captureElectronScenario(provider, input, options),
    },
});
/** Static JavaScript application analysis and runtime reconciliation tools. */
export const bindJavaScriptApplicationTools = ({ resources, environment, settings }, retention) => ({
    analyze_javascript_application: {
        admission: "sdk",
        run: async ({ detail, view, ...request }, options) => {
            if (detail === "summary") {
                const ready = requireAnalysisViewRetention("analyze_javascript_application", retention);
                if (!ready.ok)
                    return ready;
            }
            const analyzed = await analyzeJavaScriptApplicationValidated(request, resources, {
                ...options,
                sourceAnalysis: javascriptSourceAnalysis,
                environment,
                ...(settings === undefined ? {} : { settings }),
            });
            return detail === "summary" && analyzed.ok
                ? projectRetainedAnalysis(analyzed.value, retention, view ?? { kind: "summary" })
                : analyzed;
        },
    },
    reconcile_javascript_runtime: {
        admission: "sdk",
        run: async (input, options) => {
            const result = reconcileJavaScriptRuntimeEvidence(input, retention.evidenceById, options);
            if (!result.ok)
                return result;
            const recorded = recordEvidenceSources(retention.recordEvidence, result.value.sources, { evidence: result.value.evidence });
            return recorded.ok ? ok(result.value.evidence) : recorded;
        },
    },
});
/** Browser scenario capture tool with schema field-path diagnostics before provider checks. */
export const bindBrowserScenarioTools = ({ provider, loadFailure, }) => ({
    capture_browser_scenario: {
        admission: "sdk",
        summary: async (input, options) => {
            const scenario = browserScenarioSchema.safeParse(input);
            if (!scenario.success)
                return err(analysisInputErrorFromIssues("capture_browser_scenario", scenario.error.issues, input, { cause: scenario.error }));
            return loadFailure === undefined
                ? captureBrowserScenario(provider, scenario.data, options)
                : err(optionalProviderUnavailable(loadFailure, "capture_browser_scenario"));
        },
    },
});
/** Passive JavaScript Inspector runtime observation tools. */
export const bindJavaScriptRuntimeTools = ({ runtime, loadFailure, }) => ({
    list_javascript_runtime_targets: {
        admission: "sdk",
        unavailable: loadFailure,
        run: (input, options) => listJavaScriptRuntimeTargets(runtime, input, options),
    },
    observe_javascript_runtime: {
        admission: "sdk",
        unavailable: loadFailure,
        run: (input, options) => observeJavaScriptRuntime(runtime, input, options),
    },
});
