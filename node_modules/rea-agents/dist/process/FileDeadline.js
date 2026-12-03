export const fileDeadline = (signal, timeoutMs) => {
    let ended;
    let timer;
    let interrupt;
    const interrupted = new Promise((resolve) => {
        interrupt = (by) => {
            ended ??= by;
            if (timer !== undefined) {
                clearTimeout(timer);
                timer = undefined;
            }
            resolve(by);
        };
    });
    const cancel = () => interrupt?.("cancellation");
    if (signal?.aborted === true) {
        cancel();
    }
    else {
        if (timeoutMs !== undefined)
            timer = setTimeout(() => interrupt?.("deadline"), timeoutMs);
        signal?.addEventListener("abort", cancel, { once: true });
    }
    return {
        get ended() {
            return ended;
        },
        run: async (start) => {
            if (ended !== undefined)
                return { status: "interrupted", by: ended };
            let step;
            try {
                step = start();
            }
            catch (cause) {
                return { status: "rejected", cause };
            }
            return Promise.race([
                step.then((value) => ({ status: "fulfilled", value }), (cause) => ({
                    status: "rejected",
                    cause,
                })),
                interrupted.then((by) => ({
                    status: "interrupted",
                    by,
                })),
            ]);
        },
        release: () => {
            if (timer !== undefined)
                clearTimeout(timer);
            signal?.removeEventListener("abort", cancel);
        },
    };
};
