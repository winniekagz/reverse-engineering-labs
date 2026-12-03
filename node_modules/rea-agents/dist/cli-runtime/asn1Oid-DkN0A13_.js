import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";
import { err, init_result, ok } from "./cliBuiltinArguments-DuQ9Hr4h.js";

// dist/domain/asn1Oid.js
var decodeAsn1Oid;
function init_asn1Oid() {
	return (init_asn1Oid = __esmMin((() => {
		init_result();
		decodeAsn1Oid = (content, limits) => {
			if (content.length === 0) return err({ kind: "empty" });
			if (content.length > limits.bytes) return err({
				kind: "byte-limit",
				limit: limits.bytes
			});
			const arcs = [];
			let value = 0n;
			let arcBytes = 0;
			for (const byte of content) {
				arcBytes += 1;
				if (arcBytes > limits.arcBytes) return err({
					kind: "arc-limit",
					limit: limits.arcBytes
				});
				if (arcBytes === 1 && byte === 128) return err({ kind: "non-minimal" });
				value = value << 7n | BigInt(byte & 127);
				if ((byte & 128) !== 0) continue;
				if (arcs.length === 0) {
					const first = value < 80n ? value / 40n : 2n;
					arcs.push(first, value - first * 40n);
				} else arcs.push(value);
				value = 0n;
				arcBytes = 0;
			}
			return arcBytes === 0 ? ok(arcs.join(".")) : err({ kind: "truncated" });
		};
	})))();
}

export { decodeAsn1Oid, init_asn1Oid };