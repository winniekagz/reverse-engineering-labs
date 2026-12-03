import { sanitizeBrowserUrl } from "../domain/browserObservation.js";
import { allowedSanitizedUrl, numberValue, recordValue, recordsValue, cdpStringValue, } from "./CdpCaptureValues.js";
import { cdpSnapshotString, cdpSnapshotValueString, } from "./CdpSnapshotStrings.js";
import { snapshotDocumentNodes, snapshotNodeAt, } from "./CdpSnapshotNodes.js";
import { exclusionReasonForUrl } from "./CdpCaptureEventHelpers.js";
import { createDocumentNamespaceAncestry, domXmlElement, XHTML_NAMESPACE, } from "./CdpCaptureDomNamespaces.js";
import { compareUnicodeCodePoints } from "../domain/unicodeCodePointOrder.js";
/** Normalize allowed frames and retain the enclosing tree's root identity. */
export const captureFrames = (tree, allowedOrigins, maximum, completeness) => {
    if (tree.omittedFrames)
        completeness?.exclude("frames", "invalid_protocol_value", null);
    const items = [];
    let rootFrame;
    for (const node of tree.frames) {
        const identity = node.facts;
        const frameId = identity.frameId;
        const observation = node.url;
        const scopeUrl = observation.kind === "missing" ? undefined : observation.scopeUrl;
        const facts = classifyCdpFrameUrl(observation, allowedOrigins);
        if (frameId === null) {
            completeness?.exclude("frames", "invalid_protocol_value");
            continue;
        }
        if (observation.kind === "invalid_fragment") {
            completeness?.exclude("frames", "invalid_protocol_value");
            if (facts.scope !== "approved")
                completeness?.exclude("frames", exclusionReasonForUrl(scopeUrl));
            continue;
        }
        if (facts.url === undefined || facts.origin === null) {
            completeness?.exclude("frames", exclusionReasonForUrl(scopeUrl));
            continue;
        }
        if (maximum !== undefined && items.length >= maximum)
            continue;
        const isRoot = node === tree.root;
        // Only the enclosing tree's root may legitimately omit parent evidence.
        if (identity.parentIssue !== null ||
            (!isRoot && identity.parentRelation === "root"))
            completeness?.exclude("frames", "invalid_protocol_value");
        const captured = {
            frame_id: frameId,
            parent_frame_id: identity.parentId,
            url: facts.url,
            origin: facts.origin,
        };
        items.push(captured);
        if (isRoot && identity.parentRelation === "root")
            rootFrame = captured;
    }
    return { items, root: rootFrame };
};
/** Parse identity and scope facts once; an invalid fragment cannot erase its base origin. */
export const observeCdpFrameUrl = (frame) => {
    const url = cdpStringValue(frame?.url);
    if (url === undefined)
        return { kind: "missing" };
    if (frame?.urlFragment === undefined)
        return { kind: "observed", url, scopeUrl: url };
    const fragment = cdpStringValue(frame.urlFragment);
    if (fragment === undefined || (fragment !== "" && !fragment.startsWith("#")))
        return { kind: "invalid_fragment", scopeUrl: url };
    return {
        kind: "observed",
        url: `${url.split("#", 1)[0] ?? ""}${fragment}`,
        scopeUrl: url,
    };
};
/** Policy and readable identity are independent facts, including on malformed frames. */
export const classifyCdpFrameUrl = (observation, allowedOrigins) => {
    if (observation.kind === "missing")
        return { scope: "unknown", origin: null, url: undefined };
    const base = sanitizeBrowserUrl(observation.scopeUrl);
    const scope = base.origin === null
        ? "unsupported"
        : allowedOrigins.has(base.origin)
            ? "approved"
            : "outside_policy";
    return {
        scope,
        origin: base.origin,
        url: observation.kind === "observed" && scope === "approved"
            ? sanitizeBrowserUrl(observation.url).url
            : undefined,
    };
};
/** Normalize every allowed resource. */
export const captureResources = (tree, allowedOrigins, completeness) => {
    if (tree.omittedResources)
        completeness?.exclude("resources", "invalid_protocol_value", null);
    if (tree.malformedResources > 0)
        completeness?.exclude("resources", "invalid_protocol_value", tree.malformedResources);
    const items = [];
    for (const resource of tree.resources) {
        const url = allowedSanitizedUrl(resource.url, allowedOrigins);
        if (url === undefined || url.origin === null) {
            completeness?.exclude("resources", exclusionReasonForUrl(resource.url));
            continue;
        }
        const { type, mimeType, contentSize } = resource;
        if (type === undefined || type.length === 0 || mimeType === undefined) {
            completeness?.exclude("resources", "invalid_protocol_value");
            continue;
        }
        if (!contentSize.ok)
            completeness?.exclude("resources", "invalid_protocol_value");
        items.push({
            rawUrl: resource.url ?? "",
            url: url.url,
            origin: url.origin,
            type,
            mime_type: mimeType,
            content_size: contentSize.ok ? contentSize.value : null,
        });
    }
    return { items };
};
/** The DOM section of a snapshot whose reply was malformed: nothing was admitted. */
export const emptyDomCapture = {
    total: 0,
    nodeValueLengthUnit: "utf16-code-units",
    nodes: [],
    urls: [],
    agentHints: [],
    excludedUrls: 0,
    unresolvedSvgNodes: 0,
};
// Bound retained projections and outstanding CDP reads independently of page size.
// Eight leaves room for the session's other cancellation listeners.
const DOM_METADATA_BATCH_SIZE = 8;
/** Project one snapshot, requesting bounded batches of SVG identity facts. */
export function* captureDom(root, allowedOrigins, completeness) {
    const strings = root.strings.map(cdpStringValue);
    const nodes = [];
    const urls = [];
    const agentHints = [];
    let excludedUrls = 0;
    let total = 0;
    let unresolvedSvgNodes = 0;
    for (const document of snapshotDocuments(root.documents, (count) => excludeDocumentEvidence(completeness, "invalid_protocol_value", count))) {
        const documentUrl = cdpSnapshotString(strings, document.documentURL);
        if (documentUrl === undefined) {
            excludeDocumentEvidence(completeness, "invalid_protocol_value");
            continue;
        }
        if (allowedSanitizedUrl(documentUrl, allowedOrigins) === undefined) {
            excludeDocumentEvidence(completeness, exclusionReasonForUrl(documentUrl));
            continue;
        }
        const baseUrlValue = document.baseURL === undefined
            ? documentUrl
            : cdpSnapshotValueString(strings, document.baseURL);
        if (baseUrlValue === undefined) {
            excludeDocumentEvidence(completeness, "invalid_protocol_value");
            continue;
        }
        const baseUrl = baseUrlValue || documentUrl;
        const documentNodes = snapshotDocumentNodes(document.nodes, strings);
        if (documentNodes === undefined) {
            excludeDocumentEvidence(completeness, "invalid_protocol_value");
            continue;
        }
        const { nodeTypes, backendNodeIds } = documentNodes;
        if (documentNodes.excessAttributes > 0)
            excludeDocumentEvidence(completeness, "invalid_protocol_value", documentNodes.excessAttributes);
        const baseIndex = total;
        total += nodeTypes.length;
        const ancestry = createDocumentNamespaceAncestry(documentNodes);
        const pendingMetadata = [];
        for (let index = 0; index < nodeTypes.length; index += 1) {
            const admitted = snapshotNodeAt(documentNodes, index);
            if (!admitted.ok) {
                excludeDocumentEvidence(completeness, "invalid_protocol_value");
                continue;
            }
            const { nodeType, nodeName, nodeValue, parent, attributes } = admitted.value;
            const nodeIndex = baseIndex + index;
            let attributeSet;
            let attributeNames;
            if (attributes.length === 0) {
                attributeNames = [];
            }
            else {
                attributeSet = new Set();
                for (let a = 0; a < attributes.length; a += 1) {
                    attributeSet.add(attributes[a][0]);
                }
                attributeNames = [...attributeSet];
            }
            const domElement = domXmlElement(ancestry, index);
            const htmlTagName = domHtmlTagName(nodeName, domElement);
            if (domElement.xmlDocument === undefined)
                completeness?.exclude("metadata", "invalid_protocol_value");
            let svgQuery;
            if (attributeSet !== undefined &&
                domElement.xmlDocument === false &&
                nodeType === 1 &&
                attributeSet.has("xlink:href") &&
                !attributeSet.has("href")) {
                const backendNodeId = backendNodeIds[index];
                svgQuery =
                    backendNodeId !== undefined ? { backendNodeId, nodeName } : null;
            }
            nodes.push({
                index: nodeIndex,
                parent_index: parent < 0 ? -1 : baseIndex + parent,
                node_type: nodeType,
                node_name: nodeName,
                node_value_length: nodeValue.length,
                attribute_names: attributeNames,
            });
            pendingMetadata.push({
                svgQuery,
                options: {
                    attributes,
                    // The BASE element itself resolves against the document fallback URL.
                    baseUrl: htmlTagName === "base" ? documentUrl : baseUrl,
                    documentUrl,
                    nodeIndex,
                    htmlTagName,
                    allowedOrigins,
                    ...domElement,
                },
            });
            if (pendingMetadata.length === DOM_METADATA_BATCH_SIZE ||
                index === nodeTypes.length - 1) {
                const metadata = yield* captureDomMetadata(pendingMetadata, completeness);
                urls.push(...metadata.urls);
                agentHints.push(...metadata.agentHints);
                excludedUrls += metadata.excludedUrls;
                unresolvedSvgNodes += metadata.unresolvedSvgNodes;
                pendingMetadata.length = 0;
            }
        }
        if (pendingMetadata.length > 0) {
            const metadata = yield* captureDomMetadata(pendingMetadata, completeness);
            urls.push(...metadata.urls);
            agentHints.push(...metadata.agentHints);
            excludedUrls += metadata.excludedUrls;
            unresolvedSvgNodes += metadata.unresolvedSvgNodes;
            pendingMetadata.length = 0;
        }
    }
    return {
        total,
        nodeValueLengthUnit: "utf16-code-units",
        nodes,
        urls,
        agentHints,
        excludedUrls,
        unresolvedSvgNodes,
    };
}
/** Skipped document facts also make their derived URL and hint inventory incomplete. */
export const excludeDocumentEvidence = (completeness, reason, count = 1) => {
    completeness?.exclude("dom", reason, count);
    completeness?.exclude("metadata", reason, count);
};
/** Admit DOMSnapshot documents one by one, counting each unusable entry. */
export const snapshotDocuments = (values, onInvalid) => values.flatMap((item) => {
    const document = recordValue(item);
    if (document === undefined)
        onInvalid(1);
    return document === undefined ? [] : [document];
});
function* captureDomMetadata(pending, completeness) {
    const queries = pending.flatMap(({ svgQuery }) => svgQuery == null ? [] : [svgQuery]);
    const kinds = queries.length > 0 ? yield queries : [];
    const urls = [];
    const agentHints = [];
    let queryIndex = 0;
    let unresolvedSvgNodes = 0;
    let excludedUrls = 0;
    for (const { options, svgQuery } of pending) {
        let svgElement = options.svgElement;
        if (svgQuery !== undefined) {
            const kind = svgQuery === null ? undefined : kinds[queryIndex++];
            svgElement = kind === true;
            if (kind === undefined) {
                unresolvedSvgNodes += 1;
                completeness?.exclude("metadata", "provider_unavailable");
            }
        }
        const metadata = domMetadata({ ...options, svgElement });
        for (const url of metadata.urls) {
            urls.push(url);
            if (url.destination_scope !== "approved") {
                excludedUrls += 1;
                completeness?.exclude("metadata", url.destination_scope === "outside_policy"
                    ? "disallowed_origin"
                    : "unsupported_url");
            }
        }
        agentHints.push(...metadata.agentHints);
    }
    return { urls, agentHints, unresolvedSvgNodes, excludedUrls };
}
export const captureAccessibility = (results, options) => {
    const all = results.flatMap(({ nodes: inventory }) => {
        const nodes = [];
        let malformedCount = 0;
        for (const entry of inventory) {
            const node = recordValue(entry);
            const nodeId = cdpStringValue(node?.nodeId);
            if (node === undefined ||
                nodeId === undefined ||
                nodeId.length === 0 ||
                typeof node.ignored !== "boolean") {
                malformedCount += 1;
                continue;
            }
            const parentId = cdpStringValue(node.parentId);
            if (node.parentId !== undefined &&
                (parentId === undefined || parentId.length === 0))
                malformedCount += 1;
            const childIds = Array.isArray(node.childIds)
                ? node.childIds.filter((childId) => typeof childId === "string" && childId.length > 0)
                : [];
            if (node.childIds !== undefined &&
                (!Array.isArray(node.childIds) ||
                    childIds.length !== node.childIds.length))
                malformedCount += 1;
            // Identity admission owns these facts. Projection and coverage consume
            // the same parsed IDs, including usable siblings of malformed fields.
            nodes.push({
                nodeId,
                parentId: parentId === undefined || parentId.length === 0 ? null : parentId,
                childIds,
                ignored: node.ignored,
                role: node.role,
                name: node.name,
                description: node.description,
                properties: node.properties,
            });
        }
        if (malformedCount > 0)
            options.completeness?.exclude("accessibility", "invalid_protocol_value", malformedCount);
        return nodes;
    });
    const nodeIds = new Set(all.map((node) => node.nodeId));
    let excludedFields = 0;
    const nodes = all.map((node) => {
        const captureText = (value) => {
            const raw = cdpStringValue(recordValue(value)?.value);
            if (raw === undefined)
                return null;
            if (!options.includeText) {
                excludedFields += 1;
                return null;
            }
            return raw;
        };
        return {
            node_id: node.nodeId,
            parent_id: node.parentId,
            role: axText(node.role),
            name: captureText(node.name),
            description: captureText(node.description),
            ignored: node.ignored,
            states: accessibilityStates(node.properties),
        };
    });
    return {
        total: all.length,
        nodes,
        hasUnobservedChildren: all.some((node) => node.childIds.some((childId) => !nodeIds.has(childId))),
        textCapture: {
            status: options.unavailable
                ? "unavailable"
                : !options.includeText
                    ? "not_approved"
                    : "included",
            retained_bytes: nodes.reduce((total, node) => total +
                Buffer.byteLength(node.name ?? "") +
                Buffer.byteLength(node.description ?? ""), 0),
            excluded_fields: excludedFields,
        },
    };
};
const ACCESSIBILITY_STATE_NAMES = new Set([
    "atomic",
    "autocomplete",
    "busy",
    "checked",
    "disabled",
    "editable",
    "expanded",
    "focusable",
    "focused",
    "hasPopup",
    "hidden",
    "invalid",
    "level",
    "live",
    "modal",
    "multiline",
    "multiselectable",
    "orientation",
    "pressed",
    "readonly",
    "required",
    "selected",
    "valuemax",
    "valuemin",
]);
const accessibilityStates = (value) => {
    const states = new Map();
    for (const property of recordsValue(value)) {
        const name = cdpStringValue(property.name);
        if (name === undefined || !ACCESSIBILITY_STATE_NAMES.has(name))
            continue;
        const raw = recordValue(property.value)?.value;
        const state = typeof raw === "boolean"
            ? raw
            : typeof raw === "number"
                ? numberValue(raw)
                : typeof raw === "string"
                    ? raw
                    : undefined;
        if (state !== undefined)
            states.set(name, state);
    }
    return [...states]
        .sort(([left], [right]) => compareUnicodeCodePoints(left, right))
        .map(([name, state]) => ({ name, value: state }));
};
const axText = (value) => cdpStringValue(recordValue(value)?.value) ?? null;
/** Interpret the element once using its resolved namespace, not its raw prefix. */
const domHtmlTagName = (nodeName, element) => element.xmlDocument === false
    ? nodeName.toLowerCase()
    : element.xmlDocument === true &&
        element.elementNamespace === XHTML_NAMESPACE
        ? (element.localName ?? "")
        : "";
