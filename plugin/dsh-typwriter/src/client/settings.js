const React = require('react');

const RPC = '/typwriter/api/rpc';
const KEEP_ALIVE_KEY = 'typwriter:keep-alive';

function invoke(fn, args = []) {
	return fetch(RPC, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		credentials: 'same-origin',
		body: JSON.stringify({ fn, args })
	}).then(async (res) => {
		const result = await res.json();
		if (!res.ok || !result?.ok) throw new Error(result?.error || `HTTP ${res.status}`);
		return result.value;
	});
}

function legacyResidentPreference() {
	try {
		return localStorage.getItem(KEEP_ALIVE_KEY) !== 'off';
	} catch {
		return true;
	}
}

function Toggle({ title, description, checked, disabled, onChange }) {
	return React.createElement(
		'label',
		{
			style: {
				display: 'flex',
				alignItems: 'center',
				justifyContent: 'space-between',
				gap: '24px',
				padding: '16px 0',
				borderBottom: '1px solid rgba(127,127,127,.24)',
				cursor: disabled ? 'default' : 'pointer'
			}
		},
		React.createElement(
			'span',
			{ style: { display: 'grid', gap: '4px' } },
			React.createElement('span', { style: { fontWeight: 600 } }, title),
			React.createElement('span', { style: { opacity: 0.72, fontSize: '0.9em', lineHeight: 1.45 } }, description)
		),
		React.createElement('input', {
			type: 'checkbox',
			checked: !!checked,
			disabled,
			onChange: (event) => onChange(event.target.checked),
			style: { width: '18px', height: '18px', flex: '0 0 auto', accentColor: 'var(--dsw-alias-primary, #4f8cff)' }
		})
	);
}

/** Renders the Typwriter backend and resident-page controls in DSH Settings. */
export function TypwriterSettings() {
	const [settings, setSettings] = React.useState(null);
	const [busy, setBusy] = React.useState(false);
	const [error, setError] = React.useState('');

	React.useEffect(() => {
		let active = true;
		invoke('typst:backend:getSettings', [])
			.then((value) => {
				if (!active) return;
				setSettings({ ...value, residentPageEnabled: value.residentPageEnabled ?? legacyResidentPreference() });
			})
			.catch((e) => {
				if (active) setError(String(e?.message || e));
			});
		return () => {
			active = false;
		};
	}, []);

	async function update(field, value) {
		if (!settings || busy) return;
		setBusy(true);
		setError('');
		try {
			const next = await invoke('typst:backend:setSettings', [{ [field]: value }]);
			setSettings((current) => ({ ...current, ...next, residentPageEnabled: next.residentPageEnabled ?? current.residentPageEnabled }));
			if (field === 'residentPageEnabled') {
				try {
					if (value) localStorage.removeItem(KEEP_ALIVE_KEY);
					else localStorage.setItem(KEEP_ALIVE_KEY, 'off');
				} catch {
					/* the host setting remains authoritative */
				}
				window.dispatchEvent(new CustomEvent('typwriter:resident-mode', { detail: value }));
			}
		} catch (e) {
			setError(String(e?.message || e));
		} finally {
			setBusy(false);
		}
	}

	return React.createElement(
		'div',
		{ style: { maxWidth: '760px', padding: '24px', color: 'inherit' } },
		React.createElement('h2', { style: { margin: '0 0 8px', fontSize: '1.25em' } }, 'Typwriter'),
		React.createElement('p', { style: { margin: '0 0 12px', opacity: 0.72, lineHeight: 1.5 } }, '管理 Typst 后端和写作台页面的内存占用。'),
		settings
			? React.createElement(
					React.Fragment,
					null,
					Toggle({
						title: '启用 Typst 后端（tinymist）',
						description: '关闭后停止 tinymist；实时预览、智能补全和诊断不可用，手动编译仍可使用。',
						checked: settings.enabled,
						disabled: busy,
						onChange: (value) => update('enabled', value)
					}),
					Toggle({
						title: '空闲时自动休眠',
						description: '切走 Typwriter 后 30 秒没有后端活动时停止 tinymist，并在再次使用时启动。',
						checked: settings.autoSleep,
						disabled: busy || !settings.enabled,
						onChange: (value) => update('autoSleep', value)
					}),
					Toggle({
						title: '常驻 Typwriter 页面',
						description: '切换到其他 DSH 页面时保留编辑器，返回更快；关闭后离开时释放页面内存。',
						checked: settings.residentPageEnabled,
						disabled: busy,
						onChange: (value) => update('residentPageEnabled', value)
					})
				)
			: React.createElement('p', { style: { opacity: 0.72 } }, error ? '设置加载失败。' : '正在加载设置…'),
		error && React.createElement('p', { role: 'alert', style: { color: 'var(--dsw-alias-danger, #d44)', marginTop: '12px' } }, error)
	);
}
