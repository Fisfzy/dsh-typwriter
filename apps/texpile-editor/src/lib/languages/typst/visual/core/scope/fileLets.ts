// what of the open file its scope is built from, read off its syntax tree
import { statementsOf } from '../../../knowledge';
import { typstTop } from '../../../knowledge/scan/syntax';
import { shownTemplates } from './templateLanguage';

export type FileLets = {
	imports: string;
	names: string;
	byName: Map<string, string>;
	templates: string[];
};

export function readFileLets(source: string): FileLets {
	const imports: string[] = [];
	const names: string[] = [];
	const byName = new Map<string, string>();
	const top = typstTop(source);
	for (const statement of statementsOf(top, source)) {
		if ('imp' in statement) {
			imports.push(JSON.stringify(statement.imp));
			continue;
		}
		const text = source.slice(statement.node.from, statement.node.to);
		for (const name of statement.lets) {
			names.push(name);
			byName.set(name, byName.has(name) ? `${byName.get(name)}\n${text}` : text);
		}
	}
	return { imports: imports.join('\n'), names: names.join('\n'), byName, templates: shownTemplates(top, source) };
}

export function changedLets(before: FileLets, after: FileLets): Set<string> {
	const names = new Set([...before.byName.keys(), ...after.byName.keys()]);
	return new Set([...names].filter((name) => before.byName.get(name) !== after.byName.get(name)));
}
