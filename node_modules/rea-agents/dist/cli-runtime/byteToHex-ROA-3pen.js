import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";

// dist/kernel/byteToHex.js
var byteToHex;
function init_byteToHex() {
	return (init_byteToHex = __esmMin((() => {
		byteToHex = (byte) => byte.toString(16).padStart(2, "0");
	})))();
}

export { byteToHex, init_byteToHex };