import { appendToMapList } from "../appendToMapList.js";
import { isSuccessfulHttpStatus } from "../httpResponseStatus.js";
import { isRecord } from "../../kernel/isRecord.js";
import { escapeJsonPointerToken, jsonPointerTokens } from "../jsonPointer.js";
import { iterateUrlQueryParameters, parseUrlQueryParameterNames, } from "../recordedTransportUrl.js";
import { compareUnicodeCodePoints } from "../unicodeCodePointOrder.js";
import { equalJsonValues as same } from "../jsonValue.js";
import { respellClock, } from "./environmentStateWriteValues.js";
import { ENTRY_BYTES, textBytes } from "./webNetworkRouteTemplates.js";
import { counterAt, withCounter } from "./environmentStateCounters.js";
export const requestLine = (record) => record.path + (record.query ?? "");
export const requestJson = (body) => body.kind === "json" ? body.value : undefined;
/**
 * Recorded response text, and a document value rendered back to JSON, stay within this many UTF-8
 * bytes. A larger recorded body is not parsed; a parsed value whose JSON rendering exceeds it stays
 * a recorded replay (`rendered-oversize`) rather than a document the server would have to refuse.
 */
export const STATE_BODY_LIMIT_BYTES = 256 * 1024;
/** A query parameter that asks for some fields only (`fields`, `fields[...]`, `select`, `$select`). */
export const isProjectionParameter = (name) => {
    const lower = name.toLowerCase();
    return (lower === "fields" ||
        lower.startsWith("fields[") ||
        lower === "select" ||
        lower === "$select");
};
/** Whether a recorded query string names a projection parameter. */
export const projectsFields = (query) => {
    for (const name of parseUrlQueryParameterNames(query ?? ""))
        if (isProjectionParameter(name))
            return true;
    return false;
};
/** Whether a recorded query asks for some fields only: a projection parameter with a value other than `*`, which asks for all. */
export const selectsSomeFields = (query) => {
    for (const [name, value] of iterateUrlQueryParameters(query ?? ""))
        if (isProjectionParameter(name) && value !== "*")
            return true;
    return false;
};
/** Members an application sets `true` on an entity it has soft-deleted but still answers for by id. */
export const DELETED_FLAGS = ["deleted", "isDeleted", "is_deleted"];
/** The member an item read's object sets `true` to mark the entity soft-deleted, if it does. */
export const deletedFlag = (object) => isObject(object)
    ? DELETED_FLAGS.find((name) => ownMember(object, name) === true)
    : undefined;
/** Whether an item read's object is one the application has soft-deleted, which says the entity is gone. */
export const markedDeleted = (object) => deletedFlag(object) !== undefined;
/** Whether a value lists the items' values of a field, in their order. */
export const listsIds = (value, items, field) => Array.isArray(value) &&
    value.length === items.length &&
    items.every((item, index) => {
        const id = ownMember(item, field);
        return id !== undefined && same(value[index], id);
    });
/** Whether a list view answers on a checked line with every entity of the collection. */
export const listsAll = (view, ordinal) => view.membership === "all" ||
    (view.all_record_ordinals?.includes(ordinal) ?? false);
/** The checked lines a list view answers with every entity of the collection. */
export const allLines = (view) => view.membership === "all"
    ? view.checked_record_ordinals
    : (view.all_record_ordinals ?? []);
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
/** HTTP safe methods share read-only classification across state and MCP views. */
export const isSafeHttpMethod = (method) => method === "GET" ||
    method === "HEAD" ||
    method === "OPTIONS" ||
    method === "TRACE";
