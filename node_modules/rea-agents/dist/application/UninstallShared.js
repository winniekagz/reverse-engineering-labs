export const item = (name, status, detail) => ({ name, status, detail });
export const isMissing = (cause) => cause instanceof Error && "code" in cause && cause.code === "ENOENT";
