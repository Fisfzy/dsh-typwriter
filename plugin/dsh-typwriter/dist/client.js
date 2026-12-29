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

// src/client/index.js
var index_exports = {};
__export(index_exports, {
  apply: () => apply,
  inject: () => inject
});
module.exports = __toCommonJS(index_exports);

// src/client/residentFrame.js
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
      try {
        state.frame.contentWindow?.postMessage({ type: "typwriter:host-visible" }, win.location.origin);
      } catch {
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

// src/client/settings.js
var React = require("react");
var RPC = "/typwriter/api/rpc";
var KEEP_ALIVE_KEY = "typwriter:keep-alive";
function invoke(fn, args = []) {
  return fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ fn, args })
  }).then(async (res) => {
    const result = await res.json();
    if (!res.ok || !result?.ok) throw new Error(result?.error || `HTTP ${res.status}`);
    return result.value;
  });
}
function legacyResidentPreference() {
  try {
    return localStorage.getItem(KEEP_ALIVE_KEY) !== "off";
  } catch {
    return true;
  }
}
function Toggle({ title, description, checked, disabled, onChange }) {
  return React.createElement(
    "label",
    {
      style: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "24px",
        padding: "16px 0",
        borderBottom: "1px solid rgba(127,127,127,.24)",
        cursor: disabled ? "default" : "pointer"
      }
    },
    React.createElement(
      "span",
      { style: { display: "grid", gap: "4px" } },
      React.createElement("span", { style: { fontWeight: 600 } }, title),
      React.createElement("span", { style: { opacity: 0.72, fontSize: "0.9em", lineHeight: 1.45 } }, description)
    ),
    React.createElement("input", {
      type: "checkbox",
      checked: !!checked,
      disabled,
      onChange: (event) => onChange(event.target.checked),
      style: { width: "18px", height: "18px", flex: "0 0 auto", accentColor: "var(--dsw-alias-primary, #4f8cff)" }
    })
  );
}
function TypwriterSettings() {
  const [settings, setSettings] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  React.useEffect(() => {
    let active = true;
    invoke("typst:backend:getSettings", []).then((value) => {
      if (!active) return;
      setSettings({ ...value, residentPageEnabled: value.residentPageEnabled ?? legacyResidentPreference() });
    }).catch((e) => {
      if (active) setError(String(e?.message || e));
    });
    return () => {
      active = false;
    };
  }, []);
  async function update(field, value) {
    if (!settings || busy) return;
    setBusy(true);
    setError("");
    try {
      const next = await invoke("typst:backend:setSettings", [{ [field]: value }]);
      setSettings((current) => ({ ...current, ...next, residentPageEnabled: next.residentPageEnabled ?? current.residentPageEnabled }));
      if (field === "residentPageEnabled") {
        try {
          if (value) localStorage.removeItem(KEEP_ALIVE_KEY);
          else localStorage.setItem(KEEP_ALIVE_KEY, "off");
        } catch {
        }
        window.dispatchEvent(new CustomEvent("typwriter:resident-mode", { detail: value }));
      }
    } catch (e) {
      setError(String(e?.message || e));
    } finally {
      setBusy(false);
    }
  }
  return React.createElement(
    "div",
    { style: { maxWidth: "760px", padding: "24px", color: "inherit" } },
    React.createElement("h2", { style: { margin: "0 0 8px", fontSize: "1.25em" } }, "Typwriter"),
    React.createElement("p", { style: { margin: "0 0 12px", opacity: 0.72, lineHeight: 1.5 } }, "\u7BA1\u7406 Typst \u540E\u7AEF\u548C\u5199\u4F5C\u53F0\u9875\u9762\u7684\u5185\u5B58\u5360\u7528\u3002"),
    settings ? React.createElement(
      React.Fragment,
      null,
      Toggle({
        title: "\u542F\u7528 Typst \u540E\u7AEF\uFF08tinymist\uFF09",
        description: "\u5173\u95ED\u540E\u505C\u6B62 tinymist\uFF1B\u5B9E\u65F6\u9884\u89C8\u3001\u667A\u80FD\u8865\u5168\u548C\u8BCA\u65AD\u4E0D\u53EF\u7528\uFF0C\u624B\u52A8\u7F16\u8BD1\u4ECD\u53EF\u4F7F\u7528\u3002",
        checked: settings.enabled,
        disabled: busy,
        onChange: (value) => update("enabled", value)
      }),
      Toggle({
        title: "\u7A7A\u95F2\u65F6\u81EA\u52A8\u4F11\u7720",
        description: "\u5207\u8D70 Typwriter \u540E 30 \u79D2\u6CA1\u6709\u540E\u7AEF\u6D3B\u52A8\u65F6\u505C\u6B62 tinymist\uFF0C\u5E76\u5728\u518D\u6B21\u4F7F\u7528\u65F6\u542F\u52A8\u3002",
        checked: settings.autoSleep,
        disabled: busy || !settings.enabled,
        onChange: (value) => update("autoSleep", value)
      }),
      Toggle({
        title: "\u5E38\u9A7B Typwriter \u9875\u9762",
        description: "\u5207\u6362\u5230\u5176\u4ED6 DSH \u9875\u9762\u65F6\u4FDD\u7559\u7F16\u8F91\u5668\uFF0C\u8FD4\u56DE\u66F4\u5FEB\uFF1B\u5173\u95ED\u540E\u79BB\u5F00\u65F6\u91CA\u653E\u9875\u9762\u5185\u5B58\u3002",
        checked: settings.residentPageEnabled,
        disabled: busy,
        onChange: (value) => update("residentPageEnabled", value)
      })
    ) : React.createElement("p", { style: { opacity: 0.72 } }, error ? "\u8BBE\u7F6E\u52A0\u8F7D\u5931\u8D25\u3002" : "\u6B63\u5728\u52A0\u8F7D\u8BBE\u7F6E\u2026"),
    error && React.createElement("p", { role: "alert", style: { color: "var(--dsw-alias-danger, #d44)", marginTop: "12px" } }, error)
  );
}

