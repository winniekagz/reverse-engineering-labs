import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";
import { createSyntheticUrlRoot, init_javascriptSyntheticUrlRoot } from "./javascriptSyntheticUrlRoot-CuzIm6Q0.js";
import { posix } from "node:path";
import { domainToASCII, fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";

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

// dist/domain/javascript/javascriptSourceCoordinates.js
var compareJavaScriptSourcePoints, javascriptSourceRangeContains, javascriptSourceRangeKey, sourcePointSchema, javascriptSourceRangeSchema;
function init_javascriptSourceCoordinates() {
	return (init_javascriptSourceCoordinates = __esmMin((() => {
		compareJavaScriptSourcePoints = (left, right) => left.line - right.line || left.column - right.column;
		javascriptSourceRangeContains = (outer, inner) => compareJavaScriptSourcePoints(outer.start, inner.start) <= 0 && compareJavaScriptSourcePoints(outer.end, inner.end) >= 0;
		javascriptSourceRangeKey = (range) => `${range.start.line}:${range.start.column}-${range.end.line}:${range.end.column}`;
		sourcePointSchema = z.strictObject({
			line: z.number().int().min(1),
			column: z.number().int().min(0)
		});
		javascriptSourceRangeSchema = z.strictObject({
			start: sourcePointSchema,
			end: sourcePointSchema
		}).superRefine((range, context) => {
			if (compareJavaScriptSourcePoints(range.end, range.start) < 0) context.addIssue({
				code: "custom",
				path: ["end"],
				message: "Source range end must not precede its start"
			});
		}).describe("One-based lines, zero-based UTF-16 columns; start inclusive, end exclusive.");
	})))();
}

export { compareJavaScriptSourcePoints, init_javascriptSourceCoordinates, init_javascriptSourceMapPaths, javascriptSourceMapReferenceSchema, javascriptSourceRangeContains, javascriptSourceRangeKey, javascriptSourceRangeSchema, resolveJavaScriptSourceMapReference, resolveJavaScriptSourceMapUrl };