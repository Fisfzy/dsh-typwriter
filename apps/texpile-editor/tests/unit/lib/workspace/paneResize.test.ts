import { describe, it, expect, vi, afterEach } from 'vitest';
import { startDrag } from '$lib/workspace/paneResize';

type Listener = (ev: unknown) => void;

function stubWindow() {
	const listeners = new Map<string, Set<Listener>>();
	const rafQueue: FrameRequestCallback[] = [];
	let nextRafId = 1;
	const rafIds = new Map<number, FrameRequestCallback>();

	const win = {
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
		},
		dispatch(type: string, ev: unknown = {}) {
			for (const fn of [...(listeners.get(type) ?? [])]) fn(ev);
		}
	};

	vi.stubGlobal('window', win);
	vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
		const id = nextRafId++;
		rafIds.set(id, cb);
		rafQueue.push(cb);
		return id;
	});
	vi.stubGlobal('cancelAnimationFrame', (id: number) => {
		rafIds.delete(id);
	});

	return {
		win,
		flushRaf() {
			const pending = rafQueue.splice(0);
			for (const cb of pending) {
				for (const [id, fn] of rafIds) {
					if (fn === cb) {
						rafIds.delete(id);
						cb(performance.now());
						break;
					}
				}
			}
		}
	};
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('startDrag', () => {
	it('coalesces multiple mousemove events within one animation frame', () => {
		const { win, flushRaf } = stubWindow();
		const applied: number[] = [];
		const states: boolean[] = [];
		const commit = vi.fn();

		startDrag({ preventDefault: vi.fn() } as unknown as MouseEvent, {
			compute: (ev) => ev.clientX,
			apply: (v) => applied.push(v),
			commit,
			onState: (d) => states.push(d)
		});

		expect(states).toEqual([true]);

		win.dispatch('mousemove', { clientX: 100 });
		win.dispatch('mousemove', { clientX: 150 });
		win.dispatch('mousemove', { clientX: 200 });
		expect(applied).toEqual([]);

		flushRaf();
		expect(applied).toEqual([200]);

		win.dispatch('mousemove', { clientX: 250 });
		win.dispatch('mouseup', {});
		expect(applied).toEqual([200, 250]);
		expect(states).toEqual([true, false]);
		expect(commit).toHaveBeenCalledTimes(1);
	});

	it('ends the drag cleanly on window blur', () => {
		const { win } = stubWindow();
		const states: boolean[] = [];
		const commit = vi.fn();

		startDrag({ preventDefault: vi.fn() } as unknown as MouseEvent, {
			compute: (ev) => ev.clientX,
			apply: vi.fn(),
			commit,
			onState: (d) => states.push(d)
		});

		win.dispatch('blur', {});
		expect(states).toEqual([true, false]);
		expect(commit).toHaveBeenCalledTimes(1);
	});
});
