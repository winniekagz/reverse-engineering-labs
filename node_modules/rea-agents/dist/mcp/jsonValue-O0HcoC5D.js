import { t as __esmMin } from "./rolldown-runtime-BYLsi1D2.js";
import { n as init_result, r as ok, t as err } from "./result-CRZ7cR-T.js";
import { isAbsolute, relative, sep } from "node:path";
import { z } from "zod";
import { types } from "node:util";
import { isProxy } from "node:util/types";

// dist/domain/analysisResourceLimits.js
var DEFAULT_ASAR_MAX_HEADER_BYTES, MAXIMUM_ASAR_MAX_HEADER_BYTES, DEFAULT_ASAR_MAX_LISTING_BYTES, MAXIMUM_ASAR_MAX_LISTING_BYTES, DEFAULT_GHIDRA_VALUE_FLOW_MAX_OPERATIONS, DEFAULT_GHIDRA_VALUE_FLOW_MAX_INPUTS_PER_OPERATION, DEFAULT_GHIDRA_VALUE_FLOW_MAX_EDGES, MAXIMUM_GHIDRA_VALUE_FLOW_RECORDS, MAXIMUM_GHIDRA_DECOMPILE_PAYLOAD_MIB, DEFAULT_JAVASCRIPT_MEMBER_MUTATION_ALIAS_STATES, MAXIMUM_JAVASCRIPT_MEMBER_MUTATION_ALIAS_STATES, DEFAULT_NATIVE_MATCHING_REPRESENTATION_BYTES, MAXIMUM_NATIVE_MATCHING_REPRESENTATION_BYTES, DEFAULT_GHIDRA_STARTUP_TIMEOUT_MS, DEFAULT_GHIDRA_SIGNATURE_MAX_UTF16, MAXIMUM_GHIDRA_SIGNATURE_MAX_UTF16, DEFAULT_GHIDRA_TYPE_DECLARATIONS_MAX_UTF16, MAXIMUM_GHIDRA_TYPE_DECLARATIONS_MAX_UTF16, MINIMUM_GHIDRA_C_TEXT_UTF16, MINIMUM_GHIDRA_C_PARENTHESIS_DEPTH, DEFAULT_GHIDRA_C_PARENTHESIS_DEPTH, MAXIMUM_GHIDRA_C_PARENTHESIS_DEPTH, GHIDRA_C_MAX_TYPE_DEPTH, DEFAULT_HOPPER_STARTUP_TIMEOUT_MS, DEFAULT_HOPPER_CALLER_SCAN_BUDGET_MS, MINIMUM_HOPPER_CALLER_SCAN_BUDGET_MS, MAX_NODE_TIMER_DELAY_MS, deadlineParameterLimit, TIMER_DURATION_MINIMUM_MS, timerDurationMsSchema, MAX_GHIDRA_DECOMPILE_TIMEOUT_SECONDS, DEFAULT_MCP_TOOLS_LIST_PAGE_BYTES, MINIMUM_MCP_TOOLS_LIST_PAGE_BYTES, MAXIMUM_MCP_TOOLS_LIST_PAGE_BYTES, DEFAULT_REGEX_MATCHING_DEADLINE_MS, DEFAULT_REGEX_WORKER_HEAP_REQUEST_MIB, MINIMUM_REGEX_WORKER_HEAP_REQUEST_MIB, MAXIMUM_REGEX_WORKER_HEAP_REQUEST_MIB, DEFAULT_CAPTURE_DECODER_OLD_GENERATION_MIB, CAPTURE_DECODER_SEMI_SPACE_MIB, MAXIMUM_CAPTURE_DECODER_OLD_GENERATION_MIB, DEFAULT_JADX_OPERATION_TIMEOUT_MS, DEFAULT_DEBUGGER_COMMAND_DEADLINE_MS, MINIMUM_DEBUGGER_COMMAND_DEADLINE_MS, DEFAULT_DEBUGGER_MAX_SESSIONS, MINIMUM_DEBUGGER_MAX_SESSIONS, MAXIMUM_DEBUGGER_MAX_SESSIONS, DEFAULT_DEBUGGER_MAX_PENDING_COMMANDS, MINIMUM_DEBUGGER_MAX_PENDING_COMMANDS, MAXIMUM_DEBUGGER_MAX_PENDING_COMMANDS, DEFAULT_DEBUGGER_MAX_COMMAND_OUTPUT_BYTES, NODE_MAX_STRING_LENGTH, DEBUGGER_OUTPUT_JSON_ESCAPE_CODE_UNITS, DEBUGGER_OUTPUT_EVIDENCE_ENVELOPE_CODE_UNITS, MINIMUM_DEBUGGER_MAX_COMMAND_OUTPUT_BYTES, MAXIMUM_DEBUGGER_MAX_COMMAND_OUTPUT_BYTES, DEBUGGER_CONTROL_REPLY_BYTES, DEFAULT_BRIDGE_MAX_REQUEST_BYTES, MINIMUM_BRIDGE_MAX_REQUEST_BYTES, MAXIMUM_BRIDGE_MAX_REQUEST_BYTES, DEFAULT_BRIDGE_MAX_REPLY_BYTES, MINIMUM_BRIDGE_MAX_REPLY_BYTES, MAXIMUM_BRIDGE_MAX_REPLY_BYTES, DEFAULT_JEB_MCP_TIMEOUT_MS, DEFAULT_KUNA_PROJECT_TIMEOUT_MS, DEFAULT_KUNA_FUNCTION_TIMEOUT_MS, DEFAULT_PWNTOOLS_MAX_INPUT_BYTES, MAXIMUM_PWNTOOLS_MAX_INPUT_BYTES, DEFAULT_CAPTURE_PACKET_JSON_EXPANSION_BYTES, MINIMUM_CAPTURE_PACKET_JSON_EXPANSION_BYTES, MAXIMUM_CAPTURE_PACKET_JSON_EXPANSION_BYTES, DEFAULT_WINDOWS_CHANGE_TIME_DRIFT_MS, MAXIMUM_WINDOWS_CHANGE_TIME_DRIFT_MS, DEFAULT_WINDOWS_CHANGE_TIME_SETTLE_POLL_MS, MAXIMUM_WINDOWS_CHANGE_TIME_SETTLE_POLL_MS, DEFAULT_WINDOWS_CHANGE_TIME_SETTLE_MAX_POLLS, MAXIMUM_WINDOWS_CHANGE_TIME_SETTLE_MAX_POLLS, DEFAULT_ZSTD_MAX_FRAMES, MINIMUM_ZSTD_MAX_FRAMES, MAXIMUM_ZSTD_MAX_FRAMES, DEFAULT_AGENT_RESULT_BUDGET_BYTES, MINIMUM_AGENT_RESULT_BUDGET_BYTES, MAXIMUM_AGENT_RESULT_BUDGET_BYTES, DEFAULT_BROWSER_TIMELINE_RETAINED_BYTES, MINIMUM_BROWSER_TIMELINE_RETAINED_BYTES, MAXIMUM_BROWSER_TIMELINE_RETAINED_BYTES, DEFAULT_CLI_RETAINED_EVIDENCE_BYTES, MINIMUM_CLI_RETAINED_EVIDENCE_BYTES, MAXIMUM_CLI_RETAINED_EVIDENCE_BYTES, CLI_RETAINED_EVIDENCE_MAX_AGE_MS;
function init_analysisResourceLimits() {
	return (init_analysisResourceLimits = __esmMin((() => {
		DEFAULT_ASAR_MAX_HEADER_BYTES = 16 * 1024 * 1024;
		MAXIMUM_ASAR_MAX_HEADER_BYTES = 256 * 1024 * 1024;
		DEFAULT_ASAR_MAX_LISTING_BYTES = 64 * 1024 * 1024;
		MAXIMUM_ASAR_MAX_LISTING_BYTES = Number.MAX_SAFE_INTEGER;
		DEFAULT_GHIDRA_VALUE_FLOW_MAX_OPERATIONS = 3e3;
		DEFAULT_GHIDRA_VALUE_FLOW_MAX_INPUTS_PER_OPERATION = 64;
		DEFAULT_GHIDRA_VALUE_FLOW_MAX_EDGES = 12e3;
		MAXIMUM_GHIDRA_VALUE_FLOW_RECORDS = 0x7fffffff;
		MAXIMUM_GHIDRA_DECOMPILE_PAYLOAD_MIB = 2047;
		DEFAULT_JAVASCRIPT_MEMBER_MUTATION_ALIAS_STATES = 524288;
		MAXIMUM_JAVASCRIPT_MEMBER_MUTATION_ALIAS_STATES = 8388608;
		DEFAULT_NATIVE_MATCHING_REPRESENTATION_BYTES = 96 * 1024 * 1024;
		MAXIMUM_NATIVE_MATCHING_REPRESENTATION_BYTES = 1024 * 1024 * 1024;
		DEFAULT_GHIDRA_STARTUP_TIMEOUT_MS = 33e4;
		DEFAULT_GHIDRA_SIGNATURE_MAX_UTF16 = 2048;
		MAXIMUM_GHIDRA_SIGNATURE_MAX_UTF16 = 4096;
		DEFAULT_GHIDRA_TYPE_DECLARATIONS_MAX_UTF16 = 4096;
		MAXIMUM_GHIDRA_TYPE_DECLARATIONS_MAX_UTF16 = 8192;
		MINIMUM_GHIDRA_C_TEXT_UTF16 = 16;
		MINIMUM_GHIDRA_C_PARENTHESIS_DEPTH = 1;
		DEFAULT_GHIDRA_C_PARENTHESIS_DEPTH = 8;
		MAXIMUM_GHIDRA_C_PARENTHESIS_DEPTH = 12;
		GHIDRA_C_MAX_TYPE_DEPTH = 256;
		DEFAULT_HOPPER_STARTUP_TIMEOUT_MS = 12e4;
		DEFAULT_HOPPER_CALLER_SCAN_BUDGET_MS = 2e3;
		MINIMUM_HOPPER_CALLER_SCAN_BUDGET_MS = 1;
		MAX_NODE_TIMER_DELAY_MS = 0x7fffffff;
		deadlineParameterLimit = (parameter, timeoutMs, defaultMs) => ({
			control_kind: "parameter",
			parameter,
			effective_value: timeoutMs,
			unit: "ms",
			minimum: 1,
			maximum: MAX_NODE_TIMER_DELAY_MS,
			default_value: defaultMs,
			applies_at: "next_call"
		});
		TIMER_DURATION_MINIMUM_MS = 1;
		timerDurationMsSchema = z.int().min(1).max(MAX_NODE_TIMER_DELAY_MS);
		MAX_GHIDRA_DECOMPILE_TIMEOUT_SECONDS = Math.floor(MAX_NODE_TIMER_DELAY_MS / 1e3);
		DEFAULT_MCP_TOOLS_LIST_PAGE_BYTES = 917504;
		MINIMUM_MCP_TOOLS_LIST_PAGE_BYTES = 1;
		MAXIMUM_MCP_TOOLS_LIST_PAGE_BYTES = 1048576;
		DEFAULT_REGEX_MATCHING_DEADLINE_MS = 5e3;
		DEFAULT_REGEX_WORKER_HEAP_REQUEST_MIB = 128;
		MINIMUM_REGEX_WORKER_HEAP_REQUEST_MIB = 7;
		MAXIMUM_REGEX_WORKER_HEAP_REQUEST_MIB = 16384;
		DEFAULT_CAPTURE_DECODER_OLD_GENERATION_MIB = 192;
		CAPTURE_DECODER_SEMI_SPACE_MIB = 8;
		MAXIMUM_CAPTURE_DECODER_OLD_GENERATION_MIB = 16384;
		DEFAULT_JADX_OPERATION_TIMEOUT_MS = 12e4;
		DEFAULT_DEBUGGER_COMMAND_DEADLINE_MS = 12e4;
		MINIMUM_DEBUGGER_COMMAND_DEADLINE_MS = 1;
		DEFAULT_DEBUGGER_MAX_SESSIONS = 8;
		MINIMUM_DEBUGGER_MAX_SESSIONS = 1;
		MAXIMUM_DEBUGGER_MAX_SESSIONS = 64;
		DEFAULT_DEBUGGER_MAX_PENDING_COMMANDS = 16;
		MINIMUM_DEBUGGER_MAX_PENDING_COMMANDS = 1;
		MAXIMUM_DEBUGGER_MAX_PENDING_COMMANDS = 256;
		DEFAULT_DEBUGGER_MAX_COMMAND_OUTPUT_BYTES = 16 * 1024 * 1024;
		NODE_MAX_STRING_LENGTH = 536870888;
		DEBUGGER_OUTPUT_JSON_ESCAPE_CODE_UNITS = 6;
		DEBUGGER_OUTPUT_EVIDENCE_ENVELOPE_CODE_UNITS = 1024 * 1024;
		MINIMUM_DEBUGGER_MAX_COMMAND_OUTPUT_BYTES = 1;
		MAXIMUM_DEBUGGER_MAX_COMMAND_OUTPUT_BYTES = Math.floor((NODE_MAX_STRING_LENGTH - DEBUGGER_OUTPUT_EVIDENCE_ENVELOPE_CODE_UNITS) / DEBUGGER_OUTPUT_JSON_ESCAPE_CODE_UNITS);
		DEBUGGER_CONTROL_REPLY_BYTES = 16 * 1024 * 1024;
		DEFAULT_BRIDGE_MAX_REQUEST_BYTES = 16 * 1024 * 1024;
		MINIMUM_BRIDGE_MAX_REQUEST_BYTES = 7464;
		MAXIMUM_BRIDGE_MAX_REQUEST_BYTES = 536870888 - 1;
		DEFAULT_BRIDGE_MAX_REPLY_BYTES = 256 * 1024 * 1024;
		MINIMUM_BRIDGE_MAX_REPLY_BYTES = 1024 * 1024;
		MAXIMUM_BRIDGE_MAX_REPLY_BYTES = NODE_MAX_STRING_LENGTH;
		DEFAULT_JEB_MCP_TIMEOUT_MS = 6e4;
		DEFAULT_KUNA_PROJECT_TIMEOUT_MS = 30 * 60 * 1e3;
		DEFAULT_KUNA_FUNCTION_TIMEOUT_MS = 12e4;
		DEFAULT_PWNTOOLS_MAX_INPUT_BYTES = 32 * 1024 * 1024;
		MAXIMUM_PWNTOOLS_MAX_INPUT_BYTES = 1024 * 1024 * 1024;
		DEFAULT_CAPTURE_PACKET_JSON_EXPANSION_BYTES = 128 * 1024 ** 3;
		MINIMUM_CAPTURE_PACKET_JSON_EXPANSION_BYTES = 1024 * 1024;
		MAXIMUM_CAPTURE_PACKET_JSON_EXPANSION_BYTES = 128 * 1024 ** 3;
		DEFAULT_WINDOWS_CHANGE_TIME_DRIFT_MS = 2e3;
		MAXIMUM_WINDOWS_CHANGE_TIME_DRIFT_MS = 6e4;
		DEFAULT_WINDOWS_CHANGE_TIME_SETTLE_POLL_MS = 25;
		MAXIMUM_WINDOWS_CHANGE_TIME_SETTLE_POLL_MS = 1e3;
		DEFAULT_WINDOWS_CHANGE_TIME_SETTLE_MAX_POLLS = 40;
		MAXIMUM_WINDOWS_CHANGE_TIME_SETTLE_MAX_POLLS = 1e3;
		DEFAULT_ZSTD_MAX_FRAMES = 4096;
		MINIMUM_ZSTD_MAX_FRAMES = 1;
		MAXIMUM_ZSTD_MAX_FRAMES = 65536;
		DEFAULT_AGENT_RESULT_BUDGET_BYTES = 32768;
		MINIMUM_AGENT_RESULT_BUDGET_BYTES = 4096;
		MAXIMUM_AGENT_RESULT_BUDGET_BYTES = 10 * 1024 * 1024;
		DEFAULT_BROWSER_TIMELINE_RETAINED_BYTES = 8 * 1024 * 1024;
		MINIMUM_BROWSER_TIMELINE_RETAINED_BYTES = 1;
		MAXIMUM_BROWSER_TIMELINE_RETAINED_BYTES = Number.MAX_SAFE_INTEGER;
		DEFAULT_CLI_RETAINED_EVIDENCE_BYTES = 256 * 1024 * 1024;
		MINIMUM_CLI_RETAINED_EVIDENCE_BYTES = 0;
		MAXIMUM_CLI_RETAINED_EVIDENCE_BYTES = 64 * 1024 * 1024 * 1024;
		CLI_RETAINED_EVIDENCE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1e3;
	})))();
}

