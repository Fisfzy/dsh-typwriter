// Resident iframe overlay controller for the DSH host.
//
// Keeps the Typwriter iframe mounted inside a fixed overflow-hidden clip box so:
// 1. Switching DSH panels only hides the box (never moves/reloads the iframe).
// 2. Dragging DSH's left SESSION divider (or resizing the window) moves and clips
//    the outer box on every frame while holding the iframe's own pixel size fixed,
//    preventing full ProseMirror + preview reflows on every mousemove.
// 3. While a parent-window pointer press is active, the clip box disables pointer
//    events so moving the cursor right onto the iframe never steals divider drags.

const UNFREEZE_SETTLE_MS = 120;

/** @param {Set<HTMLElement>} anchors */
function measureAnchor(anchors) {
  for (const anchor of anchors) {
    const r = anchor.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return r;
  }
  return null;
}

/**
 * Mount `node` right after the top-level DSH root container that holds `anchor`.
 * @param {HTMLElement} node
 * @param {HTMLElement} anchor
 * @param {Document} doc
 */
function mountAfterRoot(node, anchor, doc) {
  /** @type {HTMLElement} */
  let top = anchor;
  while (top.parentElement && top.parentElement !== doc.body) top = top.parentElement;
  if (top.parentElement === doc.body) top.after(node);
  else doc.body.appendChild(node);
}

/**
 * @param {{ src: string; title?: string; anchor: HTMLElement; win?: Window & typeof globalThis; doc?: Document }} opts
 */
export function createResidentFrame({ src, title = 'Typwriter', anchor, win = window, doc = document }) {
  const clip = doc.createElement('div');
	clip.style.cssText = 'position:fixed;overflow:hidden;border:0;margin:0;padding:0;background:transparent;display:none;';

  const frame = doc.createElement('iframe');
  frame.src = src;
  frame.title = title;
  // 同源 iframe，允许脚本与同源 cookie
  frame.setAttribute('allow', 'clipboard-read; clipboard-write');
  frame.style.cssText = 'display:block;width:100%;height:100%;border:0;margin:0;background:transparent;';

  clip.appendChild(frame);
  mountAfterRoot(clip, anchor, doc);

  const state = {
    clip,
    frame,
    /** @type {Set<HTMLElement>} */
    anchors: new Set(),
    raf: 0,
    /** @type {ResizeObserver | null} */
    observer: null,
    visible: false,
    lastWidth: 0,
    lastHeight: 0,
    frozen: false,
    pointerDown: false,
		unfreezeTimer: 0,
		destroyed: false
  };

  function clearUnfreezeTimer() {
    if (state.unfreezeTimer) {
      win.clearTimeout(state.unfreezeTimer);
      state.unfreezeTimer = 0;
    }
  }

  function unfreeze() {
    clearUnfreezeTimer();
    if (!state.frozen) return;
    state.frozen = false;
    state.frame.style.width = '100%';
    state.frame.style.height = '100%';
    const rect = measureAnchor(state.anchors);
    if (rect) {
      state.lastWidth = rect.width;
      state.lastHeight = rect.height;
    }
  }

  function scheduleUnfreeze() {
    clearUnfreezeTimer();
    if (state.pointerDown) return;
    state.unfreezeTimer = win.setTimeout(unfreeze, UNFREEZE_SETTLE_MS);
  }

  function freezeToLastSize() {
    if (state.frozen || state.lastWidth <= 0 || state.lastHeight <= 0) return;
    state.frozen = true;
    state.frame.style.width = `${state.lastWidth}px`;
    state.frame.style.height = `${state.lastHeight}px`;
  }

  function syncNow() {
    const rect = measureAnchor(state.anchors);
    if (!rect) {
      clearUnfreezeTimer();
      if (state.frozen) {
        state.frozen = false;
        state.frame.style.width = '100%';
        state.frame.style.height = '100%';
      }
      if (state.visible) {
        state.visible = false;
        state.clip.style.display = 'none';
        // 隐藏的页面里定时器会被浏览器节流：告诉它先把待写的缓冲落盘
        try {
          state.frame.contentWindow?.postMessage({ type: 'typwriter:host-hidden' }, win.location.origin);
        } catch {
          /* 跨源或已销毁：忽略 */
        }
      }
      return;
    }

    const wasVisible = state.visible;
    if (!wasVisible) {
      state.visible = true;
      state.clip.style.display = 'block';
      state.lastWidth = rect.width;
      state.lastHeight = rect.height;
			try {
				state.frame.contentWindow?.postMessage({ type: 'typwriter:host-visible' }, win.location.origin);
			} catch {
				/* cross-origin or already destroyed */
			}
    }

    state.clip.style.left = `${rect.left}px`;
    state.clip.style.top = `${rect.top}px`;
    state.clip.style.width = `${rect.width}px`;
    state.clip.style.height = `${rect.height}px`;

    if (!wasVisible) return;

		const resized = Math.abs(rect.width - state.lastWidth) >= 1 || Math.abs(rect.height - state.lastHeight) >= 1;
    if (resized) {
      freezeToLastSize();
      scheduleUnfreeze();
    }
  }

  function scheduleSync() {
    if (state.raf) return;
    state.raf = win.requestAnimationFrame(() => {
      state.raf = 0;
      syncNow();
    });
  }

  /** @param {MouseEvent | PointerEvent} ev */
  function onPointerDown(ev) {
    if (ev && typeof ev.button === 'number' && ev.button !== 0) return;
    state.pointerDown = true;
    clearUnfreezeTimer();
    state.clip.style.pointerEvents = 'none';
  }

  function onPointerEnd() {
    if (!state.pointerDown && !state.clip.style.pointerEvents) return;
    state.pointerDown = false;
    state.clip.style.pointerEvents = '';
    if (state.frozen) unfreeze();
  }

  if (typeof win.ResizeObserver === 'function') {
    state.observer = new win.ResizeObserver(syncNow);
  }
  win.addEventListener('resize', scheduleSync);
  win.addEventListener('pointerdown', onPointerDown, true);
  win.addEventListener('mousedown', onPointerDown, true);
  win.addEventListener('pointerup', onPointerEnd, true);
  win.addEventListener('mouseup', onPointerEnd, true);
  win.addEventListener('pointercancel', onPointerEnd, true);
  win.addEventListener('blur', onPointerEnd);
  win.addEventListener('dragstart', onPointerEnd, true);

  /** @param {HTMLElement} el */
  function attach(el) {
    state.anchors.add(el);
    state.observer?.observe(el);
    scheduleSync();
    return () => {
			if (state.destroyed) return;
      state.observer?.unobserve(el);
      state.anchors.delete(el);
      scheduleSync();
    };
  }

  function destroy() {
		if (state.destroyed) return;
		state.destroyed = true;
    clearUnfreezeTimer();
    if (state.raf) win.cancelAnimationFrame(state.raf);
    state.observer?.disconnect();
    win.removeEventListener('resize', scheduleSync);
    win.removeEventListener('pointerdown', onPointerDown, true);
    win.removeEventListener('mousedown', onPointerDown, true);
    win.removeEventListener('pointerup', onPointerEnd, true);
    win.removeEventListener('mouseup', onPointerEnd, true);
    win.removeEventListener('pointercancel', onPointerEnd, true);
    win.removeEventListener('blur', onPointerEnd);
    win.removeEventListener('dragstart', onPointerEnd, true);
    state.clip.remove();
  }

  return { state, attach, syncNow, scheduleSync, destroy };
}
