import { t as __esmMin } from "./rolldown-runtime-BYLsi1D2.js";
import { n as init_result, r as ok, t as err } from "./result-CRZ7cR-T.js";
import { A as BinaryReader, U as init_binaryContainer } from "./unicodeCodePointOrder-BrzhbN1A.js";
import { a as init_machoLoadCommands, b as init_machoLoadCommandCodes, u as readMachoCommandStringBytes, v as LC } from "./machoLoadCommands-DQc-zdWP.js";

// dist/domain/apple/machoSectionHeader.js
var machoSectionHeaderSize, readMachoSectionHeader, isMachoZeroFillSection, extentContains, machoSectionBacking, admitMachoSectionPayload;
function init_machoSectionHeader() {
	return (init_machoSectionHeader = __esmMin((() => {
		init_binaryContainer();
		init_result();
		machoSectionHeaderSize = (wide) => wide ? 80 : 68;
		readMachoSectionHeader = (bytes, wide, littleEndian) => {
			if (bytes.byteLength < machoSectionHeaderSize(wide)) return err({
				kind: "malformed",
				message: "Mach-O section header is truncated"
			});
			const reader = new BinaryReader(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), littleEndian, "macho");
			const bits = wide ? 64 : 32;
			return ok({
				nameBytes: Buffer.from(reader.range(0, 16, "Mach-O section name")),
				segmentNameBytes: Buffer.from(reader.range(16, 16, "Mach-O section segment name")),
				address: reader.word(32, bits),
				size: reader.word(wide ? 40 : 36, bits),
				offset: reader.u32(wide ? 48 : 40),
				alignmentExponent: reader.u32(wide ? 52 : 44),
				relocationOffset: reader.u32(wide ? 56 : 48),
				relocationCount: reader.u32(wide ? 60 : 52),
				flags: reader.u32(wide ? 64 : 56),
				reserved1: reader.u32(wide ? 68 : 60),
				reserved2: reader.u32(wide ? 72 : 64),
				...wide ? { reserved3: reader.u32(76) } : {}
			});
		};
		isMachoZeroFillSection = (flags) => [
			1,
			12,
			18
		].includes(flags & 255);
		extentContains = (size, extentSize, delta) => delta >= 0n && delta <= extentSize && size <= extentSize - delta;
		machoSectionBacking = (section, segment) => {
			const { size } = section;
			const zeroFill = isMachoZeroFillSection(section.flags);
			const inSegmentFile = extentContains(size, segment.fileSize, BigInt(section.offset) - segment.fileOffset);
			const inSegmentMemory = extentContains(size, segment.memorySize, section.address - segment.address);
			return {
				onDisk: !zeroFill && inSegmentFile,
				issue: zeroFill ? "is zero-fill" : !inSegmentMemory ? "exceeds its segment's virtual extent" : !inSegmentFile ? "exceeds its segment's file extent" : null
			};
		};
		admitMachoSectionPayload = (section, imageBytes) => section.size === 0n || isMachoZeroFillSection(section.flags) || section.offset <= imageBytes && section.size <= BigInt(imageBytes - section.offset) ? ok(null) : err({
			kind: "malformed",
			message: "Mach-O section payload is outside the file"
		});
	})))();
}

