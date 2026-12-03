/** Append in observation order, keeping the array held by existing readers. */
export const appendToMapList = (map, key, value) => {
    const values = map.get(key);
    if (values === undefined)
        map.set(key, [value]);
    else
        values.push(value);
};
