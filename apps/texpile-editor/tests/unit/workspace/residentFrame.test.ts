import { describe, it, expect, vi, afterEach } from 'vitest';
import { createResidentFrame } from '../../../../../plugin/dsh-typwriter/src/client/residentFrame.js';

type Listener = (ev: unknown) => void;

function makeFakeHost(initialRect = { left: 260, top: 0, width: 1000, height: 800 }) {
	const rect = { ...initialRect };
	const listeners = new Map<string, Set<Listener>>();
	let roCallback: (() => void) | null = null;
	const posted: unknown[] = [];

	class FakeElement {
		tagName: string;
		style: Record<string, string> = {};
		attrs: Record<string, string> = {};
		children: FakeElement[] = [];
		parentElement: FakeElement | null = null;
		src = '';
		title = '';
		contentWindow = {
			postMessage(msg: unknown, origin?: string) {
				posted.push({ msg, origin });
			}
		};
		constructor(tag: string) {
			this.tagName = tag;
		}
		setAttribute(k: string, v: string) {
			this.attrs[k] = v;
		}
		appendChild(child: FakeElement) {
			child.parentElement = this;
			this.children.push(child);
			return child;
		}
		after(node: FakeElement) {
			if (this.parentElement) this.parentElement.appendChild(node);
		}
		remove() {
			if (!this.parentElement) return;
			this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
			this.parentElement = null;
		}
		getBoundingClientRect() {
			return { ...rect };
		}
	}

	const body = new FakeElement('body');
	const root = new FakeElement('div');
	body.appendChild(root);
	const anchor = new FakeElement('div');
	root.appendChild(anchor);

	const doc = {
		body,
		createElement: (tag: string) => new FakeElement(tag)
	};

	class FakeResizeObserver {
		constructor(cb: () => void) {
			roCallback = cb;
		}
		observe() {}
		unobserve() {}
		disconnect() {
			roCallback = null;
		}
	}

	let nextRaf = 1;
	const rafs = new Map<number, () => void>();
	const win = {
		location: { origin: 'http://127.0.0.1:4410' },
		ResizeObserver: FakeResizeObserver,
		setTimeout: globalThis.setTimeout.bind(globalThis),
		clearTimeout: globalThis.clearTimeout.bind(globalThis),
		requestAnimationFrame(cb: () => void) {
			const id = nextRaf++;
			rafs.set(id, cb);
			return id;
		},
		cancelAnimationFrame(id: number) {
			rafs.delete(id);
		},
		addEventListener(type: string, fn: Listener) {
			let set = listeners.get(type);
			if (!set) {
				set = new Set();
				listeners.set(type, set);
			}
			set.add(fn);
		},
		removeEventListener(type: string, fn: Listener) {
			listeners.get(type)?.delete(fn);
		}
	};

	return {
		win,
		doc,
		anchor,
		rect,
		posted,
		flushRaf() {
			for (const [id, cb] of [...rafs]) {
				rafs.delete(id);
				cb();
			}
		},
		triggerResizeObserver() {
			roCallback?.();
		},
		dispatch(type: string, ev: unknown = {}) {
			for (const fn of [...(listeners.get(type) ?? [])]) fn(ev);
		}
	};
}

afterEach(() => {
	vi.useRealTimers();
});

describe('createResidentFrame', () => {
	it('freezes iframe pixel size and disables pointer events during a parent-window divider drag', () => {
		const host = makeFakeHost({ left: 260, top: 0, width: 1000, height: 800 });
		const ctl = createResidentFrame({
			src: '/typwriter/#/workspace',
			anchor: host.anchor as unknown as HTMLElement,
			win: host.win as unknown as Window & typeof globalThis,
			doc: host.doc as unknown as Document
		});

		ctl.attach(host.anchor as unknown as HTMLElement);
		host.flushRaf();

		expect(ctl.state.clip.style.display).toBe('block');
		expect(ctl.state.clip.style.left).toBe('260px');
		expect(ctl.state.clip.style.width).toBe('1000px');
		expect(host.posted).toEqual([{ msg: { type: 'typwriter:host-visible' }, origin: 'http://127.0.0.1:4410' }]);
		expect(ctl.state.frame.style.cssText).toContain('width:100%');
		expect(ctl.state.frozen).toBe(false);

		// User starts dragging DSH's left SESSION divider
		host.dispatch('pointerdown', { button: 0 });
		expect(ctl.state.clip.style.pointerEvents).toBe('none');

		// Divider moves right by 80px across two frames
		host.rect.left = 300;
		host.rect.width = 960;
		host.triggerResizeObserver();

		expect(ctl.state.clip.style.left).toBe('300px');
		expect(ctl.state.clip.style.width).toBe('960px');
		expect(ctl.state.frozen).toBe(true);
		expect(ctl.state.frame.style.width).toBe('1000px');
		expect(ctl.state.frame.style.height).toBe('800px');

		host.rect.left = 340;
		host.rect.width = 920;
		host.triggerResizeObserver();

		expect(ctl.state.clip.style.left).toBe('340px');
		expect(ctl.state.clip.style.width).toBe('920px');
		expect(ctl.state.frame.style.width).toBe('1000px');

		// User releases divider: iframe unfreezes immediately and pointer events return
		host.dispatch('pointerup', {});
		expect(ctl.state.clip.style.pointerEvents).toBe('');
		expect(ctl.state.frozen).toBe(false);
		expect(ctl.state.frame.style.width).toBe('100%');
		expect(ctl.state.frame.style.height).toBe('100%');
		expect(ctl.state.lastWidth).toBe(920);

		ctl.destroy();
	});

	it('freezes during non-pointer resizes and unfreezes after settling', () => {
		vi.useFakeTimers();
		const host = makeFakeHost({ left: 260, top: 0, width: 1000, height: 800 });
		const ctl = createResidentFrame({
			src: '/typwriter/#/workspace',
			anchor: host.anchor as unknown as HTMLElement,
			win: host.win as unknown as Window & typeof globalThis,
			doc: host.doc as unknown as Document
		});

		ctl.attach(host.anchor as unknown as HTMLElement);
		host.flushRaf();

		host.rect.width = 900;
		host.triggerResizeObserver();
		expect(ctl.state.frozen).toBe(true);
		expect(ctl.state.frame.style.width).toBe('1000px');

		vi.advanceTimersByTime(150);
		expect(ctl.state.frozen).toBe(false);
		expect(ctl.state.frame.style.width).toBe('100%');
		expect(ctl.state.lastWidth).toBe(900);

		ctl.destroy();
	});

	it('hides the clip box and notifies the iframe when detached', () => {
		const host = makeFakeHost();
		const ctl = createResidentFrame({
			src: '/typwriter/#/workspace',
			anchor: host.anchor as unknown as HTMLElement,
			win: host.win as unknown as Window & typeof globalThis,
			doc: host.doc as unknown as Document
		});

		const detach = ctl.attach(host.anchor as unknown as HTMLElement);
		host.flushRaf();
		expect(ctl.state.clip.style.display).toBe('block');

		detach();
		host.flushRaf();
		expect(ctl.state.clip.style.display).toBe('none');
		expect(host.posted).toEqual([
			{ msg: { type: 'typwriter:host-visible' }, origin: 'http://127.0.0.1:4410' },
			{ msg: { type: 'typwriter:host-hidden' }, origin: 'http://127.0.0.1:4410' }
		]);

		ctl.destroy();
	});
});