// dist/domain/coverage.js
var coverageStatusSchema, knownCoverageStatusSchema, completeOrUnknownCoverageSchema, joinCoverageStatus;
function init_coverage() {
	return (init_coverage = __esmMin((() => {
		coverageStatusSchema = z.enum([
			"complete",
			"partial",
			"unknown"
		]);
		knownCoverageStatusSchema = coverageStatusSchema.exclude(["unknown"]);
		completeOrUnknownCoverageSchema = coverageStatusSchema.exclude(["partial"]);
		joinCoverageStatus = (parts) => parts.includes("unknown") ? "unknown" : parts.includes("partial") ? "partial" : "complete";
	})))();
}

// dist/domain/schemaAnnotations.js
var annotations, schemaAnnotations, presentRootDiscriminator, presentCompleteObservation, annotatePatternDeclaration, presentObjectRoot;
function init_schemaAnnotations() {
	return (init_schemaAnnotations = __esmMin((() => {
		annotations = z.registry();
		schemaAnnotations = (schema) => annotations.get(schema);
		presentRootDiscriminator = (schema, discriminator) => {
			annotations.add(schema, {
				...annotations.get(schema),
				rootDiscriminator: discriminator
			});
			return schema;
		};
		presentCompleteObservation = (schema) => {
			const annotated = schema.clone();
			annotations.add(annotated, { completeObservation: true });
			return annotated;
		};
		annotatePatternDeclaration = (schema, relation) => {
			annotations.add(schema, {
				...annotations.get(schema),
				patternDeclaration: relation
			});
			return schema;
		};
		presentObjectRoot = (schema) => {
			annotations.add(schema, {
				...annotations.get(schema),
				objectRoot: true
			});
			return schema;
		};
	})))();
}

