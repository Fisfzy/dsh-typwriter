<script lang="ts">
	// 完全权限的确认条：沙箱全开意味着 AGENT 可执行任意命令，勾选确认后才落盘。
	// 状态在 permissionState.svelte（与 PromptBox 的权限下拉共享同一份）。
	import { permissionState, patchState, confirmDanger, cancelDanger } from '../../permissionState.svelte';
	import { m } from '$lib/paraglide/messages';
</script>

{#if permissionState.current.confirming}
	<div class="border-warning-300-700 bg-warning-tint rounded-base mt-1 border p-2 text-xs">
		<p class="mb-1 font-medium">{m.agent_perm_confirm_title()}</p>
		<p class="text-muted mb-1.5">{m.agent_perm_confirm_body()}</p>
		<label class="mb-1.5 flex cursor-pointer items-center gap-1.5">
			<input
				type="checkbox"
				class="checkbox scale-75"
				checked={permissionState.current.confirmChecked}
				onchange={(e) => patchState({ confirmChecked: e.currentTarget.checked })}
			/>
			{m.agent_perm_ack_risk()}
		</label>
		<div class="flex gap-1">
			<button
				type="button"
				class="btn btn-xs preset-filled-primary-500"
				disabled={!permissionState.current.confirmChecked}
				onclick={confirmDanger}
			>
				{m.agent_perm_enable_full()}
			</button>
			<button type="button" class="btn btn-xs preset-tonal" onclick={cancelDanger}>{m.ai_refine_cancel()}</button>
		</div>
	</div>
{/if}
