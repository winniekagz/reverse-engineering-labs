import { t as __esmMin } from "./rolldown-runtime-BYLsi1D2.js";
import { n as init_result, r as ok, t as err } from "./result-CRZ7cR-T.js";
import { n as init_errorMessage, t as errorMessage } from "./errorMessage-BFzR8SMm.js";
import { n as reportedSystemCode, t as init_reportedSystemCode } from "./reportedSystemCode-NLXlfzDf.js";

// dist/server/http/streamableHttpListenError.js
var classify, StreamableHttpHostAllowlistError, listenerRemediation, StreamableHttpListenError;
function init_streamableHttpListenError() {
	return (init_streamableHttpListenError = __esmMin((() => {
		init_result();
		init_errorMessage();
		init_reportedSystemCode();
		classify = (cause) => {
			if (cause instanceof StreamableHttpHostAllowlistError) return ok(cause.failure);
			const code = reportedSystemCode(cause);
			switch (code) {
				case "ENOTFOUND":
				case "EAI_AGAIN":
				case "EAI_FAIL":
				case "EAI_NONAME":
				case "ENODATA":
				case "EAI_NODATA": return ok({
					kind: "host_lookup",
					systemCode: code
				});
				case "EADDRNOTAVAIL": return ok({
					kind: "host_unavailable",
					systemCode: "EADDRNOTAVAIL"
				});
				case "EADDRINUSE": return ok({
					kind: "port_in_use",
					systemCode: "EADDRINUSE"
				});
				case "EACCES":
				case "EPERM": return ok({
					kind: "permission_denied",
					systemCode: code
				});
				default: return err({
					kind: "unclassified",
					...code === undefined ? {} : { systemCode: code }
				});
			}
		};
		StreamableHttpHostAllowlistError = class extends Error {
			failure;
			constructor(address) {
				super(`Refusing to serve ${address} outside loopback without an operator-declared host allowlist; set MCP_ALLOWED_HOSTS (or --allowed-hosts) to every host name clients will use, then retry`);
				this.failure = {
					kind: "host_allowlist",
					reason: "missing"
				};
			}
		};
		listenerRemediation = (classification) => {
			if (!classification.ok) return "Check the selected listener host, port, and binding permissions, then retry.";
			switch (classification.value.kind) {
				case "host_allowlist": return "Set MCP_ALLOWED_HOSTS to the host names or IP addresses clients will use, without URL components or ports, then retry. For rea mcp --http, --allowed-hosts accepts the same comma-separated list.";
				case "host_lookup": return "Check --host or MCP_HOST and host name resolution; correct the value or resolve the lookup failure, then retry.";
				case "host_unavailable": return "Choose an address assigned to this machine with --host or MCP_HOST, then retry.";
				case "port_in_use": return "Choose another --port or MCP_PORT, or stop the process using it.";
				case "permission_denied": return "Choose a host and port this process is permitted to bind; if the selected port is restricted, use an allowed port.";
			}
		};
		StreamableHttpListenError = class extends Error {
			name = "StreamableHttpListenError";
			classification;
			phase;
			remediationAction;
			constructor(cause, phase = "startup") {
				super(phase === "startup" ? `MCP HTTP listener startup failed: ${errorMessage(cause)}` : `MCP HTTP listener failed after binding: ${errorMessage(cause)}`, { cause });
				this.phase = phase;
				this.classification = classify(cause);
				this.remediationAction = listenerRemediation(this.classification);
			}
		};
	})))();
}

export { StreamableHttpListenError as n, init_streamableHttpListenError as r, StreamableHttpHostAllowlistError as t };