// dist/domain/schemaConstraints.js
var distinctItems, excludedValues, maxCodePoints, declarePresence, requirePresence, declaredPattern, declaredTokenPattern, declaredByPatterns, jsonDocumentText;
function init_schemaConstraints() {
	return (init_schemaConstraints = __esmMin((() => {
		init_schemaAnnotations();
		distinctItems = (schema, message) => schema.refine((items) => new Set(items).size === items.length, { message }).meta({ uniqueItems: true });
		excludedValues = (schema, values, message) => schema.refine((value) => !values.includes(value), { message }).meta({ not: { enum: [...values] } });
		maxCodePoints = (schema, maximum, message) => schema.refine((value) => {
			const characters = value[Symbol.iterator]();
			for (let count = 0; count <= maximum; count += 1) if (characters.next().done) return true;
			return false;
		}, {
			message,
			abort: true
		}).meta({ maxLength: maximum });
		declarePresence = (rules) => {
			const dependentRequired = {};
			const conditionals = [];
			for (const rule of rules) {
				if (rule.equals === undefined && rule.requiresValue === undefined) {
					(dependentRequired[rule.when] ??= []).push(rule.requires);
					continue;
				}
				conditionals.push({
					if: {
						...rule.equals === undefined ? {} : { properties: { [rule.when]: { const: rule.equals } } },
						required: [rule.when]
					},
					then: {
						required: [rule.requires],
						...rule.requiresValue === undefined ? {} : { properties: { [rule.requires]: { const: rule.requiresValue } } }
					}
				});
			}
			return {
				...Object.keys(dependentRequired).length === 0 ? {} : { dependentRequired },
				...conditionals.length === 1 ? conditionals[0] : conditionals.length > 1 ? { allOf: conditionals } : {}
			};
		};
		requirePresence = (schema, rules) => schema.superRefine((parsed, context) => {
			const value = parsed;
			for (const rule of rules) {
				const trigger = value[rule.when];
				if (trigger === undefined || rule.equals !== undefined && trigger !== rule.equals || (rule.requiresValue === undefined ? value[rule.requires] !== undefined : value[rule.requires] === rule.requiresValue)) continue;
				context.addIssue({
					code: "custom",
					path: [rule.path ?? rule.when],
					message: rule.message
				});
			}
		}).meta(declarePresence(rules));
		declaredPattern = (expression) => {
			if (expression.flags !== "" && expression.flags !== "u") throw new TypeError(`Pattern /${expression.source}/${expression.flags} has flags JSON Schema cannot declare`);
			return expression.source;
		};
		declaredTokenPattern = (schema, pattern) => schema.meta({ pattern: declaredPattern(pattern) });
		declaredByPatterns = (schema, predicate, declaration, check) => {
			const allOf = [...(declaration.matches ?? []).map((expression) => ({ pattern: declaredPattern(expression) })), ...(declaration.excludes ?? []).map((expression) => ({ not: { pattern: declaredPattern(expression) } }))];
			if (allOf.length === 0) throw new TypeError("A pattern declaration needs at least one pattern");
			return annotatePatternDeclaration(schema.refine(predicate, check).meta({ allOf }), declaration.relation);
		};
		jsonDocumentText = (schema, contentSchema) => schema.meta({
			contentMediaType: "application/json",
			...contentSchema === undefined ? {} : { contentSchema }
		});
	})))();
}