// Chrome reads an SVG XLink href only when href itself is absent, and an
// empty href still wins. HTML keeps the literal attribute name `xlink:href`.
// XML uses any prefix bound to the XLink namespace. Both are stored as href.
const hrefAttributeValue = (pairs, attribute, options) => {
    const declared = pairs.get(attribute);
    if (declared !== undefined)
        return declared;
    if (attribute !== "href" || !options.svgElement)
        return undefined;
    return options.xmlDocument ? options.xlinkHref : pairs.get("xlink:href");
};
const domMetadata = (options) => {
    const { attributes, baseUrl, documentUrl, nodeIndex, htmlTagName, allowedOrigins, } = options;
    const pairs = new Map();
    for (const [name, value] of attributes) {
        // HTML keeps the first declaration; SVG/XML spelling stays case-sensitive.
        if (!pairs.has(name))
            pairs.set(name, value);
    }
    const tagName = htmlTagName;
    const urls = [];
    for (const attribute of domUrlAttributes) {
        const value = hrefAttributeValue(pairs, attribute, options);
        if (value === undefined)
            continue;
        // Chrome strips HTML whitespace for FORM.action, while submit controls
        // use the document URL only for an exactly empty formaction attribute.
        const usesDocumentUrl = (tagName === "form" &&
            attribute === "action" &&
            /^[\t\n\f\r ]*$/u.test(value)) ||
            ((tagName === "button" || tagName === "input") &&
                attribute === "formaction" &&
                value === "");
        const destination = domDestination(usesDocumentUrl ? documentUrl : value, baseUrl, allowedOrigins);
        urls.push({
            node_index: nodeIndex,
            attribute,
            url: destination.url,
            destination_scope: destination.scope,
        });
    }
    // HTML link types form a set per element, separated by ASCII whitespace.
    const rel = [
        ...new Set((pairs.get("rel") ?? "")
            .toLowerCase()
            .split(/[\t\n\f\r ]+/u)
            .filter((value) => agentRelValues.includes(value))),
    ];
    const href = urls.find(({ attribute }) => attribute === "href")?.url ?? null;
    const agentHints = tagName === "link" && rel.length > 0
        ? rel.map((declaration) => ({
            mechanism: "dom_link_rel",
            declaration,
            url: href,
            trust: "page-declared-untrusted",
        }))
        : [];
    return { urls, agentHints };
};
const domDestination = (value, baseUrl, allowedOrigins) => {
    try {
        const parsed = new URL(value, baseUrl);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
            return { url: null, scope: "unsupported" };
        if (!allowedOrigins.has(parsed.origin))
            return { url: null, scope: "outside_policy" };
        return {
            url: allowedSanitizedUrl(parsed.href, allowedOrigins)?.url ?? null,
            scope: "approved",
        };
    }
    catch (cause) {
        // Unparseable URLs are out of scope, not failures.
        void cause;
        return { url: null, scope: "unsupported" };
    }
};
const domUrlAttributes = [
    "href",
    "src",
    "action",
    "formaction",
    "poster",
];
const agentRelValues = ["mcp", "model-context", "ai-plugin", "service-desc"];
