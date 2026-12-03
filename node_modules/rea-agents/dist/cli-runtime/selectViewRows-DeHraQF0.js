import { __esmMin } from "./rolldown-runtime-BRchNfCz.js";

// dist/domain/analysisView/selectViewRows.js
var filterSet, selectViewRows, selectIndexedViewRows, pickFields;
function init_selectViewRows() {
	return (init_selectViewRows = __esmMin((() => {
		filterSet = (values) => values === undefined ? undefined : new Set(values);
		selectViewRows = (rows, view, matches, project, candidateIndices) => {
			if (candidateIndices !== undefined) return selectIndexedViewRows(rows, candidateIndices, view, matches, project);
			if (matches === undefined) {
				const start = Math.max(0, view.offset);
				const end = Math.min(rows.length, start + Math.max(0, view.limit));
				const selected = [];
				for (let index = start; index < end; index += 1) selected.push(project(rows[index], index));
				return {
					rows: selected,
					total: rows.length
				};
			}
			const selected = [];
			let total = 0;
			for (let index = 0; index < rows.length; index += 1) {
				const row = rows[index];
				if (!matches(row, index)) continue;
				if (total >= view.offset && selected.length < view.limit) selected.push(project(row, index));
				total++;
			}
			return {
				rows: selected,
				total
			};
		};
		selectIndexedViewRows = (rows, candidateIndices, view, matches, project) => {
			const ordered = [];
			for (const index of candidateIndices) {
				if (Number.isInteger(index) && index >= 0 && index < rows.length) ordered.push(index);
			}
			ordered.sort((left, right) => left - right);
			const selected = [];
			let total = 0;
			for (let position = 0; position < ordered.length; position += 1) {
				const index = ordered[position];
				const row = rows[index];
				if (matches !== undefined && !matches(row, index)) continue;
				if (total >= view.offset && selected.length < view.limit) selected.push(project(row, index));
				total++;
			}
			return {
				rows: selected,
				total
			};
		};
		pickFields = (row, fields) => {
			const picked = {};
			for (const field of fields) {
				if (Object.hasOwn(row, field)) picked[field] = row[field];
			}
			return picked;
		};
	})))();
}

export { filterSet, init_selectViewRows, pickFields, selectViewRows };