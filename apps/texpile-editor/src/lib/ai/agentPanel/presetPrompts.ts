import { m } from '$lib/paraglide/messages';

export function presetPrompts(): { id: string; label: string; prompt: string }[] {
	return [
		{ id: 'summarize', label: m.agent_preset_summarize_label(), prompt: m.agent_preset_summarize_prompt() },
		{ id: 'polish', label: m.agent_preset_polish_label(), prompt: m.agent_preset_polish_prompt() },
		{ id: 'grammar', label: m.agent_preset_grammar_label(), prompt: m.agent_preset_grammar_prompt() },
		{ id: 'clarify', label: m.agent_preset_clarify_label(), prompt: m.agent_preset_clarify_prompt() }
	];
}
