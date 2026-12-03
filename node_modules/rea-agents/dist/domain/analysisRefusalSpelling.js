import { AsyncLocalStorage } from "node:async_hooks";
/** MCP names a control by its contract field and the call by its tool. */
export const MCP_REFUSAL_SPELLING = {
    control: (parameter) => parameter,
    call: (operation) => `the next ${operation} call`,
};
const spellings = new AsyncLocalStorage();
/** Render refusal recovery inside `run` in an adapter's spelling. */
export const runWithAnalysisRefusalSpelling = (spelling, run) => spellings.run(spelling, run);
/** The spelling of the adapter delivering this async stack's output; MCP by default. */
export const currentAnalysisRefusalSpelling = () => spellings.getStore() ?? MCP_REFUSAL_SPELLING;
