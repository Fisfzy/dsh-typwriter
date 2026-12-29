<script lang="ts">
	import type { DshPresetStatus } from '../agentPanel.types';
	import { m } from '$lib/paraglide/messages';
	import { localizeMainError } from '$lib/i18n/mainErrorText';

	let { presets }: { presets: DshPresetStatus } = $props();

	function skillsLine(): string {
		const base = m.agent_dsh_preset_skills({ requested: presets.skills.requested, forwarded: presets.skills.forwarded });
		const unverified = presets.skills.promptOnly === true || presets.skills.verified === false;
		return unverified ? `${base} (${m.agent_dsh_preset_prompt_only()})` : base;
	}

	function pluginsLine(): string {
		const base = m.agent_dsh_preset_plugins({ requested: presets.plugins.requested, forwarded: presets.plugins.forwarded });
		if (presets.plugins.reason) return `${base} (${localizeMainError(presets.plugins.reason)})`;
		if (presets.plugins.supported === false) return `${base} (${m.agent_dsh_preset_plugins_no_preload()})`;
		return base;
	}
</script>

<div class="text-muted space-y-0.5 px-3 pb-1 text-[11px]" data-dsh-preset-status>
	<p data-dsh-preset-persona>
		{m.agent_dsh_preset_persona({ requested: presets.persona.requested, forwarded: presets.persona.forwarded })}
	</p>
	<p data-dsh-preset-skills>{skillsLine()}</p>
	<p data-dsh-preset-plugins>{pluginsLine()}</p>
</div>
