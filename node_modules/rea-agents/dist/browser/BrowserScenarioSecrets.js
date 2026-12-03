import { decodeStrictUtf8 } from "../domain/strictUtf8.js";
import { scenarioSerializationAllowance, scenarioQueryLength, } from "./BrowserScenarioSerialization.js";
import { redactSensitiveFailure } from "../domain/explicitSensitiveFailure.js";
import { explicitTextSpellings, lowercasePercentEscapes, } from "../domain/explicitSensitiveValues.js";
import { AnalysisInputError } from "../domain/analysisErrorCore.js";
import { err, ok } from "../domain/result.js";
import { createHash } from "node:crypto";
import { toUSVString } from "node:util";
import { readResponseValues, redactResponseSource, } from "./BrowserScenarioResponseValues.js";
import { sanitizeBrowserUrl, } from "../domain/browserObservation.js";
const REDACTION_PREFIX = "[REDACTED:";
/** Page values shorter than this are not redacted: redacting them would rewrite ids, ports and hosts throughout the capture. */
export const MIN_REDACTED_PAGE_VALUE_LENGTH = 8;
/** The most saved-value text a scenario keeps at once, with the redaction spellings of values saved as secret: as much as one saved response can carry. */
export const MAX_RETAINED_SAVED_CHARACTERS = 4_000_000;
const normalizedSecretValues = (value) => [
    ...new Set([value.replace(/^[\t ]+|[\t ]+$/gu, ""), value]),
];
const secretPatterns = (secret, spellings) => {
    if (secret === "")
        return [];
    // UTF-8 and Web APIs replace unpaired UTF-16 units; retain source identity
    // while accounting for those emitted spellings only in redaction patterns.
    const scalar = toUSVString(secret);
    const literals = [...new Set([secret, scalar])];
    const patterns = [
        ...literals.map((text) => ({
            text,
            searchText: text,
            percentInsensitive: false,
        })),
        ...explicitTextSpellings(scalar, [
            "uri-component",
            "uri-query",
            "form",
        ]).map((text) => ({
            text,
            searchText: lowercasePercentEscapes(text),
            percentInsensitive: true,
        })),
    ];
    if (spellings === "text")
        patterns.push(...literals.flatMap((text) => explicitTextSpellings(text, ["json-escaped"]).map((escaped) => ({
            text: escaped,
            searchText: escaped,
            percentInsensitive: false,
        }))));
    const seen = new Set();
    return patterns.filter(({ text, percentInsensitive }) => {
        if (text === "")
            return false;
        const key = `${percentInsensitive ? "percent" : "literal"}:${text}`;
        if (seen.has(key))
            return false;
        seen.add(key);
        return true;
    });
};
/** The code units a secret's redaction spellings keep, each distinct spelling once. */
const spellingUnits = (secret) => [
    ...new Set([
        ...secretPatterns(secret, "text"),
        ...secretPatterns(secret, "url"),
    ].flatMap(({ text, searchText }) => [text, searchText])),
].reduce((units, spelling) => units + spelling.length, 0);
const URI_KEPT = /[\w.!~*'()-]/u;
const FORM_KEPT = /[\w .*-]/u;
/** A lower bound that refuses over-budget spellings before allocating encoded copies. */
const leastSpellingUnits = (secret) => {
    let uri = 0;
    let query = 0;
    let form = 0;
    for (const character of secret) {
        const point = character.codePointAt(0) ?? 0;
        const escaped = 3 * (point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4);
        const uriKept = URI_KEPT.test(character);
        uri += uriKept ? 1 : escaped;
        query += uriKept && character !== "'" ? 1 : escaped;
        form += FORM_KEPT.test(character) ? 1 : escaped;
    }
    const encoded = Math.max(uri, query, form);
    return secret.length + (encoded > secret.length ? encoded : 0);
};
const declaredPatterns = (values, spellings) => {
    const seen = new Set();
    return [...values.values()]
        .flatMap((secret) => secretPatterns(secret, spellings))
        .filter(({ text, percentInsensitive }) => {
        const key = `${percentInsensitive ? "percent" : "literal"}:${text}`;
        if (seen.has(key))
            return false;
        seen.add(key);
        return true;
    });
};
const secretReplacements = (values, spellings, markerPatterns) => [...values]
    .flatMap(([id, secret]) => {
    const marker = redactionMarker(id, markerPatterns);
    return secretPatterns(secret, spellings).map((pattern) => ({
        id,
        marker,
        ...pattern,
    }));
})
    .sort((left, right) => right.text.length - left.text.length ||
    (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
const normalizePercentEscapesBytes = (value) => {
    if (value.indexOf(37) < 0)
        return value;
    const normalized = Buffer.from(value);
    for (let index = 0; index + 2 < normalized.length; index += 1)
        if (normalized[index] === 37 &&
            isHexByte(normalized[index + 1]) &&
            isHexByte(normalized[index + 2])) {
            normalized[index + 1] = lowercaseHexByte(normalized[index + 1]);
            normalized[index + 2] = lowercaseHexByte(normalized[index + 2]);
            index += 2;
        }
    return normalized;
};
const isHexByte = (value) => value !== undefined &&
    ((value >= 48 && value <= 57) ||
        (value >= 65 && value <= 70) ||
        (value >= 97 && value <= 102));
const lowercaseHexByte = (value) => value >= 65 && value <= 70 ? value + 32 : value;
const patternMatches = (value, normalizedValue, pattern) => (pattern.percentInsensitive ? normalizedValue : value).includes(pattern.searchText);
const containsSecretPattern = (value, normalizedValue, patterns) => {
    if (patterns.length === 0)
        return false;
    return patterns.some((pattern) => patternMatches(value, normalizedValue, pattern));
};
const containsSecretBytePattern = (value, normalizedValue, needles) => needles.some((needle) => (needle.percentInsensitive ? normalizedValue : value).includes(needle.needle));
/** Pick a marker that does not itself contain a declared secret spelling. */
const redactionMarker = (id, patterns) => {
    const candidates = [`${REDACTION_PREFIX}${id}]`, "[REDACTED]", "…", ""];
    return (candidates.find((candidate) => !containsSecretPattern(candidate, lowercasePercentEscapes(candidate), patterns)) ?? "");
};
const replaceSecretLiterals = (value, replacements) => {
    const normalizedValue = replacements.some(({ percentInsensitive }) => percentInsensitive)
        ? lowercasePercentEscapes(value)
        : value;
    const nextIndices = new Int32Array(replacements.length).fill(-2);
    const parts = [];
    let offset = 0;
    while (offset < value.length) {
        let next;
        let nextIndex = -1;
        for (let i = 0; i < replacements.length; i += 1) {
            const replacement = replacements[i];
            let index = nextIndices[i];
            if (index === -1)
                continue;
            if (index === -2 || index < offset) {
                const view = replacement.percentInsensitive ? normalizedValue : value;
                index = view.indexOf(replacement.searchText, offset);
                nextIndices[i] = index;
            }
            if (index >= 0 &&
                (next === undefined ||
                    index < nextIndex ||
                    (index === nextIndex && replacement.text.length > next.text.length))) {
                next = replacement;
                nextIndex = index;
            }
        }
        if (next === undefined)
            break;
        parts.push(value.slice(offset, nextIndex), next.marker);
        offset = nextIndex + next.text.length;
    }
    if (parts.length === 0)
        return { output: value, replaced: false };
    parts.push(value.slice(offset));
    return { output: parts.join(""), replaced: true };
};
const secretNeedles = (replacements) => replacements.map((pattern) => ({
    id: pattern.id,
    needle: Buffer.from(pattern.searchText),
    percentInsensitive: pattern.percentInsensitive,
    marker: Buffer.from(pattern.marker),
}));
/** Resolved secret values kept only for one in-memory scenario session. */
export class BrowserScenarioSecrets {
    values;
    plansSensitiveValues;
    urlPatterns = [];
    textPatterns = [];
    urlReplacements = [];
    textReplacements = [];
    textNeedles = [];
    redactionCostPerCharacter = 8;
    declaredIds;
    declaredValues;
    responseValues = new Set();
    responseFacts;
    /** Pixel privacy is established before the scenario can render a future marked response. */
    withholdsScreenshots() {
        return this.plansSensitiveValues || this.textPatterns.length > 0;
    }
    /** Explicit response facts, independent of source readiness and subsequent-only page credentials. */
    hasLearnedResponseSecrets() {
        return this.responseValues.size > 0;
    }
    constructor(values, plansSensitiveValues) {
        this.values = values;
        this.plansSensitiveValues = plansSensitiveValues;
        this.declaredIds = new Set(values.keys());
        this.declaredValues = new Set(values.values());
        this.compile();
    }
    compile() {
        const values = this.values;
        this.urlPatterns = declaredPatterns(values, "url");
        this.textPatterns = declaredPatterns(values, "text");
        this.urlReplacements = secretReplacements(values, "url", this.urlPatterns);
        this.textReplacements = secretReplacements(values, "text", this.textPatterns);
        this.textNeedles = secretNeedles(this.textReplacements).sort((left, right) => right.needle.length - left.needle.length ||
            (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
        this.redactionCostPerCharacter = this.costOf(this.textReplacements, this.urlReplacements);
        this.responseFacts = undefined;
    }
    costOf(text, url) {
        let cost = 8;
        for (const replacements of [text, url])
            for (const replacement of replacements)
                cost = Math.max(cost, 8 +
                    (Buffer.byteLength(replacement.marker) * 8 + 128) /
                        replacement.text.length);
        return cost;
    }
    /** Borrow compiled pattern/byte owners; invalidate on admission or scope promotion, not per event. */
    responseRedactions() {
        if (this.responseFacts !== undefined)
            return this.responseFacts;
        const eligible = ({ id }) => this.declaredIds.has(id) ||
            this.responseValues.has(this.values.get(id) ?? "");
        const text = this.textReplacements.filter(eligible), url = this.urlReplacements.filter(eligible);
        return (this.responseFacts = {
            text,
            url,
            needles: this.textNeedles.filter(eligible),
            costPerCharacter: this.costOf(text, url),
        });
    }
    markResponseValue(value) {
        for (const candidate of normalizedSecretValues(value))
            if (candidate.length > 0 && !this.declaredValues.has(candidate))
                this.responseValues.add(candidate);
        this.responseFacts = undefined;
    }
    /**
     * Redact a value a request step read from the page, such as a CSRF cookie
     * or a stored bearer token, from everything recorded after it, as a
     * declared secret is. The label names it in redaction markers; a value
     * already redacted keeps its first marker, and a value shorter than
     * {@link MIN_REDACTED_PAGE_VALUE_LENGTH} is not redacted.
     */
    admitPageValue(label, value) {
        this.retainValues(label, this.valuesToAdmit(value, MIN_REDACTED_PAGE_VALUE_LENGTH));
    }
    /** Build only bounded Basic text; all distinct encoded spellings share the saved-value budget. */
    basicCredential(label, username, password) {
        const bytes = Buffer.byteLength(username) + 1 + Buffer.byteLength(password);
        const encodedCharacters = 4 * Math.ceil(bytes / 3);
        if (encodedCharacters > MAX_RETAINED_SAVED_CHARACTERS)
            throw new Error(`Basic credentials cannot be built: their encoded form exceeds ${String(MAX_RETAINED_SAVED_CHARACTERS)} characters.`);
        const input = Buffer.allocUnsafe(bytes);
        let offset = input.write(username);
        offset += input.write(":", offset);
        input.write(password, offset);
        const encoded = input.toString("base64");
        this.retainSavedRedactions(label, this.valuesToAdmit(encoded, 1), this.savedUnits, "Basic credentials");
        return encoded;
    }
    /** Fetch trims surrounding header whitespace; both source and sent spellings remain owned here. */
    valuesToAdmit(value, shortest) {
        const held = new Set(this.values.values());
        return normalizedSecretValues(value).filter((candidate) => candidate.length >= shortest && !held.has(candidate));
    }
    retainValues(label, values) {
        if (values.length === 0)
            return;
        for (const value of values) {
            let id = `page:${label}`;
            for (let suffix = 2; this.values.has(id); suffix += 1)
                id = `page:${label}~${String(suffix)}`;
            this.values.set(id, value);
        }
        this.compile();
    }
    static resolve(scenario, environment) {
        const values = new Map();
        for (const [index, declaration] of scenario.secrets.entries()) {
            const value = environment[declaration.environment_variable];
            if (!Object.hasOwn(environment, declaration.environment_variable) ||
                typeof value !== "string")
                return err(new AnalysisInputError("capture_browser_scenario", {
                    userMessage: `Set environment variable ${declaration.environment_variable} for browser scenario secret ${declaration.secret_id} in the environment that starts REA, then retry.`,
                }, [
                    {
                        path: ["secrets", index, "environment_variable"],
                        reason: "missing_argument",
                        message: `Environment variable ${declaration.environment_variable} is not set for declared secret ${declaration.secret_id}.`,
                        expected: {
                            secret_id: declaration.secret_id,
                            environment_variable: declaration.environment_variable,
                        },
                    },
                ]));
            values.set(declaration.secret_id, value);
        }
        const plansSensitiveValues = scenario.actions.some((action) => action.action === "request"
            ? action.save.some((entry) => entry.secret) ||
                action.headers.some(({ value }) => value.source === "cookie" ||
                    value.source === "local_storage" ||
                    value.source === "basic_credentials")
            : (action.action === "click" || action.action === "press") &&
                (action.save_response?.save.some((entry) => entry.secret) ?? false));
        return ok(new BrowserScenarioSecrets(values, plansSensitiveValues));
    }
    /** Values steps saved from JSON responses, by name, as strings or numbers. */
    saved = new Map();
    /** Code units the current saved values keep, and those the redaction spellings of secret saves keep for the rest of the scenario. */
    savedUnits = 0;
    secretSpellingUnits = 0;
    /** Policies are attached before dispatch to the browser's exact request identity. */
    responseSecrets = new WeakMap();
    readyResponses = new WeakSet();
    responseSecretsReady(request) {
        return this.readyResponses.has(request);
    }
    markResponseSecretsReady(request) {
        this.readyResponses.add(request);
    }
    responseProtector(stepId, entries) {
        const sensitive = entries.filter((entry) => entry.secret);
        if (sensitive.length === 0)
            return undefined;
        const policy = { stepId, entries: sensitive };
        return (request) => {
            this.responseSecrets.set(request, policy);
        };
    }
    hasResponseProtection(request) {
        return this.responseSecrets.has(request);
    }
    /** Redact the selected source fields before network Evidence can retain the body. */
    admitResponseSecrets(request, body, retention) {
        const source = this.responseSecrets.get(request);
        if (source === undefined)
            return body;
        const selected = readResponseValues(body, source.entries, "ignore");
        if (!selected.ok)
            throw new Error(`Step ${source.stepId}: ${selected.error.message}`);
        for (const { entry, value } of selected.value.values) {
            const additions = this.valuesToAdmit(String(value), 1);
            this.retainSavedRedactions(`${source.stepId}.${entry.name}`, additions, this.savedUnits, entry.name);
            this.markResponseValue(String(value));
        }
        if (selected.value.values.length === source.entries.length)
            this.markResponseSecretsReady(request);
        if (retention === undefined)
            return body;
        const redacted = redactResponseSource(selected.value.text, selected.value.values, (value) => this.redact(value), retention.maxBytes, retention.maxAllocationBytes);
        if (!redacted.ok)
            throw new Error(redacted.error.message);
        return redacted.value.bytes ?? body;
    }
    /** Check JSON spellings only while redaction is active, including bodies of unknown type. */
    redactJsonBody(body, retention, scope = "current", mode = "json") {
        if (body.length === 0 ||
            (scope === "response"
                ? this.responseRedactions().text
                : this.textPatterns).length === 0)
            return { bytes: body, json: mode === "json" };
        let text;
        try {
            text = decodeStrictUtf8(body, "preserve");
        }
        catch (cause) {
            if (mode === "unknown")
                return { bytes: body, json: false };
            throw cause;
        }
        const redacted = redactResponseSource(text, [], (value) => this.redact(value, scope), retention.maxBytes, retention.maxAllocationBytes, mode === "unknown");
        if (!redacted.ok)
            throw new Error(redacted.error.message);
        return { bytes: redacted.value.bytes ?? body, json: redacted.value.json };
    }
    retainSavedRedactions(label, additions, savedUnits, name) {
        const available = MAX_RETAINED_SAVED_CHARACTERS - savedUnits - this.secretSpellingUnits;
        const minimum = additions.reduce((units, value) => units + leastSpellingUnits(value), 0);
        const spellings = minimum > available
            ? minimum
            : additions.reduce((units, value) => units + spellingUnits(value), 0);
        if (available < 0 || spellings > available)
            throw new Error(`${name} cannot be saved: the scenario would keep more than ${String(MAX_RETAINED_SAVED_CHARACTERS)} characters of saved values.`);
        this.secretSpellingUnits += spellings;
        this.retainValues(label, additions);
    }
    /** Keep a value a step saved from a JSON response; a secret one is redacted from everything recorded after it. Refused before it is kept when the scenario would hold more than {@link MAX_RETAINED_SAVED_CHARACTERS}. */
    save(label, name, value, secret) {
        const text = String(value);
        const replaced = this.saved.get(name);
        const savedUnits = this.savedUnits -
            (replaced === undefined ? 0 : String(replaced).length) +
            text.length;
        const available = MAX_RETAINED_SAVED_CHARACTERS - savedUnits - this.secretSpellingUnits;
        const additions = secret && available >= 0 ? this.valuesToAdmit(text, 1) : [];
        this.retainSavedRedactions(label, additions, savedUnits, name);
        if (secret)
            this.markResponseValue(text);
        this.saved.set(name, value);
        this.savedUnits = savedUnits;
    }
    /** A saved value with the JSON type it was saved with. */
    savedValue(name) {
        const value = this.saved.get(name);
        if (value === undefined)
            throw new Error(`No earlier step saved ${name}`);
        return value;
    }
    value(source) {
        if (source.source === "literal")
            return source.value;
        if (source.source === "saved")
            return String(this.savedValue(source.name));
        const value = this.values.get(source.secret_id);
        if (value === undefined)
            throw new Error("Validated browser secret was not resolved");
        return value;
    }
    url(destination) {
        const url = new URL(destination.url);
        if (destination.query.length > 0) {
            const query = destination.query.map(({ name, value }) => [name, this.value(value)]);
            const entries = [...url.searchParams, ...query];
            // Appending form entries reserializes the literal query too; fragments remain unchanged.
            const queryStart = url.href.indexOf("?");
            const hashStart = url.href.indexOf("#");
            const existingQueryLength = queryStart >= 0 && (hashStart < 0 || queryStart < hashStart)
                ? (hashStart < 0 ? url.href.length : hashStart) - queryStart
                : 0;
            const budget = scenarioSerializationAllowance() -
                (url.href.length - existingQueryLength) -
                1;
            if (scenarioQueryLength(entries, budget, "form") > budget)
                throw new Error("Expanded scenario URL exceeds the current heap/string serialization allowance; reduce repeated values or raise the parent Node heap and restart.");
            for (const [name, value] of query)
                url.searchParams.append(name, value);
        }
        return url.href;
    }
    /** Conservative preflight for output expansion and per-match part arrays.
     * Callers measuring untrusted observations must reserve this cost before
     * invoking redaction. A one-byte secret can otherwise expand every byte.
     */
    redactionAllocationCost(length, scope = "current") {
        return Math.ceil(length *
            (scope === "response"
                ? this.responseRedactions().costPerCharacter
                : this.redactionCostPerCharacter));
    }
    redactFailure(error) {
        if (this.textPatterns.length === 0)
            return error;
        return redactSensitiveFailure(error, (value) => this.redact(value));
    }
    redact(value, scope = "current") {
        const replacements = scope === "response"
            ? this.responseRedactions().text
            : this.textReplacements;
        const patterns = scope === "response" ? replacements : this.textPatterns;
        if (patterns.length === 0)
            return value;
        const { output, replaced } = replaceSecretLiterals(value, replacements);
        if (!replaced)
            return output;
        return containsSecretPattern(output, lowercasePercentEscapes(output), patterns)
            ? ""
            : output;
    }
    /** Replace declared UTF-8, URI/form, and JSON-escaped secret spellings. */
    redactBytes(value, scope = "current") {
        const candidates = scope === "response"
            ? this.responseRedactions().needles
            : this.textNeedles;
        if (candidates.length === 0)
            return value;
        const hasPercentPatterns = candidates.some(({ percentInsensitive }) => percentInsensitive);
        const normalizedValue = hasPercentPatterns && value.indexOf(37) >= 0
            ? normalizePercentEscapesBytes(value)
            : value;
        const indices = new Int32Array(candidates.length).fill(-2);
        const parts = [];
        let offset = 0;
        while (true) {
            let nextIndex = -1;
            let nextPos = -1;
            let nextLen = -1;
            for (let i = 0; i < candidates.length; i += 1) {
                const candidate = candidates[i];
                let pos = indices[i];
                if (pos === -2 || (pos >= 0 && pos < offset)) {
                    pos = (candidate.percentInsensitive ? normalizedValue : value).indexOf(candidate.needle, offset);
                    indices[i] = pos;
                }
                if (pos >= 0 &&
                    (nextIndex < 0 ||
                        pos < nextPos ||
                        (pos === nextPos && candidate.needle.length > nextLen))) {
                    nextIndex = i;
                    nextPos = pos;
                    nextLen = candidate.needle.length;
                }
            }
            if (nextIndex < 0)
                break;
            const next = candidates[nextIndex];
            parts.push(value.subarray(offset, nextPos), next.marker);
            offset = nextPos + nextLen;
        }
        if (parts.length === 0)
            return value;
        parts.push(value.subarray(offset));
        const redacted = Buffer.concat(parts);
        const normalizedRedacted = hasPercentPatterns && redacted.indexOf(37) >= 0
            ? normalizePercentEscapesBytes(redacted)
            : redacted;
        return containsSecretBytePattern(redacted, normalizedRedacted, candidates)
            ? Buffer.alloc(0)
            : redacted;
    }
    /** Remove only declared secret values from one URL and report that action. */
    sanitizeUrl(value, scope = "current") {
        const replacements = scope === "response"
            ? this.responseRedactions().url
            : this.urlReplacements;
        const patterns = scope === "response" ? replacements : this.urlPatterns;
        if (patterns.length === 0)
            return sanitizeBrowserUrl(value);
        const { output, replaced } = replaceSecretLiterals(value, replacements);
        if (replaced &&
            containsSecretPattern(output, lowercasePercentEscapes(output), patterns))
            return {
                url: "",
                origin: null,
                query_parameter_names: [],
                redacted: true,
            };
        const sanitized = sanitizeBrowserUrl(output);
        return {
            ...sanitized,
            redacted: sanitized.redacted || output !== value,
        };
    }
    fingerprint(value) {
        const patterns = this.textPatterns;
        if (patterns.length > 0 &&
            containsSecretPattern(value, lowercasePercentEscapes(value), patterns))
            return { value_state: "redacted-secret", value_sha256: null };
        const hash = createHash("sha256");
        // In Unicode mode this class matches unpaired units, not valid pairs.
        if (!/[\uD800-\uDFFF]/u.test(value))
            hash.update(value);
        // 0xff cannot occur in UTF-8, keeping the two preimage domains disjoint.
        else
            hash.update(Buffer.from([0xff])).update(value, "utf16le");
        return { value_state: "hashed", value_sha256: hash.digest("hex") };
    }
}
