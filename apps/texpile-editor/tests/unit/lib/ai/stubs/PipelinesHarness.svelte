<script lang="ts">
	import { untrack } from 'svelte';
	import { createWorkspacePipelines } from '../../../../../src/views/workspace/workspacePipelines.svelte';

	let { deps }: { deps: Record<string, unknown> } = $props();
	untrack(() => createWorkspacePipelines(deps as never));
</script>
