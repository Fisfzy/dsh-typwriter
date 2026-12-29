import { afterEach, describe, expect, it, vi } from 'vitest';
import { TypstBackendController } from '../../../../../plugin/dsh-typwriter/src/host/backend.js';

function createController(settings: Record<string, unknown> = {}, running = false) {
	const store = {
		getSettings: vi.fn(async () => settings),
		setSettings: vi.fn(async (partial: Record<string, unknown>) => {
			Object.assign(settings, partial);
			return settings;
		})
	};
	const lsp = {
		running,
		stop: vi.fn(() => {
			lsp.running = false;
		})
	};
	const previewServer = { close: vi.fn() };
	const emit = vi.fn();
	const controller = new TypstBackendController({ store, lsp, previewServer, emit, logger: null, idleSleepMs: 30_000 });
	return { controller, store, lsp, previewServer, emit };
}

afterEach(() => vi.useRealTimers());

describe('TypstBackendController', () => {
	it('uses enabled defaults and persists only valid control values', async () => {
		const { controller, store } = createController();

		expect(await controller.getSettings()).toEqual({
			enabled: true,
			autoSleep: true,
			residentPageEnabled: null,
			running: false
		});
		await controller.updateSettings({ enabled: false, residentPageEnabled: false });
		expect(store.setSettings).toHaveBeenCalledWith({ typstBackendEnabled: false, typwriterResidentPage: false });
		await expect(controller.updateSettings({ autoSleep: 'yes' } as never)).rejects.toThrow('Invalid autoSleep setting');
		controller.dispose();
	});

	it('stops tinymist and preview when the backend is disabled', async () => {
		const { controller, lsp, previewServer, emit } = createController({}, true);

		const settings = await controller.updateSettings({ enabled: false });
		expect(lsp.stop).toHaveBeenCalledOnce();
		expect(previewServer.close).toHaveBeenCalledOnce();
		expect(settings.running).toBe(false);
		expect(emit).toHaveBeenCalledWith('typst:lsp:exit', { reason: 'disabled' });
		controller.dispose();
	});

	it('sleeps a hidden idle backend and wakes through a new session on visibility', async () => {
		vi.useFakeTimers();
		const { controller, lsp, previewServer, emit } = createController({}, true);

		await controller.setVisible(false);
		await vi.advanceTimersByTimeAsync(30_000);

		expect(lsp.stop).toHaveBeenCalledOnce();
		expect(previewServer.close).toHaveBeenCalledOnce();
		expect(emit).toHaveBeenCalledWith('typst:lsp:exit', { reason: 'idle-sleep' });
		expect(emit).toHaveBeenCalledWith('typst:backend:settings', expect.objectContaining({ running: false }));
		await controller.setVisible(true);
		controller.dispose();
	});

	it('cancels hidden sleep when the page becomes visible', async () => {
		vi.useFakeTimers();
		const { controller, lsp, previewServer } = createController({}, true);

		await controller.setVisible(false);
		await controller.setVisible(true);
		await vi.advanceTimersByTimeAsync(30_000);

		expect(lsp.stop).not.toHaveBeenCalled();
		expect(previewServer.close).not.toHaveBeenCalled();
		controller.dispose();
	});
});
