import { t as __esmMin } from "./rolldown-runtime-BYLsi1D2.js";
import { basename, isAbsolute } from "node:path";
import { z } from "zod";

// dist/config/ghidraExistingProject.js
var GHIDRA_PACKED_PROGRAM_RECOVERY, ghidraProjectPathSchema, ghidraProgramNameSchema;
function init_ghidraExistingProject() {
	return (init_ghidraExistingProject = __esmMin((() => {
		GHIDRA_PACKED_PROGRAM_RECOVERY = "A .gzf is a packed program, not a .gpr project. Import it into a new project with Ghidra analyzeHeadless <project-directory> <project-name> -import <file.gzf> -noanalysis; select its .gpr and, if needed, set REA_GHIDRA_PROGRAM_NAME to the imported program name.";
		ghidraProjectPathSchema = z.string().min(1).refine(isAbsolute, "Ghidra project path must be absolute").superRefine((path, context) => {
			if (path.endsWith(".gpr") && basename(path).length > 4) return;
			context.addIssue({
				code: "custom",
				message: path.toLowerCase().endsWith(".gzf") ? GHIDRA_PACKED_PROGRAM_RECOVERY : "Select an expanded .gpr project marker; restore .grez archives first"
			});
		});
		ghidraProgramNameSchema = z.string().min(1).refine((name) => name.trim().length > 0 && !name.startsWith("-") && !/[\\/\0*?]/u.test(name), "Select one exact program name in the project root, without paths, flags or wildcards");
	})))();
}

// dist/config/ghidraDisabledAnalyzers.js
var MAX_GHIDRA_DISABLED_ANALYZER_NAMES, MAX_GHIDRA_DISABLED_ANALYZER_NAME_LENGTH, ghidraAnalyzerNamePattern, ghidraDisabledAnalyzersSchema;
function init_ghidraDisabledAnalyzers() {
	return (init_ghidraDisabledAnalyzers = __esmMin((() => {
		MAX_GHIDRA_DISABLED_ANALYZER_NAMES = 32;
		MAX_GHIDRA_DISABLED_ANALYZER_NAME_LENGTH = 120;
		ghidraAnalyzerNamePattern = /^[A-Za-z0-9][A-Za-z0-9 ._-]*$/u;
		ghidraDisabledAnalyzersSchema = z.string().transform((value) => value.split(",").map((name) => name.trim()).filter((name) => name.length > 0)).refine((names) => names.length <= 32, `must list at most ${32} analyzer names`).refine((names) => names.every((name) => name.length <= 120), `must keep every analyzer name at most ${120} characters`).refine((names) => names.every((name) => ghidraAnalyzerNamePattern.test(name)), "must be Ghidra analyzer names starting with a letter or digit and containing only letters, digits, spaces, periods, underscores, and hyphens").transform((names) => names.length === 0 ? undefined : names);
	})))();
}

export { init_ghidraExistingProject as a, ghidraProjectPathSchema as i, init_ghidraDisabledAnalyzers as n, ghidraProgramNameSchema as r, ghidraDisabledAnalyzersSchema as t };