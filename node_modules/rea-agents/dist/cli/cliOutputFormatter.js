/*
 * The TOON, JSON, YAML and JSON Lines encodings and the Markdown layout are
 * adapted from Incur's Formatter.
 * Copyright (c) 2025-present weth, LLC
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to
 * deal in the Software without restriction, including without limitation the
 * rights to use, copy, modify, merge, publish, distribute, sublicense, and/or
 * sell copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
 * FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
 * IN THE SOFTWARE.
 */
import { createRequire } from "node:module";
import { edgeSpan } from "../kernel/trimEdges.js";
import { encode as encodeToon } from "@toon-format/toon";
import { AnalysisInputError } from "../domain/analysisErrorCore.js";
import { projectAnalysisError } from "../domain/analysisErrorProjection.js";
import { err, ok } from "../domain/result.js";
import { isRecord } from "../kernel/isRecord.js";
/** UTF-8 cannot encode a lone UTF-16 surrogate without replacing it. */
export const hasUnpairedSurrogate = (value) => /[\ud800-\udfff]/u.test(value);
/** Check selected output, including keys, before using a non-JSON text format. */
export const containsUnpairedSurrogate = (value) => {
    return containsText(value, hasUnpairedSurrogate);
};
/** Markdown renderers replace NUL as well as UTF-8-invalid code units. */
export const containsUnrepresentableMarkdown = (value) => containsText(value, (text) => text.includes("\u0000") || hasUnpairedSurrogate(text));
const containsText = (value, predicate) => {
    const pending = [[value][Symbol.iterator]()];
    const seen = new WeakSet();
    while (pending.length > 0) {
        const next = pending.at(-1).next();
        if (next.done === true) {
            pending.pop();
            continue;
        }
        const current = next.value;
        if (typeof current === "string") {
            if (predicate(current))
                return true;
            continue;
        }
        if (typeof current !== "object" || current === null || seen.has(current))
            continue;
        seen.add(current);
        pending.push(outputValues(current));
    }
    return false;
};
function* outputValues(value) {
    if (Array.isArray(value)) {
        yield* value;
        return;
    }
    for (const key of Object.keys(value)) {
        yield key;
        yield value[key];
    }
}
/** Render one CLI result document in the selected output format. */
export const formatCliOutput = (value, format, delimited) => {
    if (format === "csv" || format === "tsv") {
        const prepared = prepareDelimitedOutput(value, format, delimited ?? {
            fields: [],
            metadata: {},
        });
        return prepared.ok
            ? [...formatDelimitedOutputParts(prepared.value)].join("")
            : formatDocument(projectAnalysisError(prepared.error), "json");
    }
    return format === "md"
        ? formatMarkdown(value)
        : formatDocument(value, format);
};
/** JSON with BigInt values written as decimal strings. */
const stringifyJson = (value, indent) => JSON.stringify(value, (_key, child) => typeof child === "bigint" ? child.toString() : child, indent);
/** YAML loads on first use, so runs that never select it skip its startup. */
let yaml;
const loadYaml = () => (yaml ??= createRequire(import.meta.url)("yaml"));
/** Text that already holds a JSON object or array is re-indented, not quoted. */
const formatJson = (value) => {
    if (typeof value === "string") {
        const trimmed = value.trim();
        if (trimmed.startsWith("{") || trimmed.startsWith("["))
            try {
                return JSON.stringify(JSON.parse(value), null, 2);
            }
            catch {
                // Not JSON after all; encode it as a JSON string below.
            }
    }
    return stringifyJson(value, 2);
};
const formatDocument = (value, format) => {
    if (value === undefined)
        return "";
    switch (format) {
        case "json":
            return formatJson(value);
        case "yaml":
            return loadYaml().stringify(value);
        case "jsonl":
            return Array.isArray(value)
                ? value.map((item) => stringifyJson(item)).join("\n")
                : stringifyJson(value);
        case "toon":
            return isScalar(value) ? String(value) : encodeToon(value);
    }
};
/** Validate a complete row page before the caller writes any output. */
export const prepareDelimitedOutput = (rows, format, { fields, metadata }) => {
    const operation = typeof metadata.command === "string"
        ? metadata.command
        : "render-cli-delimited-output";
    if (!isPlainObjectArray(rows))
        return err(delimitedOutputInputError(["--filter-output"], Array.isArray(rows)
            ? "CSV/TSV output requires every selected row to be a plain object."
            : "The selected output path does not contain a row array.", operation));
    if (fields.length === 0)
        return err(delimitedOutputInputError(["--columns"], "CSV/TSV output requires at least one explicitly selected field.", operation));
    const encodedHeaders = [];
    for (const field of fields) {
        if (hasUnpairedSurrogate(field))
            return err(delimitedOutputInputError(["--columns"], "CSV/TSV cannot preserve unpaired UTF-16 surrogates in UTF-8 output; use JSON.", operation));
        if (isSpreadsheetFormula(field))
            return err(delimitedOutputInputError(["--columns", field], "CSV/TSV output refuses spreadsheet formula-leading text; JSON retains the exact value.", operation));
        encodedHeaders.push(encodeDelimitedText(field, format));
    }
    const preparedRows = [];
    for (const record of rows) {
        const preparedRow = [];
        for (const field of fields) {
            const value = Object.hasOwn(record, field) ? record[field] : undefined;
            if (value !== null &&
                value !== undefined &&
                typeof value !== "string" &&
                typeof value !== "boolean" &&
                !(typeof value === "number" && Number.isFinite(value)))
                return err(delimitedOutputInputError(["--columns", field], "CSV/TSV cells must be scalar values; nested objects and arrays are not flattened.", operation));
            if (typeof value === "string" && isSpreadsheetFormula(value))
                return err(delimitedOutputInputError(["--columns", field], "CSV/TSV output refuses spreadsheet formula-leading text; JSON retains the exact value.", operation));
            if (typeof value === "string" && hasUnpairedSurrogate(value))
                return err(delimitedOutputInputError(["--columns", field], "CSV/TSV cannot preserve unpaired UTF-16 surrogates in UTF-8 output; use JSON.", operation));
            preparedRow.push(value);
        }
        preparedRows.push(preparedRow);
    }
    return ok({
        encodedHeaders,
        rows: preparedRows,
        metadata,
        delimiter: format === "csv" ? "," : "\t",
        lineEnding: format === "csv" ? "\r\n" : "\n",
        format,
    });
};
export const delimitedOutputInputError = (path, message, operation = "render-cli-delimited-output") => new AnalysisInputError(operation, { userMessage: message }, [
    { path, reason: "invalid_value", message },
]);
/** Stream a page after its rows and cells have been validated and snapshotted. */
export function* formatDelimitedOutputParts({ encodedHeaders, rows, metadata, delimiter, lineEnding, format, }) {
    yield `# rea-delimited-v1 ${JSON.stringify(metadata)}${lineEnding}`;
    yield `${encodedHeaders.join(delimiter)}${lineEnding}`;
    for (const row of rows)
        yield `${row
            .map((value) => encodeDelimitedScalar(value, format))
            .join(delimiter)}${lineEnding}`;
}
const encodeDelimitedScalar = (value, format) => {
    if (value === null || value === undefined)
        return "";
    const text = String(value);
    return encodeDelimitedText(text, format);
};
const encodeDelimitedText = (text, format) => {
    const needsQuotes = format === "csv" ? /[",\r\n]/u.test(text) : /["\t\r\n]/u.test(text);
    return needsQuotes ? `"${text.replace(/"/gu, '""')}"` : text;
};
const isSpreadsheetFormula = (value) => /^[\u0000-\u0020]*[=+\-@]/u.test(value) || /^[\t\r]/u.test(value);
const isPlainObjectArray = (value) => Array.isArray(value) &&
    value.every((row) => isRecord(row) &&
        (Object.getPrototypeOf(row) === Object.prototype ||
            Object.getPrototypeOf(row) === null));
