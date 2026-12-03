import { t as __esmMin } from "./rolldown-runtime-BYLsi1D2.js";
import { a as strictUtf8Decoder, r as init_strictUtf8 } from "./strictUtf8-CYVZzjKn.js";

// dist/domain/artifactPathSyntax.js
var hasScheme, looksExternal, stripQueryAndFragment, admitsCanonicalPathSyntax, isUrlTrimmed, htmlUrlText, UTF8, hexNibble, percentDecodeUrlPath;
function init_artifactPathSyntax() {
	return (init_artifactPathSyntax = __esmMin((() => {
		init_strictUtf8();
		hasScheme = (value) => /^[A-Za-z][A-Za-z0-9+.-]*:/u.test(value);
		looksExternal = (value) => hasScheme(value) || value.startsWith("//");
		stripQueryAndFragment = (value) => value.split("#", 1)[0]?.split("?", 1)[0] ?? "";
		admitsCanonicalPathSyntax = (value) => !value.includes("\0") && !value.includes("\\") && !/%(?:2e|2f|5c)/iu.test(value);
		isUrlTrimmed = (code) => code <= 32;
		htmlUrlText = (value) => {
			let start = 0;
			let end = value.length;
			while (start < end && isUrlTrimmed(value.charCodeAt(start))) start += 1;
			while (end > start && isUrlTrimmed(value.charCodeAt(end - 1))) end -= 1;
			return value.slice(start, end).replace(/[\t\n\r]/gu, "");
		};
		UTF8 = strictUtf8Decoder("preserve");
		hexNibble = (byte) => {
			if (byte >= 48 && byte <= 57) return byte - 48;
			const lower = byte | 32;
			return lower >= 97 && lower <= 102 ? lower - 97 + 10 : -1;
		};
		percentDecodeUrlPath = (value) => {
			if (!/%[0-9a-f]{2}/iu.test(value)) return value;
			const bytes = Buffer.from(value, "utf8");
			let written = 0;
			for (let read = 0; read < bytes.length; read++) {
				const byte = bytes[read];
				if (byte === 37 && read + 2 < bytes.length) {
					const high = hexNibble(bytes[read + 1]);
					const low = hexNibble(bytes[read + 2]);
					if (high >= 0 && low >= 0) {
						bytes[written++] = high << 4 | low;
						read += 2;
						continue;
					}
				}
				bytes[written++] = byte;
			}
			try {
				const decoded = UTF8.decode(bytes.subarray(0, written));
				return decoded.includes("\0") ? null : decoded;
			} catch (cause) {
				void cause;
				return null;
			}
		};
	})))();
}

export { looksExternal as a, init_artifactPathSyntax as i, hasScheme as n, percentDecodeUrlPath as o, htmlUrlText as r, stripQueryAndFragment as s, admitsCanonicalPathSyntax as t };