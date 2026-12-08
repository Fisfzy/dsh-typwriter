// ACP 客户端宿主：驱动 DSH 或本地代理，把标准 ACP v1 事件翻译成面板认识的形状。
// 协议是 newline-delimited JSON-RPC（一行一个消息）。stdout 里混入的非 JSON 日志直接跳过到 stderr，
// 不需要单独的清洗进程。
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { delimiter, isAbsolute, join, relative } from 'node:path';
import { findOnPath, isProgram, toolEnv, windowsDshLaunch } from './programs.js';
import { dshHome } from './state.js';

const SKIP_DIRS = new Set(['node_modules', '.git', '.texpile', '.workbuddy', 'out', 'output', '__pycache__']);
const AUTH_REQUIRED = -32000;
let nextPermissionId = 1;

export function localAcpLaunch(raw) {
  try {
    const argv = JSON.parse(raw);
    if (!Array.isArray(argv) || !argv.length || argv.some((arg) => typeof arg !== 'string' || arg.includes('\0'))) return null;
    const [command, ...args] = argv;
    if (!isAbsolute(command) || (process.platform === 'win32' && !/\.exe$/i.test(command))) return null;
    return { command, argsFor: () => args };
  } catch {
    return null;
  }
}

/** 一轮前后对比用：只记 mtime/size，够判断增删改 */
async function snapshot(root) {
  const map = new Map();
  if (!root || !existsSync(root)) return map;
  async function walk(dir, depth) {
    if (depth > 12) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) await walk(full, depth + 1);
      } else if (e.isFile()) {
        try {
          const st = await stat(full);
          map.set(full, `${Math.round(st.mtimeMs)}:${st.size}`);
        } catch {
          /* ignore */
        }
      }
    }
  }
  await walk(root, 0);
  return map;
}

export class AcpHost {
  /**
   * @param emit    (channel, payload) => void
   * @param options { binDir, command, workspace() }
   */
  constructor(emit, options = {}) {
    this.emit = emit;
    this.binDir = options.binDir;
    this.command = options.command || 'dsh';
    this.argsFor = options.argsFor || (() => ['--profile', 'acp']);
    this.workspace = options.workspace || (() => null);
    this.local = options.local === true;

    this.child = null;
    this.buf = '';
    this.nextId = 1;
    this.pending = new Map(); // requestId -> {resolve, reject}
    this.pendingPermissions = new Map(); // acp requestId -> {resolve}
    this.sessionId = null;
    this.cwd = null;
    this.starting = null;
    this.loading = null;
    this.turn = null;
    this.ready = null;
    this.newSessionUpdates = null;
  }

