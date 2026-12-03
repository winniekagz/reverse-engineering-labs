import { FlutterBuildProvider } from "../flutter/FlutterBuildProvider.js";
/** Construct one Flutter provider; it needs no external tools. */
export const createFlutterBuildAnalysisProvider = (environment = process.env, settings) => new FlutterBuildProvider(environment, settings);
