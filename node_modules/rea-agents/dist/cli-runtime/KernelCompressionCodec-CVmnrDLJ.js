import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";

// dist/native/elf/KernelCompressionCodec.js
var MAGICS, kernelCompressionCodecAt;
function init_KernelCompressionCodec() {
	return (init_KernelCompressionCodec = __esmMin((() => {
		MAGICS = [
			{
				codec: "gzip",
				magic: Buffer.from([31, 139])
			},
			{
				codec: "bzip2",
				magic: Buffer.from("BZh")
			},
			{
				codec: "lzma",
				magic: Buffer.from([
					93,
					0,
					0
				])
			},
			{
				codec: "xz",
				magic: Buffer.from([
					253,
					55,
					122,
					88,
					90,
					0
				])
			},
			{
				codec: "lzo",
				magic: Buffer.from([
					137,
					76,
					90
				])
			},
			{
				codec: "lz4",
				magic: Buffer.from([
					2,
					33,
					76,
					24
				])
			},
			{
				codec: "zstd",
				magic: Buffer.from([
					40,
					181,
					47,
					253
				])
			}
		];
		kernelCompressionCodecAt = (bytes, offset, accepted) => {
			for (const { codec, magic } of MAGICS) if (accepted.includes(codec) && offset + magic.length <= bytes.length && bytes.subarray(offset, offset + magic.length).equals(magic)) return codec;
			return null;
		};
	})))();
}

export { init_KernelCompressionCodec, kernelCompressionCodecAt };