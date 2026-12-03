import * as t from "@babel/types";
import { semanticMemberChain, staticJavaScriptTruthiness, staticObjectPropertyReader, unwrapJavaScriptExpression, } from "./javascriptAstValues.js";
import { bindingPathOnlyEscapesAtLaterIteratorEffects, capturedBindingPathMayHaveChanged, hasRecordedReferenceEffects, opaqueCodeMayRebindBinding, } from "./javascriptSemanticEffectLog.js";
import { semanticBindingPrecedesCapture } from "./javascriptSemanticMutationInitializers.js";
import { semanticArrayIndex } from "./javascriptSemanticPropertyPaths.js";
import { isLexicalPatternDeclaration, semanticKnownArrayIteration, } from "./javascriptSemanticReferenceSources.js";
import { semanticArrayLiteralSlots } from "./javascriptSemanticArrayLayout.js";
import { semanticSlotAtPath } from "./javascriptSemanticSlots.js";
import { evaluateSemanticExpression } from "./javascriptSemanticValues.js";
import { resolveSemanticBindingState, semanticStableInitializer, } from "./javascriptSemanticState.js";
/** A proved own slot yields its initializer's result, even if that result is null. */
export const isKnownDefinedSource = (node) => node !== undefined &&
    (t.isLiteral(node) ||
        t.isObjectMethod(node) ||
        staticJavaScriptTruthiness(node) === true);
