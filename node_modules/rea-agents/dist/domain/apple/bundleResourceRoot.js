import { z } from "zod";
export const appleBundleLayoutSchema = z.enum([
    "contents",
    "root",
    "versioned-framework",
    "flattened-framework",
]);
/** Provenance for app resources, independent of executable file identity. */
export const bundleResourceRootSchema = z.strictObject({
    caller_path: z.string().min(1),
    canonical_path: z.string().min(1),
    info_plist_path: z.string().min(1),
    layout: appleBundleLayoutSchema,
    executable_sha256: z
        .string()
        .regex(/^[a-f0-9]{64}$/u)
        .nullable(),
});
/** Output identity: executable-bound, or explicitly rooted resource-only. */
export const bundleResourceBoundResultSchema = (executableSha256, fields) => z.union([
    z.strictObject({
        target_sha256: executableSha256,
        resource_root: bundleResourceRootSchema.optional(),
        ...fields,
    }),
    z.strictObject({
        target_sha256: z.null(),
        resource_root: bundleResourceRootSchema,
        ...fields,
    }),
]);
