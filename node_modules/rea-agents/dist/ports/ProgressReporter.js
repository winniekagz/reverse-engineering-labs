/**
 * Create a monotonic, rate-bounded reporter around a surface-specific sink.
 * The interval bounds each phase's own intermediate updates, so a frequent
 * heartbeat from one phase, such as a provider request, cannot suppress a
 * rarer update from another, such as the workflow naming the item it waits on.
 * The total rate stays bounded by the number of phases a request reports.
 */
export const createProgressReporter = (sink, options = {}) => {
    const minimumIntervalMs = options.minimumIntervalMs ?? 100;
    const now = options.now ?? (() => performance.now());
    let lastCompleted = -1;
    const lastSentAt = new Map();
    let sequence = 0;
    return {
        async report(update) {
            if (!Number.isFinite(update.completed) || update.completed < 0)
                throw new TypeError("Progress completed must be a nonnegative number");
            if (update.total !== null && update.total < update.completed)
                throw new TypeError("Progress total cannot be less than completed");
            if (update.completed < lastCompleted)
                throw new TypeError("Progress cannot move backwards");
            lastCompleted = update.completed;
            const observedAt = now();
            if (update.terminal !== true &&
                observedAt -
                    (lastSentAt.get(update.phase) ?? Number.NEGATIVE_INFINITY) <
                    minimumIntervalMs)
                return;
            lastSentAt.set(update.phase, observedAt);
            sequence += 1;
            await sink({ ...update, sequence });
        },
    };
};
/** Surface that deliberately ignores progress while preserving one workflow API. */
export const silentProgressReporter = {
    report: () => Promise.resolve(),
};