const isScalar = (value) => value === null || value === undefined || typeof value !== "object";
const isFlatObject = (value) => Object.values(value).every(isScalar);
const isObjectArray = (value) => Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => isRecord(item)) &&
    value.some((item) => Object.keys(item).length > 0);
const isWordCharacter = (character) => character !== undefined && /[\p{L}\p{N}]/u.test(character);
/** Underscore runs between word characters cannot open or close emphasis. */
const escapeInlineSyntax = (match, offset, text) => match.startsWith("_") &&
    isWordCharacter(text[offset - 1]) &&
    isWordCharacter(text[offset + match.length])
    ? match
    : match.replace(/./g, "\\$&");
const escapeTableCell = (value) => value
    .replace(/\u0000|[\ud800-\udfff]/gu, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`)
    .replace(/[\\|`*[\]~{}#]|_+/g, escapeInlineSyntax)
    // Encode renderer-extension introducers at the same boundary as HTML
    // characters. Generated entities must not themselves be re-escaped.
    .replace(/[&<>:]|;(?=-?[)(])/g, (character) => {
    switch (character) {
        case "&":
            return "&amp;";
        case "<":
            return "&lt;";
        case ">":
            return "&gt;";
        case ":":
            return "&#58;";
        default:
            return "&#59;";
    }
})
    .replace(/([xXB8]-)\)/g, "$1&#41;")
    .replace(/\r\n|\r|\n/g, "<br>");
