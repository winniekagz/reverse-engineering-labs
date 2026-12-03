import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";

// dist/filesystem/FileStatStamp.js
var fileStatStamp, sameFileStatStamp;
function init_FileStatStamp() {
	return (init_FileStatStamp = __esmMin((() => {
		fileStatStamp = (stats) => ({
			dev: stats.dev,
			ino: stats.ino,
			size: stats.size,
			mtimeNs: stats.mtimeNs,
			ctimeNs: stats.ctimeNs
		});
		sameFileStatStamp = (left, right) => left.dev === right.dev && left.ino === right.ino && left.size === right.size && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
	})))();
}

export { fileStatStamp, init_FileStatStamp, sameFileStatStamp };