// src/client/index.js
var React2 = require("react");
var KEY = "typwriter";
var SRC = "/typwriter/#/workspace";
var KEEP_ALIVE_KEY2 = "typwriter:keep-alive";
function keepAlive() {
  try {
    return localStorage.getItem(KEEP_ALIVE_KEY2) !== "off";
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
function destroyResident() {
  resident?.destroy();
  resident = null;
}
function syncResidentPreference() {
  fetch("/typwriter/api/rpc", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ fn: "typst:backend:getSettings", args: [] })
  }).then((res) => res.json()).then((result) => {
    const enabled = result?.value?.residentPageEnabled;
    if (!result?.ok || typeof enabled !== "boolean") return;
    try {
      if (enabled) localStorage.removeItem(KEEP_ALIVE_KEY2);
      else localStorage.setItem(KEEP_ALIVE_KEY2, "off");
    } catch {
    }
    window.dispatchEvent(new CustomEvent("typwriter:resident-mode", { detail: enabled }));
  }).catch((error) => {
    console.warn("[typwriter] failed to sync resident preference", error);
  });
}
if (typeof window !== "undefined") {
  window.addEventListener("typwriter:resident-mode", (event) => {
    if (!event.detail) destroyResident();
  });
}
function attach(anchor) {
  return getResident(anchor).attach(anchor);
}
function Icon({ size }) {
  const s = size || 18;
  return React2.createElement(
    "span",
    { style: { position: "relative", display: "inline-block", width: s, height: s, lineHeight: 0 }, "aria-hidden": true },
    React2.createElement(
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
      React2.createElement("path", { d: "M4.5 3.5h9l3 3v13a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1Z" }),
      React2.createElement("path", { d: "M13.5 3.5V7h3" }),
      // 文字行
      React2.createElement("path", { d: "M7 10.5h6.5M7 13.5h4.5" }),
      // 笔：斜放右下，笔尖朝纸
      React2.createElement("path", { d: "M17.5 13.5l3 3-4.5 4.5H13v-3z" })
    ),
    React2.createElement(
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
  const anchor = React2.useRef(null);
  const directFrame = React2.useRef(null);
  const [residentMode, setResidentMode] = React2.useState(keepAlive);
  React2.useEffect(() => {
    const onMode = (event) => setResidentMode(!!event.detail);
    window.addEventListener("typwriter:resident-mode", onMode);
    return () => window.removeEventListener("typwriter:resident-mode", onMode);
  }, []);
  React2.useEffect(() => {
    if (!residentMode) {
      destroyResident();
      const frame = directFrame.current;
      const announceVisible = () => {
        try {
          frame?.contentWindow?.postMessage({ type: "typwriter:host-visible" }, window.location.origin);
        } catch {
        }
      };
      frame?.addEventListener("load", announceVisible);
      announceVisible();
      return () => {
        frame?.removeEventListener("load", announceVisible);
        try {
          frame?.contentWindow?.postMessage({ type: "typwriter:host-hidden" }, window.location.origin);
        } catch {
        }
      };
    }
    const node = anchor.current;
    if (!node) return void 0;
    return attach(node);
  }, [residentMode]);
  if (!residentMode) {
    return React2.createElement("iframe", {
      ref: directFrame,
      src: SRC,
      title: "Typwriter",
      style: { width: "100%", height: "100%", border: "0", display: "block", background: "transparent" },
      allow: "clipboard-read; clipboard-write"
    });
  }
  return React2.createElement("div", { ref: anchor, style: { width: "100%", height: "100%" } });
}
var inject = ["slots"];
function apply(ctx) {
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: KEY }, TypwriterPage));
  ctx.slots.inject(
    "sidebar.panellist",
    () => ctx.slots.register({ name: "sidebar.panellist", id: KEY, order: 6, label: () => "Typst \u5199\u4F5C\u53F0" }, Icon)
  );
  ctx.slots.inject(
    "settings.section",
    () => ctx.slots.register({ name: "settings.section", id: KEY, order: 60, label: () => "Typwriter" }, TypwriterSettings)
  );
  syncResidentPreference();
}

return module.exports}})
