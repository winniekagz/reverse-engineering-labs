import { appendToMapList } from "./appendToMapList.js";
import { digestCanonicalValue } from "./canonicalDigest.js";
import { compareUnicodeCodePoints } from "./unicodeCodePointOrder.js";
/**
 * Comparison identity excludes optional size evidence while preserving the
 * source inventory key.
 */
export const webResourceComparisonIdentity = (resource) => `resg_${digestCanonicalValue({
    url: resource.url,
    origin: resource.origin,
    type: resource.type,
    mime_type: resource.mime_type,
}, "Web resource comparison identity")}`;
/** Assign deterministic identities to a bounded resource inventory. */
export const stableWebResources = (resources) => {
    const keyed = resources.map((resource) => ({
        ...resource,
        resource_key: `res_${digestCanonicalValue(resource, "Web inventory")}`,
    }));
    return [
        ...new Map(keyed.map((resource) => [resource.resource_key, resource])).values(),
    ].sort((left, right) => compareUnicodeCodePoints(left.resource_key, right.resource_key) ||
        compareUnicodeCodePoints(left.url, right.url));
};
/** Index one capture's observations without merging duplicate raw URLs. */
export const createCapturedWebScriptReconciler = (rawResources, resources) => {
    // null means multiple observations, even when their public facts deduplicate.
    const rawByUrl = new Map();
    for (const resource of rawResources)
        rawByUrl.set(resource.rawUrl, rawByUrl.has(resource.rawUrl) ? null : resource);
    const keysByUrl = new Map();
    for (const resource of resources) {
        appendToMapList(keysByUrl, resource.url, resource.resource_key);
    }
    for (const [url, keys] of keysByUrl)
        if (keys.length > 1)
            keysByUrl.set(url, [...new Set(keys)].sort());
    return (script) => {
        const resource = rawByUrl.get(script.rawUrl);
        if (resource !== undefined && resource !== null) {
            const { rawUrl: _rawUrl, ...publicResource } = resource;
            const stable = stableWebResources([publicResource])[0];
            if (stable !== undefined)
                return { status: "exact", resource_key: stable.resource_key };
        }
        const candidates = keysByUrl.get(script.url);
        if (candidates !== undefined)
            return {
                status: "ambiguous",
                candidate_resource_keys: [...candidates],
            };
        return { status: "unmatched", reason: "no_exact_sanitized_url" };
    };
};
/** Stable script identity excludes target IDs, CDP script IDs, and timestamps. */
export const stableWebScriptKey = (script) => `scr_${digestCanonicalValue({
    url: script.url,
    cdp_hash: script.cdp_hash,
    length: script.length,
    is_module: script.is_module,
    language: script.language,
    source_map_url: script.source_map_url,
}, "Web inventory")}`;
