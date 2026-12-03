import { t as __esmMin } from "./rolldown-runtime-BYLsi1D2.js";
import { isUtf8 } from "node:buffer";

// dist/domain/strictUtf8.js
var strictUtf8Decoder, preserving, stripping, decodeStrictUtf8, decodeUtf8PreservingBomOrNull, isStrictUtf8;
function init_strictUtf8() {
	return (init_strictUtf8 = __esmMin((() => {
		strictUtf8Decoder = (bom) => new TextDecoder("utf-8", {
			fatal: true,
			ignoreBOM: bom === "preserve"
		});
		preserving = strictUtf8Decoder("preserve");
		stripping = strictUtf8Decoder("strip-signature");
		decodeStrictUtf8 = (bytes, bom) => (bom === "preserve" ? preserving : stripping).decode(bytes);
		decodeUtf8PreservingBomOrNull = (bytes) => {
			try {
				return decodeStrictUtf8(bytes, "preserve");
			} catch {
				return null;
			}
		};
		isStrictUtf8 = (bytes) => isUtf8(bytes);
	})))();
}

export { strictUtf8Decoder as a, isStrictUtf8 as i, decodeUtf8PreservingBomOrNull as n, init_strictUtf8 as r, decodeStrictUtf8 as t };