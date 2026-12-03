import { t as __esmMin } from "./rolldown-runtime-BYLsi1D2.js";
import { St as init_digests, xt as digestSchema } from "./unicodeCodePointOrder-BrzhbN1A.js";
import { posix } from "node:path";
import { domainToASCII, fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";

// dist/domain/valueCounts.js
var incrementCount, countValues;
function init_valueCounts() {
	return (init_valueCounts = __esmMin((() => {
		incrementCount = (counts, key) => {
			counts.set(key, (counts.get(key) ?? 0) + 1);
		};
		countValues = (values) => {
			const counts = new Map();
			for (const value of values) incrementCount(counts, value);
			return counts;
		};
	})))();
}

// dist/domain/javascript/javascriptArtifactFiles.js
var javaScriptFileOccurrenceSchema, isJavaScriptSourcePath, javaScriptArtifactTextExclusion, javaScriptSemanticSourceExclusion, APPLICATION_INPUT_KINDS, isContainedEntry, javaScriptApplicationInputPresence, javaScriptAbsentInputDiagnostics, JAVASCRIPT_ABSENT_INPUT_OPERATIONS;
function init_javascriptArtifactFiles() {
	return (init_javascriptArtifactFiles = __esmMin((() => {
		init_digests();
		javaScriptFileOccurrenceSchema = z.strictObject({
			container_sha256: digestSchema,
			path: z.string().min(1),
			sha256: digestSchema
		});
		isJavaScriptSourcePath = (path) => /\.(?:cjs|cts|mjs|mts|js|jsx|ts|tsx)$/iu.test(path);
		javaScriptArtifactTextExclusion = (file) => {
			if (file.text.included || file.text.reason === "not-applicable") return null;
			if (file.text.reason === "invalid-utf8" && file.kind !== "javascript") return null;
			return file.text.reason === "outside-analysis-scope" ? "Source was not analyzed because it is outside the caller-selected source_paths." : "Source bytes are not valid UTF-8; JavaScript semantics were not analyzed.";
		};
		javaScriptSemanticSourceExclusion = (file, parseStatus) => {
			if (file.kind !== "javascript") return null;
			return javaScriptArtifactTextExclusion(file) ?? (parseStatus === "failed" ? "JavaScript syntax could not be parsed; JavaScript semantics were not analyzed." : null);
		};
		APPLICATION_INPUT_KINDS = new Set([
			"javascript",
			"html",
			"package-json",
			"source-map"
		]);
		isContainedEntry = ({ parent_occurrence_id: parent, entry_kind: kind }) => parent !== null && kind !== "directory";
		javaScriptApplicationInputPresence = (files, snapshot) => {
			if (files.containers.length > 0 || files.files.some(({ kind }) => APPLICATION_INPUT_KINDS.has(kind)) || files.unavailable_relevant_files.some(({ kind }) => kind !== undefined && APPLICATION_INPUT_KINDS.has(kind))) return "present";
			if (snapshot.coverage.status !== "complete" || files.unavailable_relevant_files.some(({ kind }) => kind === undefined)) return "unknown";
			return snapshot.occurrences.some(isContainedEntry) ? "absent" : "empty";
		};
		javaScriptAbsentInputDiagnostics = (files, snapshot) => {
			const byFormat = new Map();
			let entries = 0;
			for (const occurrence of snapshot.occurrences) {
				if (!isContainedEntry(occurrence)) continue;
				entries += 1;
				const format = occurrence.artifact_format;
				byFormat.set(format, (byFormat.get(format) ?? 0) + 1);
			}
			return {
				inventoried_entries: entries,
				entries_by_format: Object.fromEntries([...byFormat].sort(([left], [right]) => left < right ? -1 : 1)),
				json_files: files.files.filter(({ kind }) => kind === "json").length,
				native_addon_files: files.files.filter(({ kind }) => kind === "native-addon").length
			};
		};
		JAVASCRIPT_ABSENT_INPUT_OPERATIONS = [
			"inspect_desktop_application",
			"audit_release_exposure",
			"inspect_artifact",
			"open_binary"
		];
	})))();
}

// dist/domain/javascript/javascriptSyntheticUrlRoot.js
var createSyntheticUrlRoot, parentPrefixLength;
function init_javascriptSyntheticUrlRoot() {
	return (init_javascriptSyntheticUrlRoot = __esmMin((() => {
		createSyntheticUrlRoot = (reference) => {
			const depth = reference.split(/[\\/]/u).length + 1;
			const root = `/${"source/".repeat(depth)}`;
			return {
				root,
				relativePath(resolvedPath, resolveAlternative) {
					const alternativeRoot = `/${"anchor/".repeat(depth)}`;
					const alternativePath = resolveAlternative(alternativeRoot);
					if (alternativePath === null) return null;
					const primary = posix.relative(root, resolvedPath);
					const alternative = posix.relative(alternativeRoot, alternativePath);
					return parentPrefixLength(alternative) > parentPrefixLength(primary) ? alternative : primary;
				}
			};
		};
		parentPrefixLength = (path) => /^(?:\.\.\/)*(?:\.\.$)?/u.exec(path)?.[0].length ?? 0;
	})))();
}

// dist/domain/javascript/javascriptSourceMapPaths.js
var javascriptSourceMapReferenceSchema, resolveJavaScriptSourceMapReference, resolveJavaScriptSourceMapUrl, sourceMapReference, resolveJavaScriptSourceMapPath, invalidDecodedPath, nulPath, unusableHost, carriesUsableHost, windowsFileUrl, decodedUrlPath;
function init_javascriptSourceMapPaths() {
	return (init_javascriptSourceMapPaths = __esmMin((() => {
		init_javascriptSyntheticUrlRoot();
		javascriptSourceMapReferenceSchema = z.strictObject({
			source_name: z.string(),
			source_root: z.string().nullable(),
			map_path: z.string().min(1),
			resolution: z.discriminatedUnion("kind", [z.strictObject({
				kind: z.enum(["artifact-relative", "suffix"]),
				path: z.string().min(1)
			}), z.strictObject({
				kind: z.literal("unresolved"),
				reason: z.string().min(1)
			})])
		});
		resolveJavaScriptSourceMapReference = (sourceName, sourceRoot, mapPath) => {
			if (sourceName === null) return null;
			return {
				source_name: sourceName,
				source_root: sourceRoot,
				map_path: mapPath,
				resolution: resolveJavaScriptSourceMapPath(sourceMapReference(sourceName, sourceRoot), mapPath)
			};
		};
		resolveJavaScriptSourceMapUrl = (source, sourceRoot, mapUrl) => {
			if (source === null) return null;
			return URL.parse(sourceMapReference(source, sourceRoot), mapUrl)?.href ?? null;
		};
		sourceMapReference = (source, sourceRoot) => {
			if (sourceRoot == null || sourceRoot === "") return source;
			return `${sourceRoot}${sourceRoot.endsWith("/") ? "" : "/"}${source}`;
		};
		resolveJavaScriptSourceMapPath = (source, mapPath) => {
			const portable = source.replaceAll("\\", "/");
			const windowsPath = /^[a-z]:\//iu.test(portable) || source.startsWith("\\\\");
			const declaredText = windowsPath ? source : source.split(/[?#]/u, 1)[0] ?? "";
			if (declaredText.includes("\0")) return nulPath();
			const anchor = createSyntheticUrlRoot(source);
			const mapDirectory = posix.dirname(mapPath);
			const resolve = (root) => URL.parse(source, pathToFileURL(`${posix.join(root, mapDirectory)}/`, { windows: false }));
			const absolute = windowsPath ? windowsFileUrl(source) : URL.parse(source);
			const resolved = windowsPath ? absolute : resolve(anchor.root);
			if (resolved === null) return {
				kind: "unresolved",
				reason: "Source reference is not a valid URL or filesystem path."
			};
			if (!resolved.pathname.startsWith("/")) return {
				kind: "unresolved",
				reason: "Source reference uses a non-hierarchical URL without a file pathname."
			};
			if (resolved.pathname.endsWith("/")) return {
				kind: "unresolved",
				reason: "Source reference names a directory rather than a file."
			};
			const declaredPath = windowsPath ? absolute?.pathname ?? "" : URL.parse(source, "file:///")?.pathname ?? "";
			if (/%(?:2f|5c)/iu.test(declaredPath)) return {
				kind: "unresolved",
				reason: "Source reference contains an encoded path separator."
			};
			const relative = absolute === null ? !portable.startsWith("/") : absolute.href !== resolved.href;
			const path = decodedUrlPath(resolved);
			if (path === null) return invalidDecodedPath();
			if (path.includes("\0")) return nulPath();
			const value = relative ? anchor.relativePath(path, (root) => {
				const alternate = resolve(root);
				return alternate === null ? null : decodedUrlPath(alternate);
			}) : path.replace(/^\/+/, "");
			if (value === null) return invalidDecodedPath();
			if (value === "" || value === ".." || value.startsWith("../")) return {
				kind: "unresolved",
				reason: "Source reference resolves outside the inventoried artifact."
			};
			return {
				path: value,
				kind: relative ? "artifact-relative" : "suffix"
			};
		};
		invalidDecodedPath = () => ({
			kind: "unresolved",
			reason: "Source reference has malformed URL encoding or an invalid file URL."
		});
		nulPath = () => ({
			kind: "unresolved",
			reason: "Source reference contains a NUL byte and cannot name a filesystem path."
		});
		unusableHost = /[\0\t\n\r #/:<>?@[\\\]^|%]/u;
		carriesUsableHost = (host) => !unusableHost.test(host) && domainToASCII(host) !== "";
		windowsFileUrl = (path) => {
			if (path.startsWith("\\\\") && !carriesUsableHost(path.slice(2).split("\\")[0] ?? "")) return null;
			try {
				return pathToFileURL(path, { windows: true });
			} catch (cause) {
				if (cause instanceof TypeError) return null;
				throw cause;
			}
		};
		decodedUrlPath = (url) => {
			try {
				if (url.protocol === "file:") {
					const windows = url.hostname !== "" && url.hostname !== "localhost";
					const path = fileURLToPath(url, { windows });
					return windows ? path.replaceAll("\\", "/") : path;
				}
				return `${url.host}${decodeURIComponent(url.pathname)}`;
			} catch (cause) {
				if (cause instanceof URIError || cause instanceof TypeError) return null;
				throw cause;
			}
		};
	})))();
}

export { init_valueCounts as _, createSyntheticUrlRoot as a, init_javascriptArtifactFiles as c, javaScriptApplicationInputPresence as d, javaScriptArtifactTextExclusion as f, incrementCount as g, countValues as h, resolveJavaScriptSourceMapUrl as i, isJavaScriptSourcePath as l, javaScriptSemanticSourceExclusion as m, javascriptSourceMapReferenceSchema as n, init_javascriptSyntheticUrlRoot as o, javaScriptFileOccurrenceSchema as p, resolveJavaScriptSourceMapReference as r, JAVASCRIPT_ABSENT_INPUT_OPERATIONS as s, init_javascriptSourceMapPaths as t, javaScriptAbsentInputDiagnostics as u };