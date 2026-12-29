<script lang="ts">
	let { view = $bindable('terminal') }: { view?: string } = $props();
</script>

<div data-testid="terminal-dock" data-view={view}></div>
