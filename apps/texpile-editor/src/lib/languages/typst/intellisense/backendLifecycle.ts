type BackendExit = number | null | { reason: 'idle-sleep' | 'disabled' };

type BackendLifecycleBridge = {
	getBackendSettings?: () => Promise<{ enabled: boolean }>;
	onBackendSettings?: (cb: (settings: { enabled: boolean }) => void) => () => void;
	setBackendVisibility?: (visible: boolean) => Promise<unknown>;
};

let enabled = true;
let visible = true;
let wakePending = false;
let hooked = false;

/** Return whether the persisted DSH setting permits Typst LSP startup. */
export function isTypstBackendEnabled(): boolean {
	return enabled;
}

/** @param {BackendExit} event @returns {boolean} Whether the default restart should be suppressed. */
export function handleTypstBackendExit(event: BackendExit): boolean {
	const reason = event && typeof event === 'object' && 'reason' in event ? event.reason : null;
	if (reason === 'idle-sleep') wakePending = true;
	return reason === 'idle-sleep' || reason === 'disabled';
}

/**
 * @param {BackendLifecycleBridge} bridge DSH host lifecycle methods.
 * @param {() => void} onWake Start the current Typst session.
 * @param {() => void} onDisable Clear the current Typst session.
 */
export function hookTypstBackendLifecycle(bridge: BackendLifecycleBridge, onWake: () => void, onDisable: () => void): void {
	if (hooked) return;
	hooked = true;

	function applySettings(settings: { enabled: boolean }): void {
		if (settings.enabled === enabled) return;
		enabled = settings.enabled;
		if (!enabled) {
			onDisable();
			return;
		}
		if (visible) onWake();
		else wakePending = true;
	}

	bridge.onBackendSettings?.(applySettings);
	const current = bridge.getBackendSettings?.();
	if (current) {
		void current.then(applySettings).catch((error) => {
			console.warn('[typwriter] failed to load backend settings', error);
		});
	}

	if (typeof window !== 'undefined') {
		window.addEventListener('message', (event) => {
			if (event.source !== window.parent) return;
			const type = (event.data as { type?: string } | null)?.type;
			if (type !== 'typwriter:host-hidden' && type !== 'typwriter:host-visible') return;
			const nextVisible = type === 'typwriter:host-visible';
			const wasVisible = visible;
			visible = nextVisible;
			void bridge.setBackendVisibility?.(nextVisible);
			if (nextVisible && !wasVisible && wakePending && enabled) {
				wakePending = false;
				onWake();
			}
		});
	}
}
