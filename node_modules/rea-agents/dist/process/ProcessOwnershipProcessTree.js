/** Exclude exited processes whose zombie rows remain until reaping. */
export const liveProcesses = (members) => members.filter(({ state }) => !state.startsWith("Z"));
/** Return every live-table descendant of the selected roots in breadth-first order. */
export const descendantsOf = (rootPids, processes) => {
    const childrenByParent = new Map();
    for (const process of processes) {
        const siblings = childrenByParent.get(process.parentPid) ?? [];
        siblings.push(process);
        childrenByParent.set(process.parentPid, siblings);
    }
    const descendants = [];
    const pending = rootPids.flatMap((pid) => childrenByParent.get(pid) ?? []);
    const visited = new Set(rootPids);
    for (const process of pending) {
        if (visited.has(process.pid))
            continue;
        visited.add(process.pid);
        descendants.push(process);
        for (const child of childrenByParent.get(process.pid) ?? [])
            pending.push(child);
    }
    return descendants;
};
/** Select the PTY root group and groups led by an observed captured process. */
export const selectCapturedProcessGroupIds = (rootPid, samples) => {
    const processGroupIds = new Set([rootPid]);
    for (const sample of samples) {
        // A sampled member may transiently inherit an unrelated group. POSIX group
        // leaders have pid === pgid, so only that observation establishes that the
        // group leader itself belonged to the captured tree. Token checks below
        // remain the final authority immediately before observation or signaling.
        if (sample.pid === sample.process_group_id)
            processGroupIds.add(sample.pid);
    }
    return [...processGroupIds];
};
