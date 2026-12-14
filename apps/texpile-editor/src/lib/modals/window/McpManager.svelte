<script lang="ts">
	// 偏好设置 → AI 助手的 MCP 服务器：Orca 全局统一管理并同步给全部 AGENT 对话，这里只读列出、可测连通；
	// 增删与配置（Zotero 等）都在 Orca 的全局设置里做。
	type McpServer = { name: string; url: string; token: string };
	type Api = {
		mcpList?: () => Promise<{ servers?: McpServer[] }>;
		mcpTest?: (s: McpServer) => Promise<{ ok: boolean; serverInfo?: { name?: string } | null; tools?: number | null; error?: string }>;
	};
	function api(): Api | undefined {
		return (window as unknown as { texpileAgent?: Api }).texpileAgent;
	}

	let servers = $state<McpServer[] | null>(null);
	let testing = $state<string | null>(null);
	// name -> 测试结果；null = 没测，ok 时是工具数文本，否则是错误
	let results = $state<Record<string, { ok: boolean; text: string }>>({});

	$effect(() => {
		void api()
			?.mcpList?.()
			.then((r) => (servers = Array.isArray(r?.servers) ? r.servers : []))
			.catch(() => (servers = []));
	});

	async function test(s: McpServer): Promise<void> {
		testing = s.name;
		try {
			const r = await api()?.mcpTest?.(s);
			results = {
				...results,
				[s.name]: r?.ok
					? { ok: true, text: `已连通${r.tools != null ? ` · ${r.tools} 个工具` : ''}` }
					: { ok: false, text: r?.error || '连接失败' }
			};
		} finally {
			testing = null;
		}
	}
</script>

<div class="border-surface-200-800 border-b py-3">
	<div class="flex items-start justify-between gap-6">
		<div class="min-w-0">
			<div class="text-sm">MCP 服务器</div>
			<div class="text-muted text-xs">
				由 Orca 全局统一管理并自动同步至全部 AGENT 对话（如需增删或配置 Zotero 等 MCP，请在 Orca 全局设置中操作）。
			</div>
		</div>
	</div>

	{#if servers === null}
		<p class="text-muted px-1 py-3 text-center text-xs">读取中…</p>
	{:else}
		<div class="mt-2 flex flex-col gap-1">
			{#each servers as s (s.name)}
				<div class="surface-100-900 rounded-base flex items-center gap-2 border px-2 py-1.5">
					<span class="preset-tonal-primary-500 rounded-full px-1.5 py-0.5 text-[10px] uppercase">{s.name}</span>
					<span class="text-muted min-w-0 flex-1 truncate text-xs">{s.url}</span>
					{#if results[s.name]}
						<span class="shrink-0 text-xs {results[s.name].ok ? 'text-success-ink' : 'text-error-ink'}" title={results[s.name].text}>
							{results[s.name].text.slice(0, 24)}
						</span>
					{/if}
					<button
						type="button"
						class="btn btn-xs preset-tonal shrink-0 px-1.5 text-[11px]"
						disabled={testing === s.name}
						onclick={() => void test(s)}
					>
						{testing === s.name ? '测试中…' : '测试'}
					</button>
				</div>
			{/each}
			{#if servers.length === 0}
				<p class="text-muted px-1 py-1 text-xs">当前 Orca 尚未配置全局 MCP 服务器，可在 Orca 设置中添加。</p>
			{/if}
		</div>
	{/if}
</div>