// dist/domain/stringPatterns.js
var IDENTIFIER_PATTERN, STABLE_IDENTIFIER_PATTERN, BASE64_QUARTET_LENGTH_PATTERN, INVALID_BASE64_CHARACTER_PATTERN, INVALID_BASE64_PADDING_PATTERN, INVALID_CANONICAL_BASE64_PAD_BITS_PATTERN, UNPAIRED_SURROGATE_PATTERN, rejectUnpairedSurrogates, isPaddedBase64, isCanonicalBase64, canonicalBase64Schema;
function init_stringPatterns() {
	return (init_stringPatterns = __esmMin((() => {
		init_schemaConstraints();
		IDENTIFIER_PATTERN = /^[A-Za-z][A-Za-z0-9._\x2d]*$/u;
		STABLE_IDENTIFIER_PATTERN = /^[A-Za-z][A-Za-z0-9._:\x2f\x2d]*$/u;
		BASE64_QUARTET_LENGTH_PATTERN = /^(?:....)*$/;
		INVALID_BASE64_CHARACTER_PATTERN = /[^A-Za-z0-9+\x2f=]/;
		INVALID_BASE64_PADDING_PATTERN = /(?:=[^=]|===)/;
		INVALID_CANONICAL_BASE64_PAD_BITS_PATTERN = /(?:[^AQgw]==$|[BCDFGHJKLNOPRSTVWXZabdefhijlmnpqrtuvxyz1235679+\x2f]=$)/;
		UNPAIRED_SURROGATE_PATTERN = /[\uD800-\uDFFF]/u;
		rejectUnpairedSurrogates = (schema, message) => schema.superRefine((value, context) => {
			if (UNPAIRED_SURROGATE_PATTERN.test(value)) context.addIssue({
				code: "invalid_format",
				format: "regex",
				message,
				input: value
			});
		});
		isPaddedBase64 = (value) => value.length % 4 === 0 && !INVALID_BASE64_CHARACTER_PATTERN.test(value) && !INVALID_BASE64_PADDING_PATTERN.test(value);
		isCanonicalBase64 = (value) => isPaddedBase64(value) && !INVALID_CANONICAL_BASE64_PAD_BITS_PATTERN.test(value);
		canonicalBase64Schema = declaredByPatterns(z.string(), isCanonicalBase64, {
			matches: [BASE64_QUARTET_LENGTH_PATTERN],
			excludes: [
				INVALID_BASE64_CHARACTER_PATTERN,
				INVALID_BASE64_PADDING_PATTERN,
				INVALID_CANONICAL_BASE64_PAD_BITS_PATTERN
			],
			relation: "exact"
		}, {
			message: "Expected canonical padded base64",
			abort: true
		});
	})))();
}

// dist/domain/localPath.js
var nulFreeStringSchema, localPathStringSchema, windowsAbsolutePathPattern, absoluteLocalPathStringSchema, isPathWithinRoot;
function init_localPath() {
	return (init_localPath = __esmMin((() => {
		init_stringPatterns();
		nulFreeStringSchema = z.string().regex(/^[^\x00]*$/u, "Local filesystem paths cannot contain NUL");
		localPathStringSchema = rejectUnpairedSurrogates(nulFreeStringSchema.min(1), "Local filesystem paths must contain well-formed Unicode");
		windowsAbsolutePathPattern = /^(?:[\x5C\x2F]|[A-Za-z]:[\x5C\x2F])/u;
		absoluteLocalPathStringSchema = localPathStringSchema.regex(windowsAbsolutePathPattern, {
			message: "must be an absolute local filesystem path",
			abort: true
		}).superRefine((value, context) => {
			if (!isAbsolute(value)) context.addIssue({
				code: "invalid_format",
				format: "regex",
				message: "must be an absolute local filesystem path",
				input: value
			});
		});
		isPathWithinRoot = (root, path) => {
			const value = relative(root, path);
			return value === "" || value !== ".." && !value.startsWith(`..${sep}`) && !isAbsolute(value);
		};
	})))();
}

