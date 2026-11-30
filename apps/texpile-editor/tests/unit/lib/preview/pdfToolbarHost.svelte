<script lang="ts">
	// the PDF toolbar as the viewer mounts it: inside the context it reads its view from
	import { setPdfViewerContext, type PdfViewerContext } from '../../../../src/lib/pdf-view/pdf-viewer/context';
	import PdfToolbar from '../../../../src/lib/pdf-view/PdfToolbar.svelte';

	let { ctx, invertable = true }: { ctx: PdfViewerContext; invertable?: boolean } = $props();

	// read once, as the viewer does: the context is set as the component mounts
	// svelte-ignore state_referenced_locally
	setPdfViewerContext(ctx);
</script>

<PdfToolbar {invertable} />