/** A POST whose path names one of these segments queries state rather than changing it. */
export const QUERY_SEGMENTS = new Set([
    "search",
    "query",
    "list",
    "find",
    "fuzzy",
    "lookup",
    "count",
    "aggregate",
    "stats",
    "_search",
    "_count",
    "_msearch",
]);
/** Identity field names tried, in order, when no path parameter proves one. */
export const IDENTITY_NAMES = [
    "id",
    "uid",
    "uuid",
    "_id",
    "ID",
    "UID",
    "Id",
    "guid",
    "key",
    "slug",
    "name",
];
const VERSION_SEGMENT = /^v\d+(?:\.\d+)*$/u;
export const segmentsOf = (path) => {
    const segments = path.split("/");
    if (segments[0] === "")
        segments.shift();
    if (segments.at(-1) === "")
        segments.pop();
    return segments;
};
export const isParam = (segment) => segment.startsWith("{") && segment.endsWith("}");
export const isObject = (value) => isRecord(value);
export const scalarText = (value) => typeof value === "string"
    ? value
    : typeof value === "number"
        ? String(value)
        : undefined;
/** A JSON dictionary lookup observes only its own members, preserving absent fields. */
export const ownMember = (object, member) => object !== undefined && Object.hasOwn(object, member)
    ? object[member]
    : undefined;
/** Write one JSON member without interpreting its name as an inherited setter. */
export const setOwnMember = (object, member, value) => {
    Object.defineProperty(object, member, {
        value,
        enumerable: true,
        configurable: true,
        writable: true,
    });
};
export { same };
/** A path segment percent-decoded, or as written when it does not decode. */
export const decodedSegment = (segment) => {
    try {
        return decodeURIComponent(segment);
    }
    catch {
        return segment;
    }
};
/**
 * Whether two path spellings name one segment: they are equal, or either decodes once to the other.
 * Decoding both would make `book%2531` match `book1`.
 */
export const pathSegmentMatches = (segment, value) => segment === value ||
    decodedSegment(segment) === value ||
    decodedSegment(value) === segment;
/** How many supplied segments a held collection matches verbatim, when it matches the call under the path rule. */
export const collectionMatch = (collection, segments) => {
    const held = segmentsOf(collection);
    if (held.length !== segments.length)
        return undefined;
    let verbatim = 0;
    for (const [index, { text, supplied }] of segments.entries()) {
        const segment = held[index];
        if (supplied ? !pathSegmentMatches(segment, text) : segment !== text)
            return undefined;
        if (supplied && segment === text)
            verbatim += 1;
    }
    return verbatim;
};
/** The collection a create writes: the candidate with the most verbatim supplied segments, the earliest on a tie, else the call with each supplied segment encoded. */
export const selectedCollection = (segments, candidates) => {
    let chosen;
    let verbatim = -1;
    for (const collection of candidates) {
        const matched = collectionMatch(collection, segments);
        if (matched !== undefined && matched > verbatim) {
            chosen = collection;
            verbatim = matched;
        }
    }
    return (chosen ??
        `/${segments
            .map(({ text, supplied }) => (supplied ? encodeURIComponent(text) : text))
            .join("/")}`);
};
/** The decoded final path segment, which an item request names its entity by. */
export const lastSegmentValue = (path) => decodedSegment(segmentsOf(path).at(-1) ?? "");
/** A path's segments, preserving repeated separators; one trailing slash names the same collection. */
export const normalizedPath = (path) => `/${segmentsOf(path).join("/")}`;
/** An item record's collection is its path without the identity segment; a list record's is its path. */
export const collectionPathOf = (record, item) => item
    ? `/${segmentsOf(record.path).slice(0, -1).join("/")}`
    : normalizedPath(record.path);
/** A POST whose path names a query segment observes state rather than changing it. */
export const isQueryPost = (method, path) => method === "POST" &&
    segmentsOf(path).some((segment) => QUERY_SEGMENTS.has(segment.toLowerCase()));
/** Whether a request with this method and path may change state: a write method that is not a query POST. */
export const changesState = (method, path) => WRITE_METHODS.has(method) && !isQueryPost(method, path);
/** A 2xx record: the only status whose response shows what a request did. */
export const succeeded = (record) => isSuccessfulHttpStatus(record.status);
/** Whether a record may change state: a successful or unanswered request that `changesState` names. */
export const isStateWrite = (record) => changesState(record.method, record.path) &&
    (record.status === null || (record.status >= 200 && record.status < 400));
