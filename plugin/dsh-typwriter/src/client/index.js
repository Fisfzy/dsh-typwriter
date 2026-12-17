// dsh-typwriter 浏览器半片：注册左上角入口 + 主区整页。
// 主区用一个同源 iframe 装载 Texpile 的渲染端 SPA（/typwriter/），
// 这样 Texpile 的 Tailwind/全局 CSS 不会污染 DSH 主题，也不需要跨框架桥接。
const React = require('react');
import { createResidentFrame } from './residentFrame.js';
import { TypwriterSettings } from './settings.js';

const KEY = 'typwriter';
// 带 #/workspace：直接落到工作区，不在启动屏停留
const SRC = '/typwriter/#/workspace';

// ---- 常驻 iframe ----
// DSH 的 main 槽位按 key 精确分发：切到别的面板，这里注册的组件就被卸载，iframe 跟着销毁；
// 切回来再挂一次，整个写作台从头加载（首屏约 10MB、九十多个请求），撤销历史也没了。
//
// 做法：iframe 只建一次，挂在 DSH 根容器之后的固定裁剪框里，不随组件卸载。组件本身只渲染一个占位块，
// 激活时把裁剪框定位覆盖到占位块上，拖拽 DSH 分隔条时只动裁剪框、冻结 iframe 宽高避免逐帧重排，
// 卸载时只是隐藏（display:none 不会让 iframe 重载；但在 DOM 里移动它会，所以永远不挪它）。
//
// 关掉这个行为（回到每次切回都重载）：localStorage['typwriter:keep-alive'] = 'off'
const KEEP_ALIVE_KEY = 'typwriter:keep-alive';
function keepAlive() {
  try {
    return localStorage.getItem(KEEP_ALIVE_KEY) !== 'off';
  } catch {
    return true;
  }
}

let resident = null;

function getResident(anchor) {
  if (resident) return resident;
  resident = createResidentFrame({ src: SRC, title: 'Typwriter', anchor });
  return resident;
}

function destroyResident() {
	resident?.destroy();
	resident = null;
}

function syncResidentPreference() {
	fetch('/typwriter/api/rpc', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		credentials: 'same-origin',
		body: JSON.stringify({ fn: 'typst:backend:getSettings', args: [] })
	})
		.then((res) => res.json())
		.then((result) => {
			const enabled = result?.value?.residentPageEnabled;
			if (!result?.ok || typeof enabled !== 'boolean') return;
			try {
				if (enabled) localStorage.removeItem(KEEP_ALIVE_KEY);
				else localStorage.setItem(KEEP_ALIVE_KEY, 'off');
			} catch {
				/* the host setting remains authoritative */
			}
			window.dispatchEvent(new CustomEvent('typwriter:resident-mode', { detail: enabled }));
		})
		.catch((error) => {
			console.warn('[typwriter] failed to sync resident preference', error);
		});
}

if (typeof window !== 'undefined') {
	window.addEventListener('typwriter:resident-mode', (event) => {
		if (!event.detail) destroyResident();
	});
}

/** 面板激活：登记占位块并把 iframe 覆盖上去；返回的函数在面板卸载时调用（只隐藏，不销毁） */
function attach(anchor) {
  return getResident(anchor).attach(anchor);
}

// 统一品牌形象（精简线条版，与管理页 icon.svg 同一设计语言）：一张纸、几行字、一支斜放的笔。
// currentColor 线条随 DSH 主题着色；右下角叠「Typ」角标。
function Icon({ size }) {
  const s = size || 18;
  return React.createElement(
    'span',
    { style: { position: 'relative', display: 'inline-block', width: s, height: s, lineHeight: 0 }, 'aria-hidden': true },
    React.createElement(
      'svg',
      {
        width: s,
        height: s,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round'
      },
      // 纸（右上折角）
      React.createElement('path', { d: 'M4.5 3.5h9l3 3v13a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1Z' }),
      React.createElement('path', { d: 'M13.5 3.5V7h3' }),
      // 文字行
      React.createElement('path', { d: 'M7 10.5h6.5M7 13.5h4.5' }),
      // 笔：斜放右下，笔尖朝纸
      React.createElement('path', { d: 'M17.5 13.5l3 3-4.5 4.5H13v-3z' })
    ),
    React.createElement(
      'span',
      {
        style: {
          position: 'absolute',
          right: -2,
          bottom: -2,
          fontSize: Math.max(7, Math.round(s * 0.42)),
          fontWeight: 700,
          color: '#fff',
          background: '#1f2430',
          borderRadius: 3,
          padding: '0 2px',
          lineHeight: 1.15,
          letterSpacing: '0.02em',
          boxShadow: '0 0 0 1px rgba(255,255,255,.55)'
        }
      },
      'Typ'
    )
  );
}

function TypwriterPage() {
  const anchor = React.useRef(null);
	const directFrame = React.useRef(null);
	const [residentMode, setResidentMode] = React.useState(keepAlive);
	React.useEffect(() => {
		const onMode = (event) => setResidentMode(!!event.detail);
		window.addEventListener('typwriter:resident-mode', onMode);
		return () => window.removeEventListener('typwriter:resident-mode', onMode);
	}, []);
  React.useEffect(() => {
		if (!residentMode) {
			destroyResident();
			const frame = directFrame.current;
			const announceVisible = () => {
				try {
					frame?.contentWindow?.postMessage({ type: 'typwriter:host-visible' }, window.location.origin);
				} catch {
					/* cross-origin or already unloaded */
				}
			};
			frame?.addEventListener('load', announceVisible);
			announceVisible();
			return () => {
				frame?.removeEventListener('load', announceVisible);
				try {
					frame?.contentWindow?.postMessage({ type: 'typwriter:host-hidden' }, window.location.origin);
				} catch {
					/* cross-origin or already unloaded */
				}
			};
		}
    const node = anchor.current;
    if (!node) return undefined;
    return attach(node);
	}, [residentMode]);
  if (!residentMode) {
    // 关闭常驻时的旧行为：iframe 就是组件本身，随面板卸载销毁
    return React.createElement('iframe', {
			ref: directFrame,
      src: SRC,
      title: 'Typwriter',
      style: { width: '100%', height: '100%', border: '0', display: 'block', background: 'transparent' },
      allow: 'clipboard-read; clipboard-write'
    });
  }
  // 占位块：自己不画任何东西，常驻 iframe 会精确覆盖在它上面
  return React.createElement('div', { ref: anchor, style: { width: '100%', height: '100%' } });
}

export const inject = ['slots'];

export function apply(ctx) {
	ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: KEY }, TypwriterPage));
  ctx.slots.inject('sidebar.panellist', () =>
		ctx.slots.register({ name: 'sidebar.panellist', id: KEY, order: 6, label: () => 'Typst 写作台' }, Icon)
	);
	ctx.slots.inject('settings.section', () =>
		ctx.slots.register({ name: 'settings.section', id: KEY, order: 60, label: () => 'Typwriter' }, TypwriterSettings)
  );
	syncResidentPreference();
}
