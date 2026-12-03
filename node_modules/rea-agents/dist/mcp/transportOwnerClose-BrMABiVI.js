import { t as __esmMin } from "./rolldown-runtime-BYLsi1D2.js";

// dist/server/transportOwnerClose.js
var ownerClosedTransports, markTransportOwnerClose, transportClosedByOwner;
function init_transportOwnerClose() {
	return (init_transportOwnerClose = __esmMin((() => {
		ownerClosedTransports = new WeakSet();
		markTransportOwnerClose = (transport) => {
			ownerClosedTransports.add(transport);
		};
		transportClosedByOwner = (transport) => ownerClosedTransports.has(transport);
	})))();
}

export { markTransportOwnerClose as n, transportClosedByOwner as r, init_transportOwnerClose as t };