/** Index possible write interference without inventing completion for unknown intervals. */
export const writeSpanIndex = (writes, chronology) => {
    const reach = [];
    const starts = [];
    let maximum;
    let unknown = false;
    for (const write of writes) {
        const end = chronology.endMs(write);
        if (end === undefined)
            unknown = true;
        else
            maximum = maximum === undefined ? end : Math.max(maximum, end);
        reach.push(unknown ? undefined : maximum);
        starts.push(chronology.startMs(write));
    }
    return (earlier, later) => {
        const beginning = chronology.startMs(earlier);
        const ending = chronology.endMs(later);
        let low = 0;
        let high = writes.length;
        while (low < high) {
            const middle = (low + high) >>> 1;
            const end = reach[middle];
            if (beginning === undefined || end === undefined || end > beginning)
                high = middle;
            else
                low = middle + 1;
        }
        const start = starts[low];
        return low < writes.length &&
            (ending === undefined || start === undefined || start < ending)
            ? low
            : undefined;
    };
};
/** Whether a write may overlap the span; unknown completion cannot prove absence. */
export const writeSpanCheck = (writes, chronology) => {
    const index = writeSpanIndex(writes, chronology);
    return (earlier, later) => index(earlier, later) !== undefined;
};
/** Literal leading segments shared by every template with the same first segment: each path's API base. */
export const apiBaseLengths = (templates) => {
    const groups = new Map();
    for (const template of templates) {
        const segments = segmentsOf(template);
        const first = segments[0] ?? "";
        appendToMapList(groups, first, segments);
    }
    return new Map([...groups.entries()].map(([first, members]) => {
        const head = members[0] ?? [];
        let length = 0;
        while (length < head.length &&
            !isParam(head[length]) &&
            members.every((segments) => segments[length] === head[length]))
            length += 1;
        return [first, length];
    }));
};
/** The path's API base, then any version segments, then one segment: the scope a write may affect. */
export const rootOf = (path, bases) => {
    const segments = segmentsOf(path);
    let end = Math.min(bases.get(segments[0] ?? "") ?? 0, segments.length);
    while (end < segments.length && VERSION_SEGMENT.test(segments[end]))
        end += 1;
    return segments.slice(0, end + 1);
};
/** Value bytes as retained state, charged before a value is kept. */
export const stateValueRetentionBytes = (value) => {
    if (typeof value === "string")
        return textBytes(value.length);
    if (Array.isArray(value))
        return value.reduce((sum, item) => sum + stateValueRetentionBytes(item), ENTRY_BYTES);
    if (isObject(value))
        return Object.entries(value).reduce((sum, [name, item]) => sum + textBytes(name.length) + stateValueRetentionBytes(item), ENTRY_BYTES);
    return ENTRY_BYTES;
};
export const pointerTo = (name) => `/${escapeJsonPointerToken(name)}`;
const memberOf = (body, name) => isObject(body) ? ownMember(body, name) : undefined;
/** The element of a one-element array. */
const soleElement = (value) => Array.isArray(value) && value.length === 1 ? value[0] : undefined;
/** The value at a pointer: the root, one member, or element 0 of a one-element array at the root or in one member. */
export const at = (body, pointer) => {
    const [first, second, ...rest] = jsonPointerTokens(pointer);
    if (first === undefined)
        return body;
    if (second !== undefined)
        return second === "0" && rest.length === 0
            ? soleElement(memberOf(body, first))
            : undefined;
    return Array.isArray(body)
        ? first === "0"
            ? soleElement(body)
            : undefined
        : memberOf(body, first);
};
/** A copy of `body` with the value `at` reads at the pointer replaced; unchanged when it reads none. */
export const replaceAt = (body, pointer, value) => {
    const [first, second] = jsonPointerTokens(pointer);
    if (first === undefined)
        return value;
    if (at(body, pointer) === undefined)
        return body;
    if (!isObject(body))
        return [value];
    const replaced = second === undefined ? value : [value];
    return Object.fromEntries(Object.entries(body).map(([key, item]) => [
        key,
        key === first ? replaced : item,
    ]));
};
const matchingKeys = (object, value) => Object.keys(object).filter((key) => scalarText(object[key]) === value);
/** Candidate entity objects at the first matching envelope tier. A known identity field constrains admission before choosing a tier; multiple candidates remain ambiguous. */
export const locateItems = (body, value, idField) => {
    const located = (object, pointer, named = false) => {
        const keys = isObject(object)
            ? matchingKeys(object, value).filter((key) => idField !== undefined
                ? key === idField
                : !named || IDENTITY_NAMES.includes(key))
            : [];
        return keys.length > 0 ? [{ pointer, keys }] : [];
    };
    const members = isObject(body) ? Object.entries(body) : [];
    // Objects take precedence; an array element needs an identity name, since a filtered list may
    // answer with one element that repeats its parent's value.
    const tiers = [
        located(body, ""),
        members.flatMap(([name, item]) => located(item, pointerTo(name))),
        located(soleElement(body), "/0", true),
        members.flatMap(([name, item]) => located(soleElement(item), `${pointerTo(name)}/0`, true)),
    ];
    return tiers.find((tier) => tier.length > 0) ?? [];
};
/** The unique entity object at the first matching envelope tier; absent or ambiguous otherwise. */
export const locateItem = (body, value, idField) => {
    const candidates = locateItems(body, value, idField);
    return candidates.length === 1 ? candidates[0] : undefined;
};
/** Whether every item carries `name` as a distinct string or number. */
export const identifies = (items, name) => {
    // Stop at the first missing or repeated value, so a sparse list costs one read per field.
    const seen = new Set();
    for (const item of items) {
        const value = scalarText(ownMember(item, name));
        if (value === undefined || seen.has(value))
            return false;
        seen.add(value);
    }
    return true;
};
/** Fields ending in one of these may identify listed items that no identity name identifies. */
const IDENTITY_SUFFIX = /(?:Id|_id)$/u;
/** Keys of the first item, in its order, that end like an identity field and identify every item. */
const suffixIdentities = (items) => Object.keys(items[0] ?? {}).filter((name) => IDENTITY_SUFFIX.test(name) &&
    !IDENTITY_NAMES.includes(name) &&
    identifies(items, name));
