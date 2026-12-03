import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";

// dist/domain/byteSource.js
var readByteSourceSlice, bufferByteSource;
function init_byteSource() {
	return (init_byteSource = __esmMin((() => {
		readByteSourceSlice = (source, offset, length) => {
			if (length <= 0 || offset >= source.size) return Promise.resolve(Buffer.alloc(0));
			const clamped = Math.min(length, source.size - offset);
			if (source.prefix !== undefined && offset + clamped <= source.prefix.length) return Promise.resolve(source.prefix.subarray(offset, offset + clamped));
			return source.readRange(offset, clamped);
		};
		bufferByteSource = (data, prefixBytes = data.length) => {
			const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
			return {
				size: bytes.length,
				prefix: bytes.subarray(0, prefixBytes),
				readRange: (offset, length) => Promise.resolve(offset < 0 || length <= 0 || offset >= bytes.length ? Buffer.alloc(0) : bytes.subarray(offset, Math.min(bytes.length, offset + length)))
			};
		};
	})))();
}

export { bufferByteSource, init_byteSource, readByteSourceSlice };