import { t as __esmMin } from "./rolldown-runtime-BYLsi1D2.js";
import { b as isImmutableJsonSnapshot, y as init_immutableJson } from "./jsonValue-O0HcoC5D.js";

// dist/domain/jsonSerialization.js
/** Encode ordinary JSON as bounded string parts without a document-sized allocation. */
function* jsonParts(value, pretty = false) {
	yield* encodeValue(value, pretty, false);
}
/** Encode validated JSON with canonical key ordering without allocating the whole document. */
function* canonicalJsonParts(value) {
	yield* encodeValue(value, false, true);
}
/** Buffer JSON parts while preserving complete UTF-16 surrogate pairs. */
function* bufferedJsonParts(parts) {
	let buffer = "";
	for (const part of parts) {
		if (buffer.length + part.length > 64 * 1024 && buffer !== "") {
			yield buffer;
			buffer = "";
		}
		buffer += part;
	}
	if (buffer !== "") yield buffer;
}
function* encodeString(value) {
	if (value.length <= 8192) {
		yield JSON.stringify(value);
		return;
	}
	yield "\"";
	for (let start = 0; start < value.length;) {
		let end = Math.min(start + 8192, value.length);
		const last = value.charCodeAt(end - 1);
		const next = value.charCodeAt(end);
		if (end < value.length && last >= 55296 && last <= 56319 && next >= 56320 && next <= 57343) end -= 1;
		yield JSON.stringify(value.slice(start, end)).slice(1, -1);
		start = end;
	}
	yield "\"";
}
/**
* Encode iteratively into bounded parts. Recursive `yield*` delegation passed
* every token through one generator frame per nesting level, which dominated
* the cost of writing large nested results.
*/
function* encodeValue(root, pretty, canonical) {
	const ancestors = new Set();
	const stack = [];
	let buffer = "";
	let pending = root;
	let hasPending = true;
	while (true) {
		if (hasPending) {
			hasPending = false;
			const text = scalarText(pending);
			if (text !== undefined) buffer += text;
			else if (typeof pending === "string") {
				if (buffer !== "") yield buffer;
				buffer = "";
				yield* encodeString(pending);
			} else {
				const frame = openContainer(pending, stack.length, ancestors, canonical);
				stack.push(frame);
				buffer += frame.array ? "[" : "{";
			}
		}
		if (buffer.length >= PART_CHARACTERS) {
			yield buffer;
			buffer = "";
		}
		const frame = stack.at(-1);
		if (frame === undefined) break;
		const hasMember = advanceMember(frame);
		if (hasMember && frame.written > 0) buffer += ",";
		if (pretty && (hasMember || frame.written > 0)) {
			if (buffer.length === PART_CHARACTERS) {
				yield buffer;
				buffer = "";
			}
			buffer += "\n";
			let spaces = 2 * (frame.depth + (hasMember ? 1 : 0));
			while (buffer.length + spaces >= PART_CHARACTERS) {
				const available = PART_CHARACTERS - buffer.length;
				yield buffer + INDENT_SPACES.slice(0, available);
				buffer = "";
				spaces -= available;
			}
			buffer += INDENT_SPACES.slice(0, spaces);
		}
		if (!hasMember) {
			buffer += frame.array ? "]" : "}";
			ancestors.delete(frame.value);
			stack.pop();
			continue;
		}
		if (frame.memberKey !== undefined) {
			const key = scalarText(frame.memberKey);
			if (key !== undefined) buffer += key;
			else {
				if (buffer !== "") yield buffer;
				buffer = "";
				yield* encodeString(frame.memberKey);
			}
			buffer += pretty ? ": " : ":";
		}
		frame.written += 1;
		pending = frame.memberItem;
		hasPending = true;
	}
	if (buffer !== "") yield buffer;
}
var jsonStringCodeUnits, jsonByteLength, jsonTextCodeUnits, validateRemainingJson, equalJsonText, isValidJsonScalar, PART_CHARACTERS, INDENT_SPACES, scalarText, openContainer, advanceMember;
function init_jsonSerialization() {
	return (init_jsonSerialization = __esmMin((() => {
		init_immutableJson();
		jsonStringCodeUnits = (value) => {
			let length = value.length + 2;
			for (let index = 0; index < value.length; index += 1) {
				const code = value.charCodeAt(index);
				if (code === 34 || code === 92) length += 1;
				else if (code < 32) length += code === 8 || code === 9 || code === 10 || code === 12 || code === 13 ? 1 : 5;
				else if (code >= 55296 && code <= 57343) {
					const next = value.charCodeAt(index + 1);
					if (code <= 56319 && next >= 56320 && next <= 57343) index += 1;
					else length += 5;
				}
			}
			return length;
		};
		jsonByteLength = (value) => {
			let bytes = 0;
			for (const part of jsonParts(value)) bytes += Buffer.byteLength(part, "utf8");
			return bytes;
		};
		jsonTextCodeUnits = (value) => {
			let length = 0;
			for (const part of jsonParts(value)) length += part.length;
			return length;
		};
		validateRemainingJson = (frames, ancestors, pending, hasPending = false) => {
			while (true) {
				if (hasPending) {
					hasPending = false;
					if (typeof pending !== "object" || pending === null) {
						if (!isValidJsonScalar(pending)) throw new TypeError("JSON output requires ordinary JSON values");
					} else {
						if (ancestors.has(pending)) throw new TypeError("JSON output contains a circular reference");
						if (!isImmutableJsonSnapshot(pending)) frames.push(openContainer(pending, frames.length, ancestors, false));
					}
				}
				const frame = frames.at(-1);
				if (frame === undefined) return;
				if (!advanceMember(frame)) {
					ancestors.delete(frame.value);
					frames.pop();
					continue;
				}
				pending = frame.memberItem;
				hasPending = true;
			}
		};
		equalJsonText = (left, right) => {
			const ancestorsLeft = new Set();
			const ancestorsRight = new Set();
			const leftFrames = [];
			const rightFrames = [];
			const finishMismatch = (pendingA, hasA = false, pendingB, hasB = false) => {
				validateRemainingJson(leftFrames, ancestorsLeft, pendingA, hasA);
				validateRemainingJson(rightFrames, ancestorsRight, pendingB, hasB);
				return false;
			};
			let pendingLeft = left;
			let pendingRight = right;
			let hasPending = true;
			while (true) {
				if (hasPending) {
					hasPending = false;
					const a = pendingLeft;
					const b = pendingRight;
					const objA = typeof a === "object" && a !== null;
					const objB = typeof b === "object" && b !== null;
					if (!objA && !objB) {
						if (!isValidJsonScalar(a) || !isValidJsonScalar(b)) throw new TypeError("JSON output requires ordinary JSON values");
						if (a !== b) return finishMismatch();
					} else if (objA && objB) {
						if (ancestorsLeft.has(a) || ancestorsRight.has(b)) throw new TypeError("JSON output contains a circular reference");
						if (!(a === b && isImmutableJsonSnapshot(a))) {
							const frameA = openContainer(a, leftFrames.length, ancestorsLeft, false);
							const frameB = openContainer(b, rightFrames.length, ancestorsRight, false);
							leftFrames.push(frameA);
							rightFrames.push(frameB);
							if (frameA.array !== frameB.array) return finishMismatch();
						}
					} else {
						return finishMismatch(a, true, b, true);
					}
				}
				const frameA = leftFrames.at(-1);
				const frameB = rightFrames.at(-1);
				if (frameA === undefined || frameB === undefined) return true;
				const hasA = advanceMember(frameA);
				const hasB = advanceMember(frameB);
				if (!hasA || !hasB) {
					if (hasA !== hasB) return finishMismatch(frameA.memberItem, hasA, frameB.memberItem, hasB);
					ancestorsLeft.delete(frameA.value);
					ancestorsRight.delete(frameB.value);
					leftFrames.pop();
					rightFrames.pop();
					continue;
				}
				if (frameA.memberKey !== frameB.memberKey) return finishMismatch(frameA.memberItem, true, frameB.memberItem, true);
				pendingLeft = frameA.memberItem;
				pendingRight = frameB.memberItem;
				hasPending = true;
			}
		};
		isValidJsonScalar = (value) => value === null || typeof value === "string" || typeof value === "boolean" || typeof value === "number" && Number.isFinite(value);
		PART_CHARACTERS = 16 * 1024;
		INDENT_SPACES = " ".repeat(PART_CHARACTERS);
		scalarText = (value) => {
			if (typeof value === "string") return value.length <= 8192 ? JSON.stringify(value) : undefined;
			if (value === null) return "null";
			if (typeof value === "boolean") return String(value);
			if (typeof value === "number" && Number.isFinite(value)) return String(value);
			return undefined;
		};
		openContainer = (value, depth, ancestors, canonical) => {
			if (typeof value !== "object" || value === null) throw new TypeError("JSON output requires ordinary JSON values");
			if (ancestors.has(value)) throw new TypeError("JSON output contains a circular reference");
			const array = Array.isArray(value);
			if (!array && Object.prototype.toString.call(value) !== "[object Object]") throw new TypeError("JSON output requires ordinary JSON objects");
			ancestors.add(value);
			const keys = array ? undefined : Object.keys(value);
			if (canonical) keys?.sort();
			const count = array ? value.length : keys?.length ?? 0;
			return {
				value,
				array,
				keys,
				count,
				depth,
				index: 0,
				written: 0,
				memberKey: undefined,
				memberItem: undefined
			};
		};
		advanceMember = (frame) => {
			while (frame.index < frame.count) {
				const index = frame.index;
				frame.index += 1;
				if (frame.array) {
					frame.memberKey = undefined;
					frame.memberItem = frame.value[index];
					return true;
				}
				const key = frame.keys?.[index];
				if (key === undefined) throw new TypeError("JSON object changed during serialization");
				const item = frame.value[key];
				if (item !== undefined && typeof item !== "function" && typeof item !== "symbol") {
					frame.memberKey = key;
					frame.memberItem = item;
					return true;
				}
			}
			frame.memberKey = undefined;
			frame.memberItem = undefined;
			return false;
		};
	})))();
}

export { jsonByteLength as a, jsonTextCodeUnits as c, init_jsonSerialization as i, canonicalJsonParts as n, jsonParts as o, equalJsonText as r, jsonStringCodeUnits as s, bufferedJsonParts as t };