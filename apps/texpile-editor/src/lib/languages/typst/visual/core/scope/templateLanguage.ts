import type { SyntaxNode } from '@lezer/common';
import type { DeclaredLanguage } from '$lib/editor/declaredLanguage';
import type { TypstFileScope } from '../../../knowledge';
import { letParts, valueParts } from '../../../knowledge/scan/readEntry';
import { partsOf, textOf } from '../../../knowledge/scan/syntax';
import { namedArg, stringsOf } from '../../../syntax/typstCalls';
import { writtenRule } from '../../../syntax/typstSetRules';

export function shownTemplates(top: SyntaxNode, source: string): string[] {
	return partsOf(top).flatMap((node) => {
		if (node.name !== 'ShowRule') return [];
		const [, colon, transform] = partsOf(node);
		if (colon?.name !== 'Colon' || !transform) return [];
		const applied = transform.name === 'FuncCall' ? partsOf(transform)[0] : transform;
		const path = textOf(applied, source).replace(/\s+/g, '');
		const name = transform.name === 'FuncCall' ? path.match(/^(.+)\.with$/)?.[1] : path;
		return name && /^[\p{ID_Start}_][\p{ID_Continue}-]*(?:\.[\p{ID_Start}_][\p{ID_Continue}-]*)*$/u.test(name) ? [name] : [];
	});
}

export function templateLanguage(templates: string[], scope: TypstFileScope): DeclaredLanguage | undefined {
	for (const name of templates) {
		const template = scope.own(name);
		if (!template) continue;
		const { source } = template;
		const { params, body } = template.value ? valueParts(template.value) : letParts(template.node, source);
		if (!params || (body?.name !== 'CodeBlock' && body?.name !== 'ContentBlock')) continue;
		const contents = body.getChild(body.name === 'CodeBlock' ? 'Code' : 'Markup');
		if (!contents) continue;
		let language: DeclaredLanguage | undefined;
		for (const rule of partsOf(contents)) {
			if (rule.name !== 'SetRule' || rule.getChild('If')) continue;
			const target = rule.getChild('Ident');
			if (!target || textOf(target, source) !== 'text') continue;
			const [lang] = stringsOf(namedArg(rule, source, 'lang'), source);
			if (!lang) continue;
			const [region] = stringsOf(namedArg(rule, source, 'region'), source);
			language = { name: lang.toLowerCase(), ...(region ? { variant: region.toLowerCase() } : {}), from: writtenRule(rule, source) };
		}
		if (language) return language;
	}
	return undefined;
}