/** Fields that identify every listed item, in precedence order: identity names, then suffix-named fields. */
export const identityCandidates = (items) => [
    ...IDENTITY_NAMES.filter((name) => identifies(items, name)),
    ...suffixIdentities(items),
];
/** The array of entity objects a list response carries, at the root or in one property of an envelope that is not itself an entity. */
export const locateList = (body, idField) => {
    if (Array.isArray(body))
        return body.every(isObject) ? "" : undefined;
    if (!isObject(body) ||
        IDENTITY_NAMES.some((name) => scalarText(ownMember(body, name)) !== undefined))
        return undefined;
    const arrays = Object.entries(body).filter((entry) => Array.isArray(entry[1]) && entry[1].every(isObject));
    const carrying = (test) => arrays.filter(([, items]) => items.length > 0 && test(items));
    // Identity names take precedence over suffix-named fields, which need two items to show
    // distinct values; with neither, the one array of objects.
    const tiers = idField === undefined
        ? [
            carrying((items) => IDENTITY_NAMES.some((name) => identifies(items, name))),
            carrying((items) => items.length > 1 && suffixIdentities(items).length > 0),
            arrays,
        ]
        : [carrying((items) => identifies(items, idField)), arrays];
    const chosen = tiers.find((entries) => entries.length > 0);
    return chosen?.length === 1 ? pointerTo(chosen[0][0]) : undefined;
};
export const listItems = (body, pointer) => {
    const items = at(body, pointer);
    return Array.isArray(items) && items.every(isObject) ? items : undefined;
};
/** An observed item count, retaining the original value separately for rendering. */
export const recordedItemCount = (value) => {
    if (typeof value === "number")
        return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
    if (typeof value === "string" && /^\d+$/u.test(value)) {
        const number = Number(value);
        return Number.isSafeInteger(number) ? number : undefined;
    }
    return undefined;
};
/** Spell a changed count with the recorded numeric/string type and digit width. */
export const formatItemCount = (count, observed) => typeof observed === "string"
    ? String(count).padStart(observed.length, "0")
    : count;