/** Prove a direct data slot in its source at the time of the read. */
export const createSemanticReadPresenceQuery = (state) => {
    const readers = new WeakMap();
    const constAliasOrigins = new WeakMap();
    const constAliasOrigin = (initial) => {
        const pending = [];
        let binding = initial;
        let origin = constAliasOrigins.get(binding);
        while (origin === undefined) {
            pending.push(binding);
            const initializer = semanticStableInitializer(binding, state);
            if (binding.mutable ||
                !binding.declarationKinds.has("const") ||
                initializer === undefined ||
                initializer.projection.length !== 0 ||
                binding.referenceInitializers.length !== 0) {
                origin = null;
                break;
            }
            const value = unwrapJavaScriptExpression(initializer.node).node;
            if (!t.isIdentifier(value)) {
                origin = { binding, value };
                break;
            }
            const target = resolveSemanticBindingState(state, value, value.name);
            // Each accepted alias captures an already initialized const in this
            // activation, so the walk strictly precedes the last initializer read.
            if (target === undefined ||
                !semanticBindingPrecedesCapture(target, initializer.node, state.parentsByNode) ||
                opaqueCodeMayRebindBinding(target, state, initializer.node)) {
                origin = null;
                break;
            }
            binding = target;
            origin = constAliasOrigins.get(binding);
        }
        for (const visited of pending)
            constAliasOrigins.set(visited, origin);
        return origin ?? undefined;
    };
    const ownDataAtPath = (value, path, from = 0) => {
        let receiver = value;
        for (let index = from; index < path.length; index += 1) {
            const key = path[index];
            if (!t.isObjectExpression(receiver))
                return undefined;
            let read = readers.get(receiver);
            if (read === undefined) {
                read = staticObjectPropertyReader(receiver);
                readers.set(receiver, read);
            }
            const property = read(key);
            if (property.status !== "explicit")
                return undefined;
            receiver = unwrapJavaScriptExpression(property.value).node;
        }
        return receiver;
    };
    return (bindingId, capture, destructuring) => {
        const binding = bindingId === null ? undefined : state.bindingsById.get(bindingId);
        const initializer = binding?.initializers[0];
        if (!state.memberMutationFactsComplete ||
            binding === undefined ||
            initializer === undefined ||
            initializer.projection.length !== 0 ||
            binding.referenceInitializers.length !== 0 ||
            state.conditionallySkippedExpressions.has(initializer.node) ||
            !semanticBindingPrecedesCapture(binding, capture, state.parentsByNode) ||
            opaqueCodeMayRebindBinding(binding, state, capture))
            return undefined;
        const initialValue = unwrapJavaScriptExpression(initializer.node).node;
        const origin = t.isIdentifier(initialValue)
            ? constAliasOrigin(binding)
            : { binding, value: initialValue };
        if (origin === undefined ||
            (destructuring?.proveNestedCompletion !== true &&
                !hasRecordedReferenceEffects(origin.binding, state)) ||
            (origin.binding !== binding &&
                !semanticBindingPrecedesCapture(origin.binding, capture, state.parentsByNode)))
            return undefined;
        const { value } = origin;
        let rhsSnapshot;
        const arraySlots = (literal, arrayPath, fromRhs, acquisition) => {
            rhsSnapshot ??= evaluateSemanticExpression(capture, state, capture, "query");
            const selectedArray = semanticSlotAtPath(rhsSnapshot, fromRhs);
            const array = selectedArray.value;
            if (selectedArray.presence !== "present" ||
                array.status !== "array" ||
                array.unknownItems ||
                (acquisition !== undefined &&
                    !semanticKnownArrayIteration(array, state, acquisition)))
                return undefined;
            const elements = semanticArrayLiteralSlots(literal, state);
            if (elements === undefined)
                return undefined;
            return (path, beforeIterator) => {
                if (beforeIterator !== undefined ||
                    (fromRhs.length > 0 && path.length !== arrayPath.length + 1))
                    return undefined;
                const key = path[arrayPath.length];
                if (key === undefined)
                    return undefined;
                const index = semanticArrayIndex(key);
                if (index === null)
                    return undefined;
                const slot = array.items[index];
                const element = elements[index];
                if (slot?.name !== key ||
                    slot.presence !== "present" ||
                    element == null)
                    return undefined;
                const selected = ownDataAtPath(unwrapJavaScriptExpression(element).node, path, arrayPath.length + 1);
                return selected === undefined ||
                    capturedBindingPathMayHaveChanged(origin.binding, path, capture, state)
                    ? undefined
                    : selected;
            };
        };
        // Object patterns read numeric own data directly, even through a
        // projected receiver. Array patterns also acquire a native iterator.
        if (destructuring !== undefined) {
            const literal = ownDataAtPath(value, destructuring.path);
            if (t.isArrayExpression(literal)) {
                const read = arraySlots(literal, destructuring.path, [], destructuring.selection === "array-iterator" ? capture : undefined);
                return read === undefined
                    ? undefined
                    : { read, readNestedArray: arraySlots };
            }
            if (destructuring.selection === "array-iterator")
                return undefined;
        }
        if (!t.isObjectExpression(value))
            return undefined;
        const read = (path, beforeIterator) => {
            if (path.length === 0)
                return undefined;
            const selected = ownDataAtPath(value, path);
            if (selected === undefined)
                return undefined;
            const stillPresent = beforeIterator === undefined
                ? !capturedBindingPathMayHaveChanged(origin.binding, path, capture, state)
                : bindingPathOnlyEscapesAtLaterIteratorEffects(origin.binding, path, beforeIterator, state);
            return stillPresent ? selected : undefined;
        };
        return { read, readNestedArray: arraySlots };
    };
};
/** Check first default guards against the completed conservative effect inventory. */
export function* semanticInactiveFirstDefaultWritesSteps(state, defaults) {
    if (defaults.size === 0)
        return [];
    const inactive = [];
    const readPresence = createSemanticReadPresenceQuery(state);
    let index = 0;
    for (const [declarator, pattern] of defaults) {
        if (index++ % 64 === 0)
            yield;
        const capture = declarator.init;
        const effect = unwrapJavaScriptExpression(pattern.right).node;
        if (!isLexicalPatternDeclaration(declarator, state) ||
            !t.isIdentifier(capture) ||
            !t.isIdentifier(pattern.left) ||
            !t.isAssignmentExpression(effect, { operator: "=" }) ||
            !t.isMemberExpression(effect.left))
            continue;
        const receiver = semanticMemberChain(effect.left)?.root;
        const binding = resolveSemanticBindingState(state, capture, capture.name);
        if (binding === undefined ||
            !t.isIdentifier(receiver) ||
            resolveSemanticBindingState(state, receiver, receiver.name) !== binding)
            continue;
        const guard = readPresence(binding.bindingId, capture, {
            path: [],
            selection: "array-iterator",
        })?.read(["0"]);
        if (isKnownDefinedSource(guard))
            inactive.push(effect);
    }
    return inactive;
}