// dist/domain/parseFailure.js
var reportedParseLimit, ParseFailureError, failureWith, unrecognizedInput, malformedInput, truncatedInput, unsupportedInput, decodeLimit, HOST_CAPACITY_MESSAGES, HOST_CAPACITY_CODES, hostRangeErrorKind, isHostLimitFailure, parseFailureFromCause, captureParseFailure;
function init_parseFailure() {
	return (init_parseFailure = __esmMin((() => {
		init_result();
		reportedParseLimit = ({ name, maximum, required }) => ({
			boundary: name,
			maximum,
			...required === undefined ? {} : { required: typeof required === "bigint" ? String(required) : required }
		});
		ParseFailureError = class extends Error {
			failure;
			_tag = "ParseFailureError";
			constructor(failure, options) {
				super(failure.detail, options);
				this.failure = failure;
				this.name = "ParseFailureError";
			}
			get kind() {
				return this.failure.kind;
			}
		};
		failureWith = (failure, cause) => new ParseFailureError(failure, cause === undefined ? undefined : { cause });
		unrecognizedInput = (format, detail, { cause, ...at } = {}) => failureWith({
			kind: "unrecognized",
			format,
			detail,
			...at
		}, cause);
		malformedInput = (format, detail, { cause, ...at } = {}) => failureWith({
			kind: "malformed",
			format,
			detail,
			...at
		}, cause);
		truncatedInput = (format, detail, { cause, extent, ...at } = {}) => failureWith({
			kind: "truncated",
			format,
			detail,
			...at,
			...extent === undefined ? {} : { extent }
		}, cause);
		unsupportedInput = (format, detail, { cause, undecodedContent = false, ...at } = {}) => failureWith({
			kind: "unsupported",
			format,
			detail,
			...at,
			undecodedContent
		}, cause);
		decodeLimit = (format, detail, limit, { cause, ...at } = {}) => failureWith({
			kind: "limit",
			format,
			detail,
			...at,
			limit
		}, cause);
		HOST_CAPACITY_MESSAGES = new Set([
			"Invalid string length",
			"Array buffer allocation failed",
			"Invalid array length"
		]);
		HOST_CAPACITY_CODES = new Set(["ERR_STRING_TOO_LONG", "ERR_BUFFER_TOO_LARGE"]);
		hostRangeErrorKind = (cause) => {
			if (!(cause instanceof Error)) return undefined;
			const code = "code" in cause ? String(cause.code) : undefined;
			if (code !== undefined && HOST_CAPACITY_CODES.has(code)) return "host-capacity";
			if (!(cause instanceof RangeError)) return undefined;
			if (cause.message === "Maximum call stack size exceeded") return "stack-overflow";
			if (HOST_CAPACITY_MESSAGES.has(cause.message) || cause.message.startsWith("Invalid typed array length")) return "host-capacity";
			return undefined;
		};
		isHostLimitFailure = (cause) => {
			const kind = hostRangeErrorKind(cause);
			return kind === "stack-overflow" || kind === "host-capacity";
		};
		parseFailureFromCause = (cause) => {
			if (cause instanceof ParseFailureError) return cause;
			return undefined;
		};
		captureParseFailure = (read) => {
			try {
				return ok(read());
			} catch (cause) {
				const failure = parseFailureFromCause(cause);
				if (failure === undefined) throw cause;
				return err(failure);
			}
		};
	})))();
}

// dist/kernel/isRecord.js
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function init_isRecord() {
	return (init_isRecord = __esmMin((() => {})))();
}

// dist/domain/immutableJson.js
/**
* Seal exclusively owned JSON in bounded steps, authenticating only completion.
* Abandonment or failure can leave the provisional input partly frozen.
*/
function* freezeOwnedJsonSnapshotSteps(value) {
	const pending = [{
		value,
		exiting: false
	}];
	const visited = new Set();
	const ancestors = new Set();
	let examined = 0;
	try {
		while (pending.length > 0) {
			if (examined++ === 4096) {
				examined = 0;
				yield;
			}
			const entry = pending.pop();
			if (entry === undefined) break;
			const item = entry.value;
			if (entry.exiting && typeof item === "object" && item !== null) {
				ancestors.delete(item);
				visited.add(item);
				continue;
			}
			if (isImmutableJsonSnapshot(item)) continue;
			if (typeof item !== "object" || item === null) throw new TypeError("Immutable JSON snapshots require JSON values");
			if (ancestors.has(item)) throw new TypeError("Immutable JSON snapshots cannot contain circular references");
			if (visited.has(item)) continue;
			ancestors.add(item);
			pending.push({
				value: item,
				exiting: true
			});
			pushSnapshotChildren(item, pending);
			Object.freeze(item);
		}
		if (typeof value === "object" && value !== null) immutableSnapshots.add(value);
		return value;
	} finally {
		pending.length = 0;
		visited.clear();
		ancestors.clear();
	}
}
var immutableSnapshots, isImmutableJsonSnapshot, isArrayIndex, immutableJsonSnapshotMember, canBorrowParsedJsonSnapshot, freezeJsonSnapshot, freezeOwnedJsonTreeSnapshot, pushSnapshotChildren;
function init_immutableJson() {
	return (init_immutableJson = __esmMin((() => {
		immutableSnapshots = new WeakSet();
		isImmutableJsonSnapshot = (value) => value === null || typeof value === "string" || typeof value === "boolean" || typeof value === "number" && Number.isFinite(value) || typeof value === "object" && immutableSnapshots.has(value);
		isArrayIndex = (key, length) => {
			const index = Number(key);
			return Number.isInteger(index) && index >= 0 && index < length && String(index) === key;
		};
		immutableJsonSnapshotMember = (snapshot, key) => {
			if (typeof snapshot !== "object" || snapshot === null || !immutableSnapshots.has(snapshot)) return undefined;
			const descriptor = Object.getOwnPropertyDescriptor(snapshot, key);
			if (descriptor === undefined || !Object.hasOwn(descriptor, "value")) return undefined;
			if (!descriptor.enumerable || Array.isArray(snapshot) && !isArrayIndex(key, snapshot.length)) return undefined;
			const member = descriptor.value;
			if (typeof member === "object" && member !== null) immutableSnapshots.add(member);
			return member;
		};
		canBorrowParsedJsonSnapshot = (source, parsed) => {
			if (!isImmutableJsonSnapshot(source)) return false;
			if (Object.is(source, parsed)) return true;
			const pending = [source, parsed];
			const compared = new Map();
			const sources = new Map();
			while (pending.length > 0) {
				const right = pending.pop();
				const left = pending.pop();
				if (typeof left !== "object" || left === null || typeof right !== "object" || right === null) {
					if (!Object.is(left, right)) return false;
					continue;
				}
				if (isProxy(right) || Object.getPrototypeOf(left) !== Object.getPrototypeOf(right)) return false;
				const previous = compared.get(left);
				if (previous !== undefined) {
					if (previous !== right) return false;
					continue;
				}
				if (sources.has(right)) return false;
				compared.set(left, right);
				sources.set(right, left);
				const keys = Reflect.ownKeys(left);
				if (keys.length !== Reflect.ownKeys(right).length) return false;
				for (const key of keys) {
					if (typeof key !== "string") return false;
					const a = Object.getOwnPropertyDescriptor(left, key);
					const b = Object.getOwnPropertyDescriptor(right, key);
					if (a === undefined || b === undefined || !Object.hasOwn(a, "value") || !Object.hasOwn(b, "value") || a.enumerable !== b.enumerable) return false;
					pending.push(a.value, b.value);
				}
			}
			return true;
		};
		freezeJsonSnapshot = (value) => {
			const pending = [{
				value,
				exiting: false
			}];
			const visited = new Set();
			const ancestors = new Set();
			const objects = [];
			while (pending.length > 0) {
				const entry = pending.pop();
				if (entry === undefined) break;
				const item = entry.value;
				if (entry.exiting && typeof item === "object" && item !== null) {
					ancestors.delete(item);
					visited.add(item);
					objects.push(item);
					continue;
				}
				if (isImmutableJsonSnapshot(item)) continue;
				if (typeof item !== "object" || item === null) throw new TypeError("Immutable JSON snapshots require JSON values");
				if (ancestors.has(item)) throw new TypeError("Immutable JSON snapshots cannot contain circular references");
				if (visited.has(item)) continue;
				ancestors.add(item);
				pending.push({
					value: item,
					exiting: true
				});
				pushSnapshotChildren(item, pending);
			}
			for (const item of objects) Object.freeze(item);
			if (typeof value === "object" && value !== null) immutableSnapshots.add(value);
			return value;
		};
		freezeOwnedJsonTreeSnapshot = (value) => {
			const frames = [];
			const ancestors = new Set();
			const completed = new WeakSet();
			const enter = (item) => {
				if (isImmutableJsonSnapshot(item)) return;
				if (typeof item === "object" && item !== null && completed.has(item)) return;
				if (typeof item !== "object" || item === null) throw new TypeError("Immutable JSON snapshots require JSON values");
				if (isProxy(item)) throw new TypeError("Immutable JSON snapshots cannot contain proxies");
				if (ancestors.has(item)) throw new TypeError("Immutable JSON snapshots cannot contain circular references");
				const isArray = Array.isArray(item);
				const prototype = Object.getPrototypeOf(item);
				if (!isArray && prototype !== Object.prototype && prototype !== null) throw new TypeError("Immutable JSON snapshots require ordinary objects");
				ancestors.add(item);
				if (isArray) frames.push({
					kind: "array",
					value: item,
					index: 0
				});
				else frames.push({
					kind: "object",
					value: item,
					keys: Object.keys(item),
					index: 0
				});
			};
			enter(value);
			while (frames.length > 0) {
				const frame = frames[frames.length - 1];
				if (frame.kind === "array") {
					if (frame.index < frame.value.length) {
						const descriptor = Object.getOwnPropertyDescriptor(frame.value, frame.index);
						if (descriptor === undefined || !Object.hasOwn(descriptor, "value")) throw new TypeError("Owned JSON trees require dense data arrays");
						frame.index += 1;
						enter(descriptor.value);
					} else {
						Object.freeze(frame.value);
						ancestors.delete(frame.value);
						completed.add(frame.value);
						frames.pop();
					}
				} else if (frame.index < frame.keys.length) {
					const key = frame.keys[frame.index];
					const descriptor = Object.getOwnPropertyDescriptor(frame.value, key);
					if (descriptor === undefined || !Object.hasOwn(descriptor, "value")) throw new TypeError("Immutable JSON snapshots cannot contain accessors");
					frame.index += 1;
					enter(descriptor.value);
				} else {
					Object.freeze(frame.value);
					ancestors.delete(frame.value);
					completed.add(frame.value);
					frames.pop();
				}
			}
			if (typeof value === "object" && value !== null) immutableSnapshots.add(value);
			return value;
		};
		pushSnapshotChildren = (item, pending) => {
			if (isProxy(item)) throw new TypeError("Immutable JSON snapshots cannot contain proxies");
			const prototype = Object.getPrototypeOf(item);
			if (!Array.isArray(item) && prototype !== Object.prototype && prototype !== null) throw new TypeError("Immutable JSON snapshots require ordinary objects");
			if (Array.isArray(item)) {
				for (let index = 0; index < item.length; index += 1) if (!Object.hasOwn(item, index)) throw new TypeError("Immutable JSON snapshots cannot contain sparse arrays");
			}
			for (const key of Object.getOwnPropertyNames(item)) {
				const descriptor = Object.getOwnPropertyDescriptor(item, key);
				if (descriptor === undefined || !Object.hasOwn(descriptor, "value")) throw new TypeError("Immutable JSON snapshots cannot contain accessors");
				const child = descriptor.value;
				pending.push({
					value: child,
					exiting: false
				});
			}
		};
	})))();
}

