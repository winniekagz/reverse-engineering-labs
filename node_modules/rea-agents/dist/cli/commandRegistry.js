import { cliCommandFor } from "../contracts/cliCommandNames.js";
import { optionFlagName } from "./optionFields.js";
const registries = new WeakMap();
/**
 * Register one command: record it in REA's command table, in registration
 * order. The dispatcher reads this table; every command is registered here.
 */
export const registerCliCommand = (cli, name, definition, registration = {}) => {
    let registry = registries.get(cli);
    if (registry === undefined) {
        registry = { entries: [], byName: new Map() };
        registries.set(cli, registry);
    }
    if (registry.byName.has(name))
        throw new Error(`CLI command ${name} is registered twice`);
    const entry = {
        name,
        definition: definition,
        operations: registration.operations ?? [],
        source: registration.source ?? { kind: "host" },
    };
    registry.entries.push(entry);
    operationCommandIndexes.delete(registry.entries);
    registry.byName.set(name, entry);
};
/** Commands registered on this CLI, in registration order. */
export const cliCommands = (cli) => registries.get(cli)?.entries ?? [];
/** Resolve a command identity from the same records the dispatcher serves. */
export const cliCommand = (cli, name) => registries.get(cli)?.byName.get(name);
/**
 * The operations one contract description runs: its own contract, the
 * contract that opens its session target, and the source of its Evidence
 * targets, each with the flags this command gives its fields.
 */
export const contractDescriptionOperations = (description, options = {}) => {
    const { sessionTarget, evidenceTargets } = description;
    return [
        {
            name: description.contract.name,
            flags: description.inputBinding?.flags ?? {},
            ...(options.selector === undefined ? {} : { selector: options.selector }),
        },
        ...(sessionTarget?.opening === undefined
            ? []
            : [
                {
                    name: sessionTarget.opening,
                    flags: Object.fromEntries(sessionTarget.options.map(({ field, key }) => [
                        field,
                        `--${optionFlagName(key)}`,
                    ])),
                },
            ]),
        ...(evidenceTargets === undefined
            ? []
            : [{ name: evidenceTargets.source, flags: evidenceTargets.sourceFlags }]),
    ];
};
/** Merge operation lists, keeping the first entry of each operation. */
export const distinctOperations = (operations) => {
    const seen = new Set();
    return operations.filter(({ name }) => !seen.has(name) && seen.add(name));
};
/**
 * Contract operations the command itself answers, excluding the session-target
 * opener and any Evidence-target source operation it runs first.
 */
export const commandOwnOperations = (entry) => {
    const { source, operations } = entry;
    if (source.kind === "contract") {
        const opening = source.description.sessionTarget?.opening;
        const targetSource = source.description.evidenceTargets?.source;
        return operations.filter(({ name }) => name !== opening && name !== targetSource);
    }
    if (source.kind === "routed") {
        const own = new Set(source.descriptions.map((description) => description.contract.name));
        return operations.filter(({ name }) => own.has(name));
    }
    if (source.kind === "document") {
        const opening = source.description.sessionTarget?.opening;
        return operations.filter(({ name }) => name !== opening);
    }
    return operations;
};
const operationCommandIndexes = new WeakMap();
const getOperationCommandIndex = (entries) => {
    let cached = operationCommandIndexes.get(entries);
    if (cached !== undefined)
        return cached;
    const canonical = new Map();
    const contractPrimary = new Map();
    const contractSecondary = new Map();
    const otherMatch = new Map();
    for (const entry of entries) {
        const own = commandOwnOperations(entry);
        const primaryName = own[0]?.name;
        for (let index = 0; index < own.length; index += 1) {
            const matched = own[index];
            const opName = matched.name;
            const command = matched.selector === undefined
                ? entry.name
                : `${entry.name} ${matched.selector}`;
            if (entry.name === cliCommandFor(opName) && !canonical.has(opName))
                canonical.set(opName, command);
            if (entry.source.kind === "contract") {
                if (primaryName === opName) {
                    if (!contractPrimary.has(opName))
                        contractPrimary.set(opName, command);
                }
                else if (!contractSecondary.has(opName)) {
                    contractSecondary.set(opName, command);
                }
            }
            else if (!otherMatch.has(opName)) {
                otherMatch.set(opName, command);
            }
        }
    }
    cached = { canonical, contractPrimary, contractSecondary, otherMatch };
    operationCommandIndexes.set(entries, cached);
    return cached;
};
/**
 * The CLI command spelling (`rea <command>`) that runs a contract operation,
 * or undefined when no CLI command answers it. Prefers the canonical
 * single-contract command, then a contract command whose own operations start
 * with or include it, then any other registered command whose own operations
 * include it.
 */
export const cliCommandForOperation = (operation, entries, cliName, recordedCommands) => {
    const index = getOperationCommandIndex(entries);
    const direct = index.canonical.get(operation);
    if (direct !== undefined)
        return `${cliName} ${direct}`;
    const canonical = cliCommandFor(operation);
    if (recordedCommands !== undefined &&
        Object.hasOwn(recordedCommands, canonical))
        return `${cliName} ${canonical}`;
    const selected = index.contractPrimary.get(operation) ??
        index.contractSecondary.get(operation) ??
        index.otherMatch.get(operation);
    return selected === undefined ? undefined : `${cliName} ${selected}`;
};
