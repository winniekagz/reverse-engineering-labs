import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";
import { z } from "zod";

// dist/domain/javascript/javascriptSourceSelection.js
var javaScriptSourcePathsSchema, javaScriptSourceSelectionSchema;
function init_javascriptSourceSelection() {
	return (init_javascriptSourceSelection = __esmMin((() => {
		javaScriptSourcePathsSchema = z.array(z.string().min(1)).min(1).describe("Exact relevant file paths from the artifact inventory, relative to the application root, analyzed in first-request order before unselected scopes; no globs or implicit dependencies. Omit to analyze all sources.");
		javaScriptSourceSelectionSchema = z.strictObject({
			requested_paths: javaScriptSourcePathsSchema,
			unselected_files: z.int().min(0)
		});
	})))();
}

export { init_javascriptSourceSelection, javaScriptSourcePathsSchema, javaScriptSourceSelectionSchema };