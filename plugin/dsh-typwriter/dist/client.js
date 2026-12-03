window.__ModuleLoader__.load({id:"dsh-typwriter",factory:(require)=>{const module={exports:{}};const exports=module.exports;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// plugin/dsh-typwriter/src/client/index.js
var index_exports = {};
__export(index_exports, {
  apply: () => apply,
  inject: () => inject
});
module.exports = __toCommonJS(index_exports);

// plugin/dsh-typwriter/src/client/residentFrame.js
var UNFREEZE_SETTLE_MS = 120;
function measureAnchor(anchors) {
  for (const anchor of anchors) {
    const r = anchor.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return r;
  }
  return null;
}
function mountAfterRoot(node, anchor, doc) {
  let top = anchor;
  while (top.parentElement && top.parentElement !== doc.body) top = top.parentElement;
  if (top.parentElement === doc.body) top.after(node);
  else doc.body.appendChild(node);
}
function createResidentFrame({ src, title = "Typwriter", anchor, win = window, doc = document }) {
  const clip = doc.createElement("div");
  clip.style.cssText = "position:fixed;overflow:hidden;border:0;margin:0;padding:0;background:transparent;display:none;";
  const frame = doc.createElement("iframe");
  frame.src = src;
  frame.title = title;
  frame.setAttribute("allow", "clipboard-read; clipboard-write");
  frame.style.cssText = "display:block;width:100%;height:100%;border:0;margin:0;background:transparent;";
  clip.appendChild(frame);
  mountAfterRoot(clip, anchor, doc);
  const state = {
    clip,
    frame,
    /** @type {Set<HTMLElement>} */
    anchors: /* @__PURE__ */ new Set(),
    raf: 0,
    /** @type {ResizeObserver | null} */
    observer: null,
    visible: false,
    lastWidth: 0,
    lastHeight: 0,
    frozen: false,
    pointerDown: false,
    unfreezeTimer: 0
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
    state.frame.style.width = "100%";
    state.frame.style.height = "100%";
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
        state.frame.style.width = "100%";
        state.frame.style.height = "100%";
      }
      if (state.visible) {
        state.visible = false;
        state.clip.style.display = "none";
        try {
          state.frame.contentWindow?.postMessage({ type: "typwriter:host-hidden" }, win.location.origin);
        } catch {
        }
      }
      return;
    }
    const wasVisible = state.visible;
    if (!wasVisible) {
      state.visible = true;
      state.clip.style.display = "block";
      state.lastWidth = rect.width;
      state.lastHeight = rect.height;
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
  function onPointerDown(ev) {
    if (ev && typeof ev.button === "number" && ev.button !== 0) return;
    state.pointerDown = true;
    clearUnfreezeTimer();
    state.clip.style.pointerEvents = "none";
  }
  function onPointerEnd() {
    if (!state.pointerDown && !state.clip.style.pointerEvents) return;
    state.pointerDown = false;
    state.clip.style.pointerEvents = "";
    if (state.frozen) unfreeze();
  }
  if (typeof win.ResizeObserver === "function") {
    state.observer = new win.ResizeObserver(syncNow);
  }
  win.addEventListener("resize", scheduleSync);
  win.addEventListener("pointerdown", onPointerDown, true);
  win.addEventListener("mousedown", onPointerDown, true);
  win.addEventListener("pointerup", onPointerEnd, true);
  win.addEventListener("mouseup", onPointerEnd, true);
  win.addEventListener("pointercancel", onPointerEnd, true);
  win.addEventListener("blur", onPointerEnd);
  win.addEventListener("dragstart", onPointerEnd, true);
  function attach2(el) {
    state.anchors.add(el);
    state.observer?.observe(el);
    scheduleSync();
    return () => {
      state.observer?.unobserve(el);
      state.anchors.delete(el);
      scheduleSync();
    };
  }
  function destroy() {
    clearUnfreezeTimer();
    if (state.raf) win.cancelAnimationFrame(state.raf);
    state.observer?.disconnect();
    win.removeEventListener("resize", scheduleSync);
    win.removeEventListener("pointerdown", onPointerDown, true);
    win.removeEventListener("mousedown", onPointerDown, true);
    win.removeEventListener("pointerup", onPointerEnd, true);
    win.removeEventListener("mouseup", onPointerEnd, true);
    win.removeEventListener("pointercancel", onPointerEnd, true);
    win.removeEventListener("blur", onPointerEnd);
    win.removeEventListener("dragstart", onPointerEnd, true);
    state.clip.remove();
  }
  return { state, attach: attach2, syncNow, scheduleSync, destroy };
}

// plugin/dsh-typwriter/src/client/index.js
var React = require("react");
var KEY = "typwriter";
var SRC = "/typwriter/#/workspace";
var KEEP_ALIVE_KEY = "typwriter:keep-alive";
function keepAlive() {
  try {
    return localStorage.getItem(KEEP_ALIVE_KEY) !== "off";
  } catch {
    return true;
  }
}
var resident = null;
function getResident(anchor) {
  if (resident) return resident;
  resident = createResidentFrame({ src: SRC, title: "Typwriter", anchor });
  return resident;
}
function attach(anchor) {
  return getResident(anchor).attach(anchor);
}
function Icon({ size }) {
  const s = size || 18;
  return React.createElement(
    "span",
    { style: { position: "relative", display: "inline-block", width: s, height: s, lineHeight: 0 }, "aria-hidden": true },
    React.createElement(
      "svg",
      {
        width: s,
        height: s,
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.8,
        strokeLinecap: "round",
        strokeLinejoin: "round"
      },
      // 纸（右上折角）
      React.createElement("path", { d: "M4.5 3.5h9l3 3v13a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1Z" }),
      React.createElement("path", { d: "M13.5 3.5V7h3" }),
      // 文字行
      React.createElement("path", { d: "M7 10.5h6.5M7 13.5h4.5" }),
      // 笔：斜放右下，笔尖朝纸
      React.createElement("path", { d: "M17.5 13.5l3 3-4.5 4.5H13v-3z" })
    ),
    React.createElement(
      "span",
      {
        style: {
          position: "absolute",
          right: -2,
          bottom: -2,
          fontSize: Math.max(7, Math.round(s * 0.42)),
          fontWeight: 700,
          color: "#fff",
          background: "#1f2430",
          borderRadius: 3,
          padding: "0 2px",
          lineHeight: 1.15,
          letterSpacing: "0.02em",
          boxShadow: "0 0 0 1px rgba(255,255,255,.55)"
        }
      },
      "Typ"
    )
  );
}
function TypwriterPage() {
  const anchor = React.useRef(null);
  const [residentMode] = React.useState(keepAlive);
  React.useEffect(() => {
    const node = anchor.current;
    if (!node) return void 0;
    return attach(node);
  }, []);
  if (!residentMode) {
    return React.createElement("iframe", {
      src: SRC,
      title: "Typwriter",
      style: { width: "100%", height: "100%", border: "0", display: "block", background: "transparent" },
      allow: "clipboard-read; clipboard-write"
    });
  }
  return React.createElement("div", { ref: anchor, style: { width: "100%", height: "100%" } });
}
var inject = ["slots"];
function apply(ctx) {
  ctx.slots.inject(
    "main",
    () => ctx.slots.register({ name: "main", key: KEY }, TypwriterPage)
  );
  ctx.slots.inject(
    "sidebar.panellist",
    () => ctx.slots.register(
      { name: "sidebar.panellist", id: KEY, order: 6, label: () => "Typst \u5199\u4F5C\u53F0" },
      Icon
    )
  );
}

return module.exports}})
