// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { imagePluginKey, startImageUpload } from '$lib/editor/visual/extensions/image/imagepluginutils';
import { createLocalImageSettings } from '$lib/editor/visual/extensions/image/imageplugin.svelte';
import { imagePlugin } from '$lib/editor/visual/extensions/image/plugin';
import { parseTypstFile } from '$lib/languages/typst/visual/roundtrip';
import { m } from '$lib/paraglide/messages';
import { toaster } from '$lib/modals/toaster-svelte';

it('removes the failed upload placeholder after intervening edits and reports the error', async () => {
	const settings = createLocalImageSettings(() => '/paper');
	const { promise, reject } = Promise.withResolvers<string>();
	settings.uploadFile = () => promise;
	const { doc } = parseTypstFile('Draft text.\n');
	const view = new EditorView(document.createElement('div'), { state: EditorState.create({ doc, plugins: [imagePlugin(settings)] }) });
	const notify = vi.spyOn(toaster, 'error');
	try {
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 6)));
		startImageUpload(view, new File(['image'], 'image.png', { type: 'image/png' }), 'Image', settings, view.state.schema);
		expect(imagePluginKey.getState(view.state)?.find()).toHaveLength(1);
		view.dispatch(view.state.tr.insertText('New', 1));
		reject(new Error('Disk full'));
		await Promise.resolve();
		expect(imagePluginKey.getState(view.state)?.find()).toHaveLength(0);
		expect(view.state.doc.textContent).toBe('New text.');
		expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: m.image_save_failed({ reason: 'Disk full' }) }));
	} finally {
		notify.mockRestore();
		view.destroy();
	}
});
