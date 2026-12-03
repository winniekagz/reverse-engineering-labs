import { spawn } from "node:child_process";
import { BoundedOutputExcerpt } from "./BoundedOutputExcerpt.js";
import { launcherFailureOf } from "./launchFailure.js";
/** Drain both streams while retaining bounded head and tail evidence. */
export const execFileBoundedOutput = (executable, args, options) => new Promise((resolve) => {
    let child;
    try {
        child = spawn(executable, [...args], {
            env: options.env,
            stdio: ["ignore", "pipe", "pipe"],
        });
    }
    catch (cause) {
        const code = launcherFailureOf(cause)?.code;
        if (code === undefined)
            throw cause;
        resolve({
            exitCode: code,
            stdout: "",
            stderr: "",
            outputTruncated: false,
        });
        return;
    }
    const stdout = new BoundedOutputExcerpt(options.limit);
    const stderr = new BoundedOutputExcerpt(options.limit);
    child.stdout.on("data", (chunk) => stdout.append(chunk));
    child.stderr.on("data", (chunk) => stderr.append(chunk));
    let spawnError;
    child.on("error", (error) => {
        spawnError = error;
    });
    child.on("close", (code, signal) => {
        resolve({
            exitCode: spawnError?.code ?? code ?? signal,
            stdout: stdout.text,
            stderr: stderr.text,
            outputTruncated: stdout.truncated || stderr.truncated,
        });
    });
});
