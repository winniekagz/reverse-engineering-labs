import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";
import { z } from "zod";

// dist/domain/native/peHeaderAnomalies.js
var PE_HEADER_ANOMALY_CODES, peHeaderAnomalySchema, peHeaderAnomaliesSchema, peDirectorySizeAnomaly;
function init_peHeaderAnomalies() {
	return (init_peHeaderAnomalies = __esmMin((() => {
		PE_HEADER_ANOMALY_CODES = [
			"optional_header_size_below_fields",
			"directory_count_above_maximum",
			"size_of_headers_inconsistent",
			"directory_size_below_structure",
			"directory_size_past_file_backed_bytes"
		];
		peHeaderAnomalySchema = z.strictObject({
			code: z.enum(PE_HEADER_ANOMALY_CODES),
			message: z.string().min(1)
		});
		peHeaderAnomaliesSchema = z.array(peHeaderAnomalySchema).describe("Declared header and directory values the Windows loader ignores or caps, read as the loader reads them instead of refused");
		peDirectorySizeAnomaly = (name, index, size, structureBytes) => ({
			code: "directory_size_below_structure",
			message: `Data directory ${String(index)} (${name}) declares Size ${String(size)}, below its ${String(structureBytes)}-byte structure; the loader ignores this Size, so the structure was read at its RVA.`
		});
	})))();
}

export { init_peHeaderAnomalies, peDirectorySizeAnomaly, peHeaderAnomaliesSchema };