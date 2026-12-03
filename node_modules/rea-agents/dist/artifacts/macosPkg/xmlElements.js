const ELEMENT_NODE = 1;
export const isXmlElement = (node) => node !== null && node.nodeType === ELEMENT_NODE;
/** Direct child elements with `tagName`, in document order. */
export const childElements = (element, tagName) => {
    const children = [];
    for (const node of Array.from(element.childNodes)) {
        if (!isXmlElement(node))
            continue;
        if (tagName !== undefined && node.tagName !== tagName)
            continue;
        children.push(node);
    }
    return children;
};
export const childElement = (element, tagName) => childElements(element, tagName)[0];
export const childText = (element, tagName) => {
    const child = childElement(element, tagName);
    if (child === undefined)
        return undefined;
    const text = child.textContent;
    return text === null ? undefined : text;
};
export const attributeOf = (element, name) => {
    const value = element.getAttribute(name);
    return value === "" ? null : value;
};