// dist/domain/jsonValue.js
/** Validate JSON in bounded steps; cache only authenticated immutable roots. */
function* jsonValueValidationSteps(root) {
	const immutable = typeof root === "object" && root !== null && isImmutableJsonSnapshot(root) ? root : undefined;
	if (immutable !== undefined && immutableValidation.has(immutable)) return immutableValidation.get(immutable);
	const finish = (issue) => {
		if (immutable !== undefined) immutableValidation.set(immutable, issue);
		return issue;
	};
	const pending = [];
	let value = root;
	let depth = 0;
	let inspect = true;
	let examined = 0;
	for (;;) {
		if (inspect) {
			if (examined++ === 4096) {
				examined = 0;
				yield;
			}
			if (depth > 1e3) return finish(`JSON value exceeds maximum nesting depth of ${MAX_JSON_DEPTH}. This release has no runtime override.`);
			if (typeof value === "object" && value !== null && types.isProxy(value)) return finish("JSON values cannot contain proxies");
			if (value === null || typeof value === "string" || typeof value === "boolean") {
				inspect = false;
			} else if (typeof value === "number") {
				if (!Number.isFinite(value)) return finish("JSON numbers must be finite");
				inspect = false;
			} else if (Array.isArray(value)) {
				pending.push({
					kind: "array",
					value,
					depth,
					index: 0
				});
				inspect = false;
			} else if (isRecord(value)) {
				const prototype = Object.getPrototypeOf(value);
				if (prototype !== Object.prototype && prototype !== null) return finish("JSON objects require ordinary data properties");
				for (const key of Object.getOwnPropertySymbols(value)) if (Object.getOwnPropertyDescriptor(value, key)?.enumerable === true) return finish("JSON object keys must be strings");
				pending.push({
					kind: "object",
					value,
					depth,
					keys: Object.keys(value),
					index: 0
				});
				inspect = false;
			} else return finish("Invalid JSON value");
			continue;
		}
		const frame = pending[pending.length - 1];
		if (frame === undefined) return finish(undefined);
		if (frame.kind === "array") {
			if (frame.index >= frame.value.length) {
				pending.pop();
				continue;
			}
			const index = frame.index++;
			const descriptor = Object.getOwnPropertyDescriptor(frame.value, index);
			if (descriptor === undefined || !Object.hasOwn(descriptor, "value")) return finish("JSON arrays require dense data properties without accessors");
			value = descriptor.value;
			depth = frame.depth + 1;
			inspect = true;
			continue;
		}
		if (frame.index >= frame.keys.length) {
			pending.pop();
			continue;
		}
		const key = frame.keys[frame.index++];
		const descriptor = Object.getOwnPropertyDescriptor(frame.value, key);
		if (descriptor?.enumerable !== true) continue;
		if (!Object.hasOwn(descriptor, "value")) return finish("JSON objects cannot contain accessors");
		value = descriptor.value;
		depth = frame.depth + 1;
		inspect = true;
	}
}
var MAX_JSON_DEPTH, equalJsonValues, jsonTokenUnit, countJsonValues, immutableValidation, jsonValueValidationIssue, jsonValueExceedsDepth, copyJsonValue, preserveJsonValue, detachJsonValue, validatedJsonValue, jsonValueSchema, detachedJsonValueSchema, ownedJsonValueSchema, objectValidation, objectProjection, jsonObjectSchema, detachedJsonObjectSchema, ownedJsonObjectSchema;
function init_jsonValue() {
	return (init_jsonValue = __esmMin((() => {
		init_immutableJson();
		MAX_JSON_DEPTH = 1e3;
		equalJsonValues = (left, right) => {
			if (left === right) return true;
			if (left === null || right === null || typeof left !== "object" || typeof right !== "object") return false;
			if (Array.isArray(left)) {
				if (!Array.isArray(right) || left.length !== right.length) return false;
				for (let index = 0; index < left.length; index++) if (!equalJsonValues(left[index], right[index])) return false;
				return true;
			}
			if (Array.isArray(right)) return false;
			const keys = Object.keys(left);
			if (keys.length !== Object.keys(right).length) return false;
			for (const key of keys) if (!Object.prototype.propertyIsEnumerable.call(right, key) || !equalJsonValues(left[key], right[key])) return false;
			return true;
		};
		jsonTokenUnit = (code) => code >= 48 && code <= 57 || code >= 65 && code <= 90 || code >= 97 && code <= 122 || code === 43 || code === 45 || code === 46;
		countJsonValues = (source, limit) => {
			let values = 0;
			let inString = false;
			let inToken = false;
			for (let index = 0; index < source.length; index++) {
				const code = source.charCodeAt(index);
				if (inString) {
					if (code === 92) index++;
					else if (code === 34) inString = false;
					continue;
				}
				if (jsonTokenUnit(code)) {
					if (inToken) continue;
					inToken = true;
				} else {
					inToken = false;
					if (code === 34) inString = true;
					else if (code !== 123 && code !== 91) continue;
				}
				values++;
				if (values > limit) return values;
			}
			return values;
		};
		immutableValidation = new WeakMap();
		jsonValueValidationIssue = (root) => {
			const steps = jsonValueValidationSteps(root);
			for (;;) {
				const step = steps.next();
				if (step.done) return step.value;
			}
		};
		jsonValueExceedsDepth = (root, limit) => {
			const frames = [];
			let value = root;
			let depth = 0;
			let inspect = true;
			for (;;) {
				if (inspect) {
					if (depth > limit) return true;
					if (Array.isArray(value)) {
						if (value.length > 0) frames.push({
							kind: "array",
							value,
							index: 0
						});
					} else if (isRecord(value)) {
						const keys = Object.keys(value);
						if (keys.length > 0) frames.push({
							kind: "object",
							value,
							keys,
							index: 0
						});
					}
					inspect = false;
					continue;
				}
				const frame = frames[frames.length - 1];
				if (frame === undefined) return false;
				if (frame.kind === "array") {
					if (frame.index >= frame.value.length) {
						frames.pop();
						continue;
					}
					value = frame.value[frame.index++];
					depth = frames.length;
					inspect = true;
					continue;
				}
				if (frame.index >= frame.keys.length) {
					frames.pop();
					continue;
				}
				value = frame.value[frame.keys[frame.index++]];
				depth = frames.length;
				inspect = true;
			}
		};
		copyJsonValue = (value, borrowImmutable) => {
			const immutableCandidate = value;
			if (borrowImmutable && isImmutableJsonSnapshot(immutableCandidate)) return value;
			if (Array.isArray(value)) {
				const length = value.length;
				const copy = new Array(length);
				for (let index = 0; index < length; index += 1) copy[index] = copyJsonValue(value[index], borrowImmutable);
				return copy;
			}
			if (value !== null && typeof value === "object") {
				const copy = {};
				const keys = Object.keys(value);
				for (let index = 0; index < keys.length; index += 1) {
					const key = keys[index];
					const copied = copyJsonValue(value[key], borrowImmutable);
					if (key === "__proto__") Object.defineProperty(copy, key, {
						value: copied,
						enumerable: true,
						configurable: true,
						writable: true
					});
					else copy[key] = copied;
				}
				return copy;
			}
			return value;
		};
		preserveJsonValue = (value) => copyJsonValue(value, true);
		detachJsonValue = (value) => copyJsonValue(value, false);
		validatedJsonValue = z.unknown().superRefine((value, context) => {
			const issue = jsonValueValidationIssue(value);
			if (issue !== undefined) context.addIssue({
				code: "custom",
				message: issue,
				continue: false
			});
		}).transform((value) => value);
		validatedJsonValue._zod.toJSONSchema = () => ({});
		jsonValueSchema = z.unknown().nonoptional().pipe(validatedJsonValue).transform(preserveJsonValue);
		jsonValueSchema._zod.toJSONSchema = () => ({});
		detachedJsonValueSchema = z.unknown().nonoptional().pipe(validatedJsonValue).transform(detachJsonValue);
		detachedJsonValueSchema._zod.toJSONSchema = () => ({});
		ownedJsonValueSchema = z.unknown().nonoptional().pipe(validatedJsonValue);
		ownedJsonValueSchema._zod.toJSONSchema = () => ({});
		objectValidation = z.custom(isRecord, "Expected JSON object");
		objectProjection = () => ({
			type: "object",
			additionalProperties: {}
		});
		objectValidation._zod.toJSONSchema = objectProjection;
		jsonObjectSchema = jsonValueSchema.pipe(objectValidation);
		jsonObjectSchema._zod.toJSONSchema = objectProjection;
		detachedJsonObjectSchema = detachedJsonValueSchema.pipe(objectValidation);
		detachedJsonObjectSchema._zod.toJSONSchema = objectProjection;
		ownedJsonObjectSchema = ownedJsonValueSchema.pipe(objectValidation);
		ownedJsonObjectSchema._zod.toJSONSchema = objectProjection;
	})))();
}

