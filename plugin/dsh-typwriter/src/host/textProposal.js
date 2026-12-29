import { access, copyFile, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AcpHost } from './acp.js';

const TOOL_POLICY = new URL('./review-only-tools.mjs', import.meta.url);

function overlayFor(pluginFile) {
	return `- insert:
    - id: typwriter-review-only-tools
      name: '${pluginFile}'
`;
}

export function textProposalRunner(binDir) {
  let active = null;

  return {
    async run({ id, prompt, system, model } = {}) {
      if (active) return { ok: false, error: '上一次修改建议还在生成' };
      const stop = new AbortController();
      active = { id, stop };
      let cwd;
      let host;
      let timeout;
      try {
        cwd = await mkdtemp(join(tmpdir(), 'typwriter-proposal-'));
        const policyFile = join(cwd, 'review-only-tools.mjs');
        await copyFile(TOOL_POLICY, policyFile);
        const policyUrl = pathToFileURL(await realpath(policyFile)).href;
        await writeFile(join(cwd, 'review-only.yml'), overlayFor(policyUrl));
          stop.signal.throwIfAborted();
          let text = '';
          let requestedTools = false;
          host = new AcpHost((_channel, payload) => {
            if (payload?.type === 'permission') host.answer(payload.id, null);
          if (payload?.type === 'state' && payload.state === 'failed') {
            stop.abort(new Error(payload.detail || '修改建议会话启动失败'));
          }
            if (payload?.type === 'update' && payload.update?.sessionUpdate === 'agent_message_chunk') {
              const c = payload.update.content;
              if (c?.type === 'text' && typeof c.text === 'string') text += c.text;
            }
            if (payload?.type === 'update' && payload.update?.sessionUpdate === 'tool_call') requestedTools = true;
        }, { binDir, argsFor: () => ['--profile', 'acp', '--patch', './review-only.yml'], workspace: () => cwd });
        const stopped = new Promise((_, reject) => {
          stop.signal.addEventListener('abort', () => reject(stop.signal.reason), { once: true });
        });
        timeout = setTimeout(() => stop.abort(new Error('生成修改建议超时，请重试')), 120_000);
          const st = await Promise.race([host.start(), stopped]);
          if (!st.ok) return { ok: false, error: '修改建议不可用，请检查 DSH 是否已安装并支持只读提案' };
          // A host may accept session/new even if it ignored the profile overlay. Don't send paper text then.
          if (!(await access(join(cwd, 'review-only.ready')).then(() => true, () => false))) {
            return { ok: false, error: 'DSH 未加载只读提案策略，未发送论文内容' };
          }
          if (model?.provider && model?.model) {
            const configured = await host.setModel(model);
            if (!configured) return { ok: false, error: 'DSH ACP 未接受独立圈选模型，未发送论文内容' };
          }
          stop.signal.throwIfAborted();
          const message = system ? `${system}\n\n${prompt ?? ''}` : String(prompt ?? '');
          const r = await Promise.race([host.prompt([{ type: 'text', text: message }]), stopped]);
          if (!r.ok || r.stopReason !== 'end_turn' || requestedTools || r.changes.length) {
          return { ok: false, error: r.error || 'AGENT 没有正常完成修改建议' };
        }
        return text.trim() ? { ok: true, text } : { ok: false, error: 'AGENT 没有返回内容' };
      } catch (e) {
        if (e?.name === 'AbortError') return { ok: false, cancelled: true, error: '已取消修改建议' };
        return { ok: false, error: String(e?.message || e) };
      } finally {
        clearTimeout(timeout);
        host?.close();
        if (cwd) await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
        active = null;
      }
    },
    cancel(id) {
      if (active?.id === id) active.stop.abort();
      return null;
    }
  };
}
