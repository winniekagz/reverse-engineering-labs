import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";
import { init_optionFields, optionFlagName } from "./optionFields-Bfc8gcc1.js";
import { cliCommandFor, init_cliCommandNames } from "./cliCommandNames-CNv-0f2v.js";

// dist/cli/commandRegistry.js
var registries, registerCliCommand, cliCommands, cliCommand, contractDescriptionOperations, distinctOperations, commandOwnOperations, operationCommandIndexes, getOperationCommandIndex, cliCommandForOperation;
function init_commandRegistry() {
	return (init_commandRegistry = __esmMin((() => {
		init_cliCommandNames();
		init_optionFields();
		registries = new WeakMap();
		registerCliCommand = (cli, name, definition, registration = {}) => {
			let registry = registries.get(cli);
			if (registry === undefined) {
				registry = {
					entries: [],
					byName: new Map()
				};
				registries.set(cli, registry);
			}
			if (registry.byName.has(name)) throw new Error(`CLI command ${name} is registered twice`);
			const entry = {
				name,
				definition,
				operations: registration.operations ?? [],
				source: registration.source ?? { kind: "host" }
			};
			registry.entries.push(entry);
			operationCommandIndexes.delete(registry.entries);
			registry.byName.set(name, entry);
		};
		cliCommands = (cli) => registries.get(cli)?.entries ?? [];
		cliCommand = (cli, name) => registries.get(cli)?.byName.get(name);
		contractDescriptionOperations = (description, options = {}) => {
			const { sessionTarget, evidenceTargets } = description;
			return [
				{
					name: description.contract.name,
					flags: description.inputBinding?.flags ?? {},
					...options.selector === undefined ? {} : { selector: options.selector }
				},
				...sessionTarget?.opening === undefined ? [] : [{
					name: sessionTarget.opening,
					flags: Object.fromEntries(sessionTarget.options.map(({ field, key }) => [field, `--${optionFlagName(key)}`]))
				}],
				...evidenceTargets === undefined ? [] : [{
					name: evidenceTargets.source,
					flags: evidenceTargets.sourceFlags
				}]
			];
		};
		distinctOperations = (operations) => {
			const seen = new Set();
			return operations.filter(({ name }) => !seen.has(name) && seen.add(name));
		};
		commandOwnOperations = (entry) => {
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
		operationCommandIndexes = new WeakMap();
		getOperationCommandIndex = (entries) => {
			let cached = operationCommandIndexes.get(entries);
			if (cached !== undefined) return cached;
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
					const command = matched.selector === undefined ? entry.name : `${entry.name} ${matched.selector}`;
					if (entry.name === cliCommandFor(opName) && !canonical.has(opName)) canonical.set(opName, command);
					if (entry.source.kind === "contract") {
						if (primaryName === opName) {
							if (!contractPrimary.has(opName)) contractPrimary.set(opName, command);
						} else if (!contractSecondary.has(opName)) {
							contractSecondary.set(opName, command);
						}
					} else if (!otherMatch.has(opName)) {
						otherMatch.set(opName, command);
					}
				}
			}
			cached = {
				canonical,
				contractPrimary,
				contractSecondary,
				otherMatch
			};
			operationCommandIndexes.set(entries, cached);
			return cached;
		};
		cliCommandForOperation = (operation, entries, cliName, recordedCommands) => {
			const index = getOperationCommandIndex(entries);
			const direct = index.canonical.get(operation);
			if (direct !== undefined) return `${cliName} ${direct}`;
			const canonical = cliCommandFor(operation);
			if (recordedCommands !== undefined && Object.hasOwn(recordedCommands, canonical)) return `${cliName} ${canonical}`;
			const selected = index.contractPrimary.get(operation) ?? index.contractSecondary.get(operation) ?? index.otherMatch.get(operation);
			return selected === undefined ? undefined : `${cliName} ${selected}`;
		};
	})))();
}

export { cliCommand, cliCommandForOperation, cliCommands, contractDescriptionOperations, distinctOperations, init_commandRegistry, registerCliCommand };