export { maxCodePoints as $, MAXIMUM_GHIDRA_VALUE_FLOW_RECORDS as $t, parseFailureFromCause as A, DEFAULT_JAVASCRIPT_MEMBER_MUTATION_ALIAS_STATES as At, INVALID_BASE64_CHARACTER_PATTERN as B, MAXIMUM_AGENT_RESULT_BUDGET_BYTES as Bt, ParseFailureError as C, DEFAULT_GHIDRA_STARTUP_TIMEOUT_MS as Ct, init_parseFailure as D, DEFAULT_HOPPER_CALLER_SCAN_BUDGET_MS as Dt, hostRangeErrorKind as E, DEFAULT_GHIDRA_VALUE_FLOW_MAX_OPERATIONS as Et, init_localPath as F, DEFAULT_NATIVE_MATCHING_REPRESENTATION_BYTES as Ft, init_stringPatterns as G, MAXIMUM_BROWSER_TIMELINE_RETAINED_BYTES as Gt, INVALID_CANONICAL_BASE64_PAD_BITS_PATTERN as H, MAXIMUM_ASAR_MAX_LISTING_BYTES as Ht, isPathWithinRoot as I, DEFAULT_PWNTOOLS_MAX_INPUT_BYTES as It, rejectUnpairedSurrogates as J, MAXIMUM_CLI_RETAINED_EVIDENCE_BYTES as Jt, isCanonicalBase64 as K, MAXIMUM_CAPTURE_DECODER_OLD_GENERATION_MIB as Kt, localPathStringSchema as L, DEFAULT_REGEX_MATCHING_DEADLINE_MS as Lt, truncatedInput as M, DEFAULT_KUNA_FUNCTION_TIMEOUT_MS as Mt, unsupportedInput as N, DEFAULT_KUNA_PROJECT_TIMEOUT_MS as Nt, isHostLimitFailure as O, DEFAULT_HOPPER_STARTUP_TIMEOUT_MS as Ot, absoluteLocalPathStringSchema as P, DEFAULT_MCP_TOOLS_LIST_PAGE_BYTES as Pt, init_schemaConstraints as Q, MAXIMUM_GHIDRA_TYPE_DECLARATIONS_MAX_UTF16 as Qt, nulFreeStringSchema as R, DEFAULT_WINDOWS_CHANGE_TIME_DRIFT_MS as Rt, isRecord as S, DEFAULT_GHIDRA_SIGNATURE_MAX_UTF16 as St, decodeLimit as T, DEFAULT_GHIDRA_VALUE_FLOW_MAX_EDGES as Tt, STABLE_IDENTIFIER_PATTERN as U, MAXIMUM_BRIDGE_MAX_REPLY_BYTES as Ut, INVALID_BASE64_PADDING_PATTERN as V, MAXIMUM_ASAR_MAX_HEADER_BYTES as Vt, canonicalBase64Schema as W, MAXIMUM_BRIDGE_MAX_REQUEST_BYTES as Wt, distinctItems as X, MAXIMUM_GHIDRA_DECOMPILE_PAYLOAD_MIB as Xt, declaredByPatterns as Y, MAXIMUM_DEBUGGER_MAX_COMMAND_OUTPUT_BYTES as Yt, excludedValues as Z, MAXIMUM_GHIDRA_SIGNATURE_MAX_UTF16 as Zt, freezeOwnedJsonTreeSnapshot as _, timerDurationMsSchema as _n, DEFAULT_BROWSER_TIMELINE_RETAINED_BYTES as _t, equalJsonValues as a, MAXIMUM_WINDOWS_CHANGE_TIME_DRIFT_MS as an, schemaAnnotations as at, isImmutableJsonSnapshot as b, DEFAULT_DEBUGGER_COMMAND_DEADLINE_MS as bt, jsonValueExceedsDepth as c, MAXIMUM_ZSTD_MAX_FRAMES as cn, init_coverage as ct, jsonValueValidationSteps as d, MINIMUM_AGENT_RESULT_BUDGET_BYTES as dn, DEBUGGER_CONTROL_REPLY_BYTES as dt, MAXIMUM_JAVASCRIPT_MEMBER_MUTATION_ALIAS_STATES as en, requirePresence as et, ownedJsonObjectSchema as f, MINIMUM_BRIDGE_MAX_REPLY_BYTES as fn, DEFAULT_AGENT_RESULT_BUDGET_BYTES as ft, freezeOwnedJsonSnapshotSteps as g, init_analysisResourceLimits as gn, DEFAULT_BRIDGE_MAX_REQUEST_BYTES as gt, freezeJsonSnapshot as h, deadlineParameterLimit as hn, DEFAULT_BRIDGE_MAX_REPLY_BYTES as ht, detachedJsonValueSchema as i, MAXIMUM_REGEX_WORKER_HEAP_REQUEST_MIB as in, presentRootDiscriminator as it, reportedParseLimit as j, DEFAULT_JEB_MCP_TIMEOUT_MS as jt, malformedInput as k, DEFAULT_JADX_OPERATION_TIMEOUT_MS as kt, jsonValueSchema as l, MAX_GHIDRA_DECOMPILE_TIMEOUT_SECONDS as ln, joinCoverageStatus as lt, canBorrowParsedJsonSnapshot as m, MINIMUM_CAPTURE_PACKET_JSON_EXPANSION_BYTES as mn, DEFAULT_ASAR_MAX_LISTING_BYTES as mt, countJsonValues as n, MAXIMUM_NATIVE_MATCHING_REPRESENTATION_BYTES as nn, presentCompleteObservation as nt, init_jsonValue as o, MAXIMUM_WINDOWS_CHANGE_TIME_SETTLE_MAX_POLLS as on, completeOrUnknownCoverageSchema as ot, ownedJsonValueSchema as p, MINIMUM_BRIDGE_MAX_REQUEST_BYTES as pn, DEFAULT_ASAR_MAX_HEADER_BYTES as pt, isPaddedBase64 as q, MAXIMUM_CAPTURE_PACKET_JSON_EXPANSION_BYTES as qt, detachedJsonObjectSchema as r, MAXIMUM_PWNTOOLS_MAX_INPUT_BYTES as rn, presentObjectRoot as rt, jsonObjectSchema as s, MAXIMUM_WINDOWS_CHANGE_TIME_SETTLE_POLL_MS as sn, coverageStatusSchema as st, MAX_JSON_DEPTH as t, MAXIMUM_MCP_TOOLS_LIST_PAGE_BYTES as tn, init_schemaAnnotations as tt, jsonValueValidationIssue as u, MAX_NODE_TIMER_DELAY_MS as un, knownCoverageStatusSchema as ut, immutableJsonSnapshotMember as v, DEFAULT_CAPTURE_PACKET_JSON_EXPANSION_BYTES as vt, captureParseFailure as w, DEFAULT_GHIDRA_TYPE_DECLARATIONS_MAX_UTF16 as wt, init_isRecord as x, DEFAULT_DEBUGGER_MAX_COMMAND_OUTPUT_BYTES as xt, init_immutableJson as y, DEFAULT_CLI_RETAINED_EVIDENCE_BYTES as yt, IDENTIFIER_PATTERN as z, DEFAULT_ZSTD_MAX_FRAMES as zt };