// dist/domain/apple/machoSegmentHeader.js
var SG_HIGHVM, machoSegmentHeaderSize, readMachoSegmentHeader, machoSegmentFileAddress, admitMachoSegmentMapping, machoSegmentSectionTableFits, admitMachoSegmentCommand;
function init_machoSegmentHeader() {
	return (init_machoSegmentHeader = __esmMin((() => {
		init_binaryContainer();
		init_machoSectionHeader();
		init_result();
		SG_HIGHVM = 1;
		machoSegmentHeaderSize = (wide) => wide ? 72 : 56;
		readMachoSegmentHeader = (bytes, wide, littleEndian) => {
			const headerSize = machoSegmentHeaderSize(wide);
			if (bytes.byteLength < headerSize) return err({
				kind: "malformed",
				message: "Mach-O segment header is truncated"
			});
			const reader = new BinaryReader(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), littleEndian, "macho");
			const bits = wide ? 64 : 32;
			return ok({
				headerSize,
				nameBytes: Buffer.from(reader.range(8, 16, "Mach-O segment name")),
				address: reader.word(24, bits),
				memorySize: reader.word(wide ? 32 : 28, bits),
				fileOffset: reader.word(wide ? 40 : 32, bits),
				fileSize: reader.word(wide ? 48 : 36, bits),
				maxProtection: reader.u32(wide ? 56 : 40),
				protection: reader.u32(wide ? 60 : 44),
				sectionCount: reader.u32(wide ? 64 : 48),
				flags: reader.u32(wide ? 68 : 52)
			});
		};
		machoSegmentFileAddress = ({ address, memorySize, fileSize, flags }) => fileSize > 0n && fileSize < memorySize && (flags & SG_HIGHVM) !== 0 ? address + (memorySize - fileSize) : address;
		admitMachoSegmentMapping = (segment, bits) => {
			const { address, memorySize, fileSize, protection } = segment;
			const unmapped = memorySize === 0n && protection === 0;
			if (!unmapped && fileSize > memorySize) return err({
				kind: "malformed",
				code: "file-exceeds-vm",
				message: "Mach-O segment addresses or sizes are invalid"
			});
			if (address + memorySize > 1n << BigInt(bits)) return err({
				kind: "malformed",
				code: "vm-overflow",
				message: "Mach-O segment addresses or sizes are invalid"
			});
			const zeroFillSize = memorySize - fileSize;
			const fileAddress = machoSegmentFileAddress(segment);
			return ok({
				unmapped,
				fileAddress,
				zeroFill: zeroFillSize > 0n ? {
					address: fileAddress === address ? address + fileSize : address,
					size: zeroFillSize
				} : null
			});
		};
		machoSegmentSectionTableFits = (segment, commandBytes, wide) => segment.sectionCount <= Math.floor((commandBytes - segment.headerSize) / machoSectionHeaderSize(wide));
		admitMachoSegmentCommand = (segment, commandBytes, bits, imageBytes) => {
			const mapping = admitMachoSegmentMapping(segment, bits);
			if (!mapping.ok) return mapping;
			if (!machoSegmentSectionTableFits(segment, commandBytes, bits === 64)) return err({
				kind: "malformed",
				code: "section-table-overflow",
				message: "Mach-O section table exceeds its segment command"
			});
			const image = BigInt(imageBytes);
			if (segment.fileSize !== 0n && (segment.fileOffset > image || segment.fileSize > image - segment.fileOffset)) return err({
				kind: "malformed",
				code: "file-range-overflow",
				message: "Mach-O segment range is outside the file"
			});
			return mapping;
		};
	})))();
}

