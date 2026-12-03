import { appendToMapList } from "./appendToMapList.js";
/** Index the captured transaction and source-event identities without interpreting content. */
export const indexBrowserScenarioTransactions = (events) => {
    const requestCounts = new Map();
    const responses = new Map();
    const contents = new Map();
    for (const event of events) {
        if (event.kind === "request")
            requestCounts.set(event.transaction_id, (requestCounts.get(event.transaction_id) ?? 0) + 1);
        else if (event.kind === "response")
            appendToMapList(responses, event.transaction_id, event);
        else if (event.kind === "network-content")
            appendToMapList(contents, event.source_event_sequence, event);
    }
    return { requestCounts, responses, contents };
};
