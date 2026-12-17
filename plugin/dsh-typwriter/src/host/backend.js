const IDLE_SLEEP_MS = 30_000;

/** Persisted DSH host setting keys used by the Typst backend controls. */
export const SETTING_KEYS = {
	enabled: 'typstBackendEnabled',
	autoSleep: 'typstLspAutoSleep',
	residentPageEnabled: 'typwriterResidentPage'
};

/** Manages Typst backend settings and stops idle resources while Typwriter is hidden. */
export class TypstBackendController {
	/**
	 * @param {{
	 *   store: { getSettings(): Promise<Record<string, unknown>>; setSettings(partial: Record<string, boolean>): Promise<unknown> },
	 *   lsp: { running: boolean; stop(): void },
	 *   previewServer?: { close(): unknown } | null,
	 *   emit: (channel: string, payload: unknown) => void,
	 *   logger?: { write?(line: string): void } | null,
	 *   idleSleepMs?: number
	 * }} options
	 */
	constructor({ store, lsp, previewServer, emit, logger, idleSleepMs = IDLE_SLEEP_MS }) {
		this.store = store;
		this.lsp = lsp;
		this.previewServer = previewServer;
		this.emit = emit;
		this.logger = logger;
		this.idleSleepMs = idleSleepMs;
		this.visible = true;
		this.hiddenTimer = null;
		this.generation = 0;
	}

	async getSettings() {
		const settings = await this.store.getSettings();
		return {
			enabled: settings[SETTING_KEYS.enabled] !== false,
			autoSleep: settings[SETTING_KEYS.autoSleep] !== false,
			residentPageEnabled:
				typeof settings[SETTING_KEYS.residentPageEnabled] === 'boolean' ? settings[SETTING_KEYS.residentPageEnabled] : null,
			running: !!this.lsp.running
		};
	}

	/** @param {Record<string, unknown>} [partial={}] */
	async updateSettings(partial = {}) {
		if (!partial || typeof partial !== 'object' || Array.isArray(partial)) {
			throw new Error('Invalid Typwriter backend settings');
		}

		const persisted = /** @type {Record<string, boolean>} */ ({});
		for (const [field, key] of Object.entries(SETTING_KEYS)) {
			if (!(field in partial)) continue;
			if (typeof partial[field] !== 'boolean') throw new Error(`Invalid ${field} setting`);
			persisted[key] = partial[field];
		}
		if (Object.keys(persisted).length === 0) return this.getSettings();

		const before = await this.getSettings();
		await this.store.setSettings(persisted);
		const settings = await this.getSettings();

		if (before.enabled && !settings.enabled) {
			this.#cancelHiddenSleep();
			this.#stopBackend();
			settings.running = false;
			if (before.running) this.emit('typst:lsp:exit', { reason: 'disabled' });
		}
		this.emit('typst:backend:settings', settings);
		if (!settings.enabled || !settings.autoSleep) this.#cancelHiddenSleep();
		else if (!this.visible) this.#scheduleHiddenSleep();
		return settings;
	}

	/** @param {boolean} visible */
	async setVisible(visible) {
		this.visible = !!visible;
		if (this.visible) {
			this.#cancelHiddenSleep();
			return { visible: true };
		}
		await this.#scheduleHiddenSleep();
		return { visible: false };
	}

	noteActivity() {
		if (!this.visible) void this.#scheduleHiddenSleep();
	}

	dispose() {
		this.#cancelHiddenSleep();
	}

	async #scheduleHiddenSleep() {
		this.#cancelHiddenSleep();
		const generation = this.generation;
		const settings = await this.getSettings();
		if (generation !== this.generation || this.visible || !settings.enabled || !settings.autoSleep) return;
		this.hiddenTimer = setTimeout(() => {
			this.hiddenTimer = null;
			void this.#sleepIfStillIdle(generation);
		}, this.idleSleepMs);
	}

	/** @param {number} generation */
	async #sleepIfStillIdle(generation) {
		if (generation !== this.generation || this.visible) return;
		const settings = await this.getSettings();
		if (generation !== this.generation || this.visible || !settings.enabled || !settings.autoSleep) return;
		if (!settings.running) return;
		this.logger?.write?.('[backend] hidden idle timeout; stopping tinymist and preview page server');
		this.#stopBackend();
		this.emit('typst:lsp:exit', { reason: 'idle-sleep' });
		this.emit('typst:backend:settings', { ...settings, running: false });
	}

	#stopBackend() {
		this.lsp.stop();
		this.previewServer?.close();
	}

	#cancelHiddenSleep() {
		this.generation += 1;
		if (this.hiddenTimer) clearTimeout(this.hiddenTimer);
		this.hiddenTimer = null;
	}
}

export { IDLE_SLEEP_MS };