const encodeMarkdownWhitespace = (whitespace) => whitespace.replace(/\s/g, (character) => `&#${character.charCodeAt(0)};`);
const isAsciiInlineSpace = (character) => character === " " || character === "\t";
const encodeMarkdownEdges = (value, predicate) => {
    const { start, end } = edgeSpan(value, predicate);
    return start === 0 && end === value.length
        ? value
        : encodeMarkdownWhitespace(value.slice(0, start)) +
            value.slice(start, end) +
            encodeMarkdownWhitespace(value.slice(end));
};
/** Heading and paragraph facts are literal data, including block syntax. */
const escapeMarkdownText = (value) => encodeMarkdownEdges(escapeTableCell(value)
    .replace(/^(\s*)([-+=])/, "$1\\$2")
    .replace(/^(\s*\d{1,9})([.)])(?=\s|$)/, "$1\\$2"), isAsciiInlineSpace);
const markdownHeading = (path) => `## ${escapeMarkdownText(path.join("."))}\n\n`;
const markdownEdgeWhitespace = /[\t \p{Z}\ufeff]/u;
/** Encode edge spacing that Markdown can represent as character references. */
const encodeMarkdownTableCell = (value) => encodeMarkdownEdges(escapeTableCell(value), (character) => markdownEdgeWhitespace.test(character));
const renderTable = (headers, rows) => {
    if (headers.length === 0)
        return "";
    const escapedHeaders = headers.map(encodeMarkdownTableCell);
    const widths = escapedHeaders.map((header) => header.length);
    for (const row of rows) {
        for (let index = 0; index < escapedHeaders.length; index += 1) {
            const width = encodeMarkdownTableCell(row[index] ?? "").length;
            if (width > widths[index])
                widths[index] = width;
        }
    }
    const pad = (value, index) => value.padEnd(widths[index]);
    const lines = [
        `| ${escapedHeaders.map(pad).join(" | ")} |`,
        `|${widths.map((width) => "-".repeat(width + 2)).join("|")}|`,
    ];
    for (const row of rows) {
        lines.push(`| ${escapedHeaders
            .map((_, index) => pad(encodeMarkdownTableCell(row[index] ?? ""), index))
            .join(" | ")} |`);
    }
    return lines.join("\n");
};
/** Keep nested JSON facts inside their owning table cell. */
const markdownCell = (value) => value !== null && typeof value === "object"
    ? JSON.stringify(value)
    : value === undefined
        ? ""
        : String(value);
const formatKeyValueTable = (value) => renderTable(["Key", "Value"], Object.entries(value).map(([key, child]) => [key, markdownCell(child)]));
const formatObjectTable = (items) => {
    const headers = [];
    const seen = new Set();
    for (const item of items)
        for (const key of Object.keys(item))
            if (!seen.has(key)) {
                seen.add(key);
                headers.push(key);
            }
    if (headers.length === 0)
        return markdownCell(items);
    return renderTable(headers, items.map((item) => headers.map((key) => markdownCell(Object.hasOwn(item, key) ? item[key] : undefined))));
};
const formatMarkdown = (value, path = []) => {
    if (value === undefined)
        return "";
    if (isScalar(value)) {
        if (path.length === 0)
            return escapeMarkdownText(String(value));
        return `${markdownHeading(path)}${escapeMarkdownText(String(value))}`;
    }
    if (Array.isArray(value)) {
        if (isObjectArray(value)) {
            const table = formatObjectTable(value);
            return path.length === 0 ? table : `${markdownHeading(path)}${table}`;
        }
        return formatMarkdown(markdownCell(value), path);
    }
    const object = value;
    const entries = Object.entries(object);
    if (path.length === 0 && isFlatObject(object))
        return formatKeyValueTable(object);
    const needsHeadings = path.length > 0 ||
        entries.length > 1 ||
        entries.some(([, child]) => !isScalar(child));
    if (!needsHeadings)
        return formatKeyValueTable(object);
    return entries
        .map(([key, child]) => {
        const childPath = [...path, key];
        const heading = markdownHeading(childPath);
        if (isScalar(child))
            return `${heading}${escapeMarkdownText(String(child))}`;
        if (isObjectArray(child))
            return `${heading}${formatObjectTable(child)}`;
        if (isRecord(child)) {
            const nested = child;
            return isFlatObject(nested)
                ? `${heading}${formatKeyValueTable(nested)}`
                : formatMarkdown(nested, childPath);
        }
        return `${heading}${escapeMarkdownText(markdownCell(child))}`;
    })
        .join("\n\n");
};
