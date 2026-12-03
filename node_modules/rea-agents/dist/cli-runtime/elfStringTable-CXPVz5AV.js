import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";

// dist/domain/elfStringTable.js
function elfStringTableText(observed) {
	return observed.bytes?.toString("latin1") ?? null;
}
var observeElfStringTableEntry, observeElfStringTableWindow;
function init_elfStringTable() {
	return (init_elfStringTable = __esmMin((() => {
		observeElfStringTableEntry = (table, offset, maximumBytes) => {
			if (offset < 0) return {
				state: "outside",
				bytes: null,
				examinedBytes: 0,
				contentBytes: 0
			};
			return observeElfStringTableWindow(table.subarray(offset, offset + maximumBytes), table.length - offset);
		};
		observeElfStringTableWindow = (window, remaining) => {
			if (remaining <= 0) return {
				state: "outside",
				bytes: null,
				examinedBytes: 0,
				contentBytes: 0
			};
			const end = window.indexOf(0);
			if (end < 0) return {
				state: "truncated",
				bytes: null,
				scanLimited: window.length < remaining,
				examinedBytes: window.length,
				contentBytes: window.length
			};
			return {
				state: "terminated",
				bytes: window.subarray(0, end),
				examinedBytes: end + 1,
				contentBytes: end
			};
		};
	})))();
}

export { elfStringTableText, init_elfStringTable, observeElfStringTableEntry, observeElfStringTableWindow };