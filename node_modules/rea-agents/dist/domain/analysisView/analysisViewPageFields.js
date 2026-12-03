import { z } from "zod";
/** Request fields for views that default to the first 64 rows. */
export const analysisViewPageFields = (kind) => ({
    kind: z.literal(kind),
    offset: z.int().nonnegative().default(0),
    limit: z.int().positive().default(64),
});
