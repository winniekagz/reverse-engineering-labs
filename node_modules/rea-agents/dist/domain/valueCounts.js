export const incrementCount = (counts, key) => {
    counts.set(key, (counts.get(key) ?? 0) + 1);
};
export const countValues = (values) => {
    const counts = new Map();
    for (const value of values)
        incrementCount(counts, value);
    return counts;
};