// dist/domain/apple/machoDylibCommand.js
var DEPENDENCY_COMMANDS, machoDependencyCommand, MACHO_DYLIB_FIELDS_OFFSET, MACHO_DYLIB_NAME_MIN, MACHO_DYLIB_USE_NAME_OFFSET, DYLIB_USE_MARKER, canUseDylibFlags, machoDylibFieldsSize, readMachoDylibFields, readMachoDylibCommandFacts;
function init_machoDylibCommand() {
	return (init_machoDylibCommand = __esmMin((() => {
		init_binaryContainer();
		init_machoLoadCommandCodes();
		init_result();
		init_machoLoadCommands();
		DEPENDENCY_COMMANDS = new Map([
			[LC.LOAD_DYLIB, "LC_LOAD_DYLIB"],
			[LC.LOAD_WEAK_DYLIB, "LC_LOAD_WEAK_DYLIB"],
			[LC.REEXPORT_DYLIB, "LC_REEXPORT_DYLIB"],
			[LC.LAZY_LOAD_DYLIB, "LC_LAZY_LOAD_DYLIB"],
			[LC.LOAD_UPWARD_DYLIB, "LC_LOAD_UPWARD_DYLIB"]
		]);
		machoDependencyCommand = (code) => DEPENDENCY_COMMANDS.get(code) ?? null;
		MACHO_DYLIB_FIELDS_OFFSET = 12;
		MACHO_DYLIB_NAME_MIN = 24;
		MACHO_DYLIB_USE_NAME_OFFSET = 28;
		DYLIB_USE_MARKER = 443815936;
		canUseDylibFlags = (command, nameOffset) => nameOffset === MACHO_DYLIB_USE_NAME_OFFSET && (command === LC.LOAD_DYLIB || command === LC.LOAD_WEAK_DYLIB || command === LC.REEXPORT_DYLIB || command === LC.LOAD_UPWARD_DYLIB);
		machoDylibFieldsSize = (command, nameOffset) => (canUseDylibFlags(command, nameOffset) ? MACHO_DYLIB_USE_NAME_OFFSET : 24) - 12;
		readMachoDylibFields = (bytes, command, nameOffset, littleEndian) => {
			const reader = new BinaryReader(Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), littleEndian, "macho");
			const timestamp = reader.u32(0);
			return {
				nameOffset,
				currentVersion: reader.u32(4),
				compatibilityVersion: reader.u32(8),
				encoding: canUseDylibFlags(command, nameOffset) && timestamp === DYLIB_USE_MARKER ? {
					kind: "use",
					flags: reader.u32(12)
				} : {
					kind: "timestamp",
					timestamp
				}
			};
		};
		readMachoDylibCommandFacts = (body, command, littleEndian) => {
			if (body.byteLength < 24) return err({
				_tag: "InvalidMachoDylibCommand",
				reason: "truncated-header"
			});
			const name = readMachoCommandStringBytes(body, 24, littleEndian);
			if (!name.ok) return name;
			const offset = name.value.offset;
			const { encoding, currentVersion, compatibilityVersion } = readMachoDylibFields(body.subarray(12, 12 + machoDylibFieldsSize(command, offset)), command, offset, littleEndian);
			return ok({
				encoding: encoding.kind === "use" ? "dylib_use_command" : "dylib_command",
				flags: encoding.kind === "use" ? encoding.flags : null,
				currentVersion,
				compatibilityVersion,
				nameOffset: offset,
				nameBytes: name.value.bytes
			});
		};
	})))();
}

// dist/domain/apple/machoPlatform.js
var MACHO_VERSION_MIN_PLATFORMS, classifyMachoVersionMinCommand, legacyMachoPlatform;
function init_machoPlatform() {
	return (init_machoPlatform = __esmMin((() => {
		init_machoLoadCommandCodes();
		MACHO_VERSION_MIN_PLATFORMS = new Map([
			[LC.VERSION_MIN_MACOSX, 1],
			[LC.VERSION_MIN_IPHONEOS, 2],
			[LC.VERSION_MIN_TVOS, 3],
			[LC.VERSION_MIN_WATCHOS, 4]
		]);
		classifyMachoVersionMinCommand = (command, size) => {
			const platform = MACHO_VERSION_MIN_PLATFORMS.get(command);
			if (platform === undefined) return null;
			if (size === 16) return {
				kind: "exact",
				platform
			};
			return { kind: size < 16 ? "truncated" : "oversized" };
		};
		legacyMachoPlatform = (platform, cpuType) => {
			if (platform === 3) return cpuType === 16777223 ? 8 : 3;
			if (cpuType === 7 || cpuType === 16777223) {
				if (platform === 2) return 7;
				if (platform === 4) return 9;
			}
			return platform;
		};
	})))();
}

export { isMachoZeroFillSection as _, machoDependencyCommand as a, readMachoSectionHeader as b, readMachoDylibFields as c, init_machoSegmentHeader as d, machoSegmentHeaderSize as f, init_machoSectionHeader as g, admitMachoSectionPayload as h, init_machoDylibCommand as i, admitMachoSegmentCommand as l, readMachoSegmentHeader as m, init_machoPlatform as n, machoDylibFieldsSize as o, machoSegmentSectionTableFits as p, legacyMachoPlatform as r, readMachoDylibCommandFacts as s, classifyMachoVersionMinCommand as t, admitMachoSegmentMapping as u, machoSectionBacking as v, machoSectionHeaderSize as y };