/** One entity as a view shows it: the view's fields it has, view-specific values first; volatile fields take `observed` values when given. */
export const renderStateEntity = (entity, view, volatileFields, observed) => {
    const own = entity.view_fields.find((candidate) => candidate.tool === view.tool)
        ?.fields ?? {};
    const formats = view.clock_formats ?? {};
    const nested = view.nested_fields ?? {};
    const sorted = new Set(view.sorted_arrays);
    return Object.fromEntries(view.fields.flatMap((name) => {
        const source = observed !== undefined && volatileFields.has(name)
            ? observed
            : Object.hasOwn(own, name)
                ? own
                : entity.fields;
        if (!Object.hasOwn(source, name))
            return [];
        // A stored value the view never recorded, such as a written one, takes the view's spelling and keys.
        const value = source !== entity.fields
            ? source[name]
            : Object.hasOwn(formats, name)
                ? respellClock(source[name], formats[name])
                : Object.hasOwn(nested, name)
                    ? shownKeys(source[name], nested[name])
                    : source[name];
        return [[name, sorted.has(name) ? inSetOrder(value) : value]];
    }));
};
/** An object with only the keys a view shows of it, in the view's order; any other value as it is. */
const shownKeys = (value, keys) => isObject(value)
    ? Object.fromEntries(keys.flatMap((key) => Object.hasOwn(value, key) ? [[key, value[key]]] : []))
    : value;
/** Whether a value is an array of strings. */
export const isStringArray = (value) => Array.isArray(value) && value.every((item) => typeof item === "string");
/** A string array in code-point order, as a view that keeps the field as a set lists it; any other value as it is. */
const inSetOrder = (value) => isStringArray(value) ? value.toSorted(compareUnicodeCodePoints) : value;
/** The fields every recording of a view carried that the entity, as serving renders it, lacks; serving refuses to answer with such an entity. */
export const missingRequiredFields = (entity, view, volatileFields) => {
    const shown = renderStateEntity(entity, view, volatileFields);
    return view.required_fields.filter((name) => !Object.hasOwn(shown, name));
};
/**
 * A list response rendered from `base`: its array replaced by `items`, and set to their number each counter that
 * counted the items `base` listed; one that did not, such as a partial page's total, keeps its recorded value. Each
 * member that listed the ids of the items `base` listed lists theirs, unless `items` are a page of more matches.
 */
export const renderStateList = (view, base, items, whole = true) => {
    const shown = listItems(base, view.pointer);
    const listed = shown?.length;
    const counted = view.counters.reduce((body, name) => {
        const observed = counterAt(base, name);
        if (listed === undefined || recordedItemCount(observed) !== listed)
            return body;
        return withCounter(body, name, formatItemCount(items.length, observed));
    }, replaceAt(base, view.pointer, [...items]));
    if (!whole || shown === undefined || !isObject(counted))
        return counted;
    const lists = (view.listed_ids ?? []).filter(({ member, field }) => isObject(base) &&
        listsIds(ownMember(base, member), shown, field) &&
        items.every((item) => ownMember(item, field) !== undefined));
    if (lists.length === 0)
        return counted;
    const body = { ...counted };
    for (const { member, field } of lists)
        setOwnMember(body, member, items.map((item) => ownMember(item, field)));
    return body;
};