  #env() {
    if (process.platform !== 'win32') return toolEnv(this.binDir);
    const sysRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
    const npmDir = join(process.env.APPDATA || '', 'npm');
    return toolEnv(this.binDir, [
      ...(existsSync(npmDir) ? [npmDir] : []),
      join(sysRoot, 'System32')
    ]);
  }

  #launch() {
    if (this.local) {
      return isProgram(this.command) ? { command: this.command, args: this.argsFor(), env: this.#env() } : null;
    }
    if (process.platform === 'win32') return windowsDshLaunch(this.argsFor());
    const env = this.#env();
    const path = env.PATH.split(delimiter).filter(isAbsolute).join(delimiter);
    const command = findOnPath(this.command, path);
    return command ? { command, args: this.argsFor(), env } : null;
  }

  /** dsh 是否可用（面板的 detect()） */
  detect() {
    const found = !!this.#launch();
    if (this.local) return { custom: found };
    return {
      dsh: found,
      // 其余预设我们没有运行时，直接报"没装"，面板会灰掉而不是点了才失败
      codex: false,
      claude: false,
      opencode: false,
      copilot: false,
      gemini: false
    };
  }

  #write(msg) {
    this.child?.stdin.write(JSON.stringify(msg) + '\n');
  }

  #request(method, params, timeoutMs = 30000) {
    if (!this.child) return Promise.reject(new Error('ACP 会话未就绪'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      let timer = null;
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          if (this.pending.delete(id)) reject(new Error(`${method} 超时（${Math.round(timeoutMs / 1000)}s 无响应）`));
        }, timeoutMs);
      }
      this.pending.set(id, {
        resolve: (v) => {
          if (timer) clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          if (timer) clearTimeout(timer);
          reject(e);
        }
      });
      this.#write({ jsonrpc: '2.0', id, method, params });
    });
  }

  #notify(method, params) {
    this.#write({ jsonrpc: '2.0', method, params });
  }

  /** 一行一行地吃；非 JSON 行改投 stderr */
  #feed(chunk) {
    this.buf += chunk;
    let idx;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx).trim();
      this.buf = this.buf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        if (!this.local) process.stderr.write(`[typwriter:acp] non-protocol stdout: ${line.slice(0, 200)}\n`);
        continue;
      }
      if (msg && typeof msg === 'object') this.#onMessage(msg);
    }
  }

  #onMessage(msg) {
    // 服务器的响应
    if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined)) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(Object.assign(new Error(msg.error.message || 'ACP 请求失败'), { code: msg.error.code }));
      else p.resolve(msg.result);
      return;
    }
    // 服务器发来的请求（权限确认）
    if (msg.id !== undefined && msg.method) {
      if (msg.method === 'session/request_permission') {
        this.#askPermission(msg);
        return;
      }
      this.#write({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not supported' } });
      return;
    }
    // 通知
    if (msg.method === 'session/update') {
      const update = msg.params?.update;
      const id = msg.params?.sessionId;
      if (update && (!this.local || (id && id === (this.loading ?? this.sessionId)))) {
        this.emit('acp:event', { type: 'update', update });
      } else if (update && this.newSessionUpdates && this.newSessionUpdates.length < 100) {
        this.newSessionUpdates.push({ id, update });
      }
      return;
    }
  }

  #askPermission(msg) {
    const params = msg.params || {};
    const options = Array.isArray(params.options)
      ? params.options.filter((p) => typeof p?.optionId === 'string' && typeof p.name === 'string' && typeof p.kind === 'string')
      : [];
    if (this.local && (
      !this.turn || !this.sessionId || params.sessionId !== this.sessionId ||
      this.workspace() !== this.cwd || !options.length || this.turn.cancelled
    )) {
      this.#write({ jsonrpc: '2.0', id: msg.id, result: { outcome: { outcome: 'cancelled' } } });
      return;
    }
    const id = String(nextPermissionId++);
    this.pendingPermissions.set(id, { options, resolve: (optionId) => {
      this.pendingPermissions.delete(id);
      this.#write({
        jsonrpc: '2.0',
        id: msg.id,
        result: optionId ? { outcome: { outcome: 'selected', optionId } } : { outcome: { outcome: 'cancelled' } }
      });
      this.emit('acp:event', { type: 'permission-done', id });
    } });
    this.emit('acp:event', {
      type: 'permission',
      id,
      toolCall: { title: params.toolCall?.title ?? '需要授权' },
      options
    });
  }

  /** 启动一个对话：起进程 → initialize → session/new
   *  并发安全：面板可能重复调用 start()，第二次必须复用第一次的结果，
   *  否则第二次的 close() 会把第一次刚开始的子进程杀掉，第一个 Promise 永远不 resolve（表现为一直转圈）。 */
  async start({ fresh = false, expectedRoot } = {}) {
    const cwd = this.workspace();
    if (this.local && expectedRoot !== undefined && expectedRoot !== cwd) {
      return { ok: false, reason: 'no-folder' };
    }
    if (this.starting && this.cwd === cwd) return this.starting;
    if (!fresh && this.child && this.sessionId && this.cwd === cwd) {
      if (!this.turn && !this.loading) this.#emitReady();
      return { ok: true, agent: this.local ? 'custom' : 'dsh' };
    }
    this.close();
    const starting = this.#startOnce(cwd);
    this.starting = starting;
    try {
      return await starting;
    } finally {
      if (this.starting === starting) this.starting = null;
    }
  }

  #emitReady(configOptions) {
    this.emit('acp:event', { ...this.ready, type: 'state', state: 'ready', chat: this.sessionId, configOptions });
  }

  #done(child, detail) {
    if (this.child !== child) return;
    this.close();
    this.emit('acp:event', { type: 'state', state: 'failed', detail });
  }

  async #startOnce(cwd) {
    if (!cwd || (this.local && !isAbsolute(cwd))) {
      return { ok: false, reason: 'no-folder' };
    }
    const launch = this.#launch();
    if (!launch) {
      return { ok: false, reason: 'missing', program: this.command };
    }
    this.cwd = cwd;
    this.emit('acp:event', { type: 'state', state: 'starting' });

    let child;
    try {
      child = spawn(launch.command, launch.args, {
        cwd,
        env: launch.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        windowsVerbatimArguments: launch.windowsVerbatimArguments
      });
    } catch (e) {
      this.emit('acp:event', { type: 'state', state: 'failed', detail: String(e?.message || e) });
      return { ok: false, reason: 'missing', program: this.command };
    }
    this.child = child;
    this.buf = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => { if (this.child === child) this.#feed(c); });
    this.stderrTail = '';
    child.stderr.on('data', (c) => {
      if (!this.local && this.child === child) this.stderrTail = (this.stderrTail + c).slice(-4000);
    });
    child.stdin.on('error', () => this.#done(child, 'ACP 进程关闭了输入'));
    child.on('error', (e) => {
      this.#done(child, String(e?.message || e));
    });
    child.on('close', (code) => {
      const tail = (this.stderrTail || '').trim().split('\n').slice(-3).join(' ');
      this.#done(child, `ACP 进程退出（code ${code}）${tail ? '：' + tail.slice(0, 300) : ''}`);
    });

    try {
      const init = await this.#request(
        'initialize',
        {
          protocolVersion: 1,
          clientCapabilities: {}
        },
        60000
      );
      if (this.child !== child) return { ok: false, reason: 'failed' };
      if (this.local && init?.protocolVersion !== 1) throw new Error('本地代理必须支持 ACP v1');
      if (this.local) this.newSessionUpdates = [];
      const res = await this.#request('session/new', { cwd, mcpServers: [] }, 60000);
      if (this.child !== child) return { ok: false, reason: 'failed' };
      this.sessionId = res?.sessionId ?? null;
      if (!this.sessionId) throw new Error('session/new 未返回 sessionId');
      const caps = init?.agentCapabilities;
      this.ready = {
        title: this.local ? (init?.agentInfo?.title || init?.agentInfo?.name || 'Local ACP') : 'DeepSeek Harness',
        takesSelection: !this.local || caps?.promptCapabilities?.embeddedContext === true,
        takesImages: this.local && caps?.promptCapabilities?.image === true,
        history: !this.local || (caps?.loadSession === true && !!caps?.sessionCapabilities?.list)
      };
      this.#emitReady(res.configOptions);
      for (const { id, update } of this.newSessionUpdates ?? []) {
        if (id === this.sessionId) this.emit('acp:event', { type: 'update', update });
      }
      this.newSessionUpdates = null;
      return { ok: true, agent: this.local ? 'custom' : 'dsh' };
    } catch (e) {
      const reason = e?.code === AUTH_REQUIRED ? 'signed-out' : 'failed';
      const detail = this.#errorDetail(e);
      if (this.child === child) {
        this.close();
        this.emit('acp:event', { type: 'state', state: reason, detail });
      }
      return { ok: false, reason, detail };
    }
  }

  #errorDetail(error) {
    if (error?.code === AUTH_REQUIRED && this.local) return '请在宿主机的终端按代理自己的说明登录，然后重试。';
    return String(error?.message || error);
  }

  /** 一轮对话：前后快照比对出改动清单 */
  async prompt(blocks) {
    const { child, sessionId, cwd } = this;
    if (!child || !sessionId || this.turn || this.loading || (this.local && this.workspace() !== cwd)) {
      return { ok: false, error: '会话未就绪', changes: [] };
    }
    const turn = { cancelled: false, sent: false, timer: null };
    this.turn = turn;
    this.emit('acp:event', { type: 'state', state: 'working' });
    try {
      const before = await snapshot(cwd);
      if (this.turn !== turn) return { ok: false, error: 'ACP 会话已关闭', changes: [] };
      if (turn.cancelled) return { ok: true, stopReason: 'cancelled', changes: [] };
      turn.sent = true;
      const res = await this.#request('session/prompt', {
        sessionId,
        prompt: Array.isArray(blocks) ? blocks : []
      }, 0); // 一轮对话可能很久，不设超时
      turn.sent = false;
      clearTimeout(turn.timer);
      const after = await snapshot(cwd);
      const changes = [];
      for (const [path, sig] of after) {
        if (!before.has(path)) changes.push({ path, kind: 'added', before: null });
        else if (before.get(path) !== sig) changes.push({ path, kind: 'modified', before: null });
      }
      for (const path of before.keys()) {
        if (!after.has(path)) changes.push({ path, kind: 'deleted', before: null });
      }
      return { ok: true, stopReason: res?.stopReason ?? null, changes };
    } catch (e) {
      if (e?.code === AUTH_REQUIRED && this.turn === turn) {
        this.close();
        this.emit('acp:event', { type: 'state', state: 'signed-out', detail: this.#errorDetail(e) });
      }
      return { ok: false, error: this.#errorDetail(e), changes: [] };
    } finally {
      clearTimeout(turn.timer);
      if (this.turn === turn) {
        this.turn = null;
        this.#cancelPermissions();
        this.#emitReady();
      }
    }
  }

  cancel() {
    const { child, sessionId, turn } = this;
    if (turn && !turn.cancelled) {
      turn.cancelled = true;
      if (turn.sent) {
        this.#notify('session/cancel', { sessionId });
        turn.timer = setTimeout(() => this.#done(child, 'ACP 代理未响应取消。请重新打开会话。'), 5000);
      }
    }
    this.#cancelPermissions();
  }

  #cancelPermissions() {
    for (const p of [...this.pendingPermissions.values()]) p.resolve(null);
  }

  answer(id, optionId) {
    if (this.local && this.workspace() !== this.cwd) return;
    const p = this.pendingPermissions.get(String(id));
    if (p && (optionId === null || p.options.some((option) => option?.optionId === optionId))) {
      p.resolve(optionId);
    }
  }

  async setConfig(configId, value) {
    if (!this.sessionId || (this.local && this.workspace() !== this.cwd)) return;
    const { child, sessionId } = this;
    try {
      const res = await this.#request('session/set_config_option', {
        sessionId,
        configId,
        value
      });
      if (this.child === child && this.sessionId === sessionId && Array.isArray(res?.configOptions)) {
        this.emit('acp:event', { type: 'update', update: { sessionUpdate: 'config_option_update', configOptions: res.configOptions } });
      }
    } catch {
      /* 不支持就静默 */
    }
  }

  async chats() {
    const { child, cwd } = this;
    if (!this.ready?.history || (this.local && this.workspace() !== cwd)) return [];
    try {
      const res = await this.#request('session/list', this.local ? { cwd } : {});
      if (this.child !== child) return [];
      const list = Array.isArray(res?.sessions) ? res.sessions : [];
      if (this.local) {
        return list
          .filter((s) => typeof s?.sessionId === 'string' && typeof s.cwd === 'string' && isAbsolute(s.cwd) && !relative(cwd, s.cwd))
          .map((s) => ({ id: s.sessionId, title: s.title ?? null, updatedAt: s.updatedAt ?? null }));
      }
      // DSH 的 session/list 不带时间：每个会话在 ~/.dsh/sessions/<编码工作区>/<id> 有目录，
      // 用目录 mtime 补上 updatedAt（一次遍历建映射，列表最多百来条）
      const mtimes = new Map();
      const base = join(dshHome(), 'sessions');
      for (const ws of await readdir(base).catch(() => [])) {
        for (const id of await readdir(join(base, ws)).catch(() => [])) {
          const st = await stat(join(base, ws, id)).catch(() => null);
          if (st?.isDirectory()) mtimes.set(id, st.mtime.toISOString());
        }
      }
      return list.map((s) => {
        const id = String(s.sessionId ?? s.id ?? '');
        return {
          id,
          title: s.title ?? null,
          updatedAt: s.updatedAt ?? mtimes.get(id) ?? null
        };
      });
    } catch {
      return [];
    }
  }

  async openChat(id) {
    if (!this.ready?.history || typeof id !== 'string' || !id || this.turn || this.loading) {
      return { ok: false, error: '无法打开 ACP 会话' };
    }
    const { child, cwd } = this;
    this.loading = id;
    try {
      if (this.local && (!(await this.chats()).some((s) => s.id === id) || this.workspace() !== cwd)) {
        return { ok: false, error: '此 ACP 会话不在当前工作区' };
      }
      if (this.child !== child) return { ok: false, error: 'ACP 会话已关闭' };
      const res = await this.#request(this.local ? 'session/load' : 'session/resume', { sessionId: id, cwd, mcpServers: [] });
      if (this.child !== child) return { ok: false, error: 'ACP 会话已关闭' };
      this.sessionId = res?.sessionId ?? id;
      this.#emitReady(res?.configOptions);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String(e?.message || e) };
    } finally {
      if (this.child === child) this.loading = null;
    }
  }

  close() {
    const child = this.child;
    this.child = null;
    this.sessionId = null;
    this.ready = null;
    this.starting = null;
    this.loading = null;
    this.newSessionUpdates = null;
    clearTimeout(this.turn?.timer);
    this.turn = null;
    for (const request of this.pending.values()) request.reject(new Error('ACP 会话已关闭'));
    this.pending.clear();
    this.#cancelPermissions();
    if (!child) return;
    try {
      child.stdin.end();
    } catch {
      /* ignore */
    }
    try {
      child.kill();
    } catch {
      /* ignore */
    }
  }
}
