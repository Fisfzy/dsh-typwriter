// 本地历史（Local History），像 VS Code 那样保存（workbench.localHistory）：文件每次保存都把一份
// 副本放进插件自己的数据目录，于是两个版本之间的工作不只靠撤销保护。
// 布局与 VS Code 的 User/History 相同：每个文件一个文件夹，以路径的哈希命名，里面放副本和一个
// 列出它们的 entries.json。移植自 Texpile 的 electron/src/localHistory.ts（纯 Node ESM，不依赖 Electron）。
//
// VS Code 的规则假定手动保存。Texpile 在停止输入 1.5 秒后自动保存，所以这里按写作工具的做法调整
// （Obsidian：最多每 5 分钟一份快照，保留 7 天）：
// - 同一来源的保存写进当前副本，直到它满 5 分钟，再新开一份：写一小时大约十二份副本，不管暂停多少次。
//   Reload / Discard / Restore 之前留下的副本、作者命名的副本，保持原样
// - 副本按时间保留：7 天内全留，之后每天留最后一份，留 30 天。作者命名的副本留到作者删除
// - 文件最大 1 MB（一个长 .bib 远超 VS Code 的 256 KB），全部加起来有一个上限，超了先删最旧的
// 重命名或移动会带着条目一起走。
//
// 这里任何地方都不读被跟踪的文件本身：窗口把它保存的内容交过来，所以一个路径永远不能被用来
// 把任意文件拉进历史再读出来。
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { extname, isAbsolute, join, normalize, parse, resolve, sep } from 'node:path';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export const LOCAL_HISTORY_LIMITS = {
  mergeWindowMs: 5 * MINUTE,
  maxFileSize: 1024 * 1024,
  keepAllMs: 7 * DAY,
  keepDailyMs: 30 * DAY,
  /** 给一个不停保存数周的文件兜底；时间规则远在这之前就会起作用 */
  maxEntries: 1000,
  maxTotalBytes: 300 * 1024 * 1024
};

/** Texpile 自己记录的来源；其它来源都是作者给副本起的名字 */
const RECORDED = new Set([undefined, 'restored', 'renamed', 'moved', 'before-discard', 'before-restore', 'before-reload', 'shared']);

const named = (entry) => !RECORDED.has(entry.source);

const ENTRIES_FILE = 'entries.json';
const ID_RE = /^[A-Za-z0-9]{4}(\.[^\\/]{1,32})?$/;

/** 四个字符加文件的扩展名，与 VS Code 给副本起名的方式一致；永不与文件已有的一样，比较时不分大小写
 *  （macOS 与 Windows 的磁盘就是这样比的："aB3d" 与 "Ab3D" 相同，新副本会覆盖旧的） */
function randomId(resource, taken) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const ext = extname(resource);
  const used = new Set(taken.map((e) => e.id.toLowerCase()));
  for (;;) {
    const stem = [...randomBytes(4)].map((b) => alphabet[b % alphabet.length]).join('');
    // load() 认不出的扩展名（太长，或以 "." 结尾的名字）就省掉：列不出来的副本永远显示、修剪、删除不了
    const id = ID_RE.test(stem + ext) ? stem + ext : stem;
    if (!used.has(id.toLowerCase())) return id;
  }
}

/** 一个时间落在的日历日，按作者所在的时区 */
function dayOf(timestamp) {
  return new Date(timestamp).toDateString();
}

// ---- IPC 层的参数校验（与上游 localHistoryIpc.ts 一致）----

export function historyPath(p) {
  if (typeof p !== 'string' || !isAbsolute(p)) throw new Error('Not an absolute path');
  return p;
}

export function historyText(s, max = Infinity) {
  if (typeof s !== 'string' || s.length > max) throw new Error('Not a string');
  return s;
}

export class LocalHistory {
  /** `home`：历史存放的目录；`limits`：覆盖默认上限；`base`：便携版 app 的目录（这里不用，保留以对齐上游） */
  constructor(home, limits = {}, base) {
    this.home = home;
    this.base = base;
    this.limits = { ...LOCAL_HISTORY_LIMITS, ...limits };
    // 一次一个操作：保存、移动与恢复可能同时到达，而每个都会根据它读到的重写 entries.json
    this.chain = Promise.resolve();
  }

  queue(op) {
    const next = this.chain.then(op, op);
    this.chain = next.catch(() => undefined);
    return next;
  }

  /** 路径怎么写下来：不是从 app 的目录起（作者可能把 app 挪到盘上别的目录） */
  stored(path) {
    const abs = resolve(path);
    if (!this.base) return abs;
    const root = parse(abs).root;
    return root.toLowerCase() === parse(resolve(this.base)).root.toLowerCase() ? abs.slice(root.length) || '.' : abs;
  }

  /** 写下来的路径，变回它在这台电脑上的位置 */
  absolute(stored) {
    return isAbsolute(stored) || !this.base ? stored : resolve(parse(resolve(this.base)).root, stored);
  }

  /** 路径作为它在这里命名文件的方式，文件系统不分大小写的地方就折叠大小写 */
  key(path) {
    const s = normalize(this.stored(path));
    return process.platform === 'win32' || process.platform === 'darwin' ? s.toLowerCase() : s;
  }

  folder(resource) {
    return join(this.home, createHash('sha1').update(this.key(resource)).digest('hex').slice(0, 16));
  }

  /** 历史文件夹的清单所命名的路径，读不出来时为 null */
  async listedPath(name) {
    try {
      const resource = JSON.parse(await readFile(join(this.home, name, ENTRIES_FILE), 'utf8')).resource;
      return typeof resource === 'string' ? this.absolute(resource) : null;
    } catch {
      return null;
    }
  }

  /**
   * 文件的条目，像 VS Code 一样从文件夹里的副本重建：entries.json 补上标签与时间。
   * 清单丢了或写断了（写入时崩溃）只损失标签；副本仍然列得出，照常修剪与删除。
   */
  async load(resource) {
    const dir = this.folder(resource);
    let names;
    try {
      names = (await readdir(dir)).filter((n) => n !== ENTRIES_FILE && ID_RE.test(n));
    } catch {
      return { version: 1, resource: resolve(resource), entries: [] };
    }
    let listed = [];
    let path = resolve(resource);
    try {
      const parsed = JSON.parse(await readFile(join(dir, ENTRIES_FILE), 'utf8'));
      if (parsed && Array.isArray(parsed.entries)) listed = parsed.entries.filter((e) => ID_RE.test(e.id));
      if (typeof parsed?.resource === 'string') path = this.absolute(parsed.resource);
    } catch {
      // 没有清单，或读不出来：只有副本，按写入时间计
    }
    const present = new Set(names);
    const entries = listed.filter((e) => present.has(e.id));
    const known = new Set(entries.map((e) => e.id));
    for (const id of names) {
      if (known.has(id)) continue;
      const written = await stat(join(dir, id)).catch(() => null);
      if (written) entries.push({ id, timestamp: written.mtimeMs });
    }
    entries.sort((a, b) => a.timestamp - b.timestamp);
    return { version: 1, resource: path, entries };
  }

  async store(resource, model) {
    const dir = this.folder(resource);
    if (!model.entries.length) {
      await rm(dir, { recursive: true, force: true });
      return;
    }
    await mkdir(dir, { recursive: true });
    // 先写在旁边再改名覆盖旧的，崩溃时留下的是这一份或那一份
    const aside = join(dir, `.${ENTRIES_FILE}.${randomBytes(4).toString('hex')}`);
    await writeFile(aside, JSON.stringify({ ...model, resource: this.stored(model.resource) }));
    await rename(aside, join(dir, ENTRIES_FILE));
  }

  /**
   * 按时间保留：最近 7 天的每一份、之前每天的最后一份直到 30 天、更早的不要；作者命名的留下。
   * 最新的一份永远留着，无论多旧，所以一个一个月没碰的文件保留着它被放着时的文本。返回被丢弃的 id。
   */
  thin(model, now) {
    const newest = model.entries.at(-1);
    const lastOfDay = new Map();
    for (const e of model.entries) lastOfDay.set(dayOf(e.timestamp), e);
    const kept = model.entries.filter((e) => {
      if (e === newest || named(e)) return true;
      const age = now - e.timestamp;
      if (age <= this.limits.keepAllMs) return true;
      return age <= this.limits.keepDailyMs && lastOfDay.get(dayOf(e.timestamp)) === e;
    });
    let excess = kept.length - this.limits.maxEntries;
    const final = kept.filter((e) => !(excess > 0 && e !== newest && !named(e) && excess-- > 0));
    const dropped = model.entries.filter((e) => !final.includes(e)).map((e) => e.id);
    model.entries = final;
    return dropped;
  }

  async trim(resource, model, now) {
    for (const id of this.thin(model, now)) await rm(join(this.folder(resource), id), { force: true });
  }

  /**
   * 一次保存：新条目，或者当前条目来自同一类保存且不到 5 分钟时替换它。文件超过大小上限、
   * 或内容与最后一条已持有的一样时什么都不做。解析为条目，没保存时为 null。
   */
  add(resource, content, source, sourceDescription, timestamp = Date.now()) {
    return this.queue(async () => {
      if (Buffer.byteLength(content, 'utf8') > this.limits.maxFileSize) return null;
      const model = await this.load(resource);
      const dir = this.folder(resource);
      const last = model.entries.at(-1);
      // 什么都没改的保存不添加任何东西，不管最后一条是谁做的：否则重命名或恢复之后紧接着 Ctrl+S
      // 会把再做一份（VS Code 的跟踪器也跳过它）。作者按名字要的条目照样保留
      if (last && (last.source === source || !source)) {
        const previous = await readFile(join(dir, last.id), 'utf8').catch(() => null);
        if (previous === content) return last;
      }
      // 只有按文件保存时原样的副本才会聚集：Reload / Discard / Restore 之前留的一份持有别处没有的文本，
      // 作者命名的一份也一样。否则一分钟后的第二次 Reload 会把第一份的文本写掉
      const gathers = !source || source === 'shared' || source === 'renamed' || source === 'moved';
      if (last && gathers && last.source === source && timestamp - (last.started ?? last.timestamp) < this.limits.mergeWindowMs) {
        await writeFile(join(dir, last.id), content);
        last.started ??= last.timestamp;
        last.timestamp = timestamp;
        // 窗口用磁盘上的内容替换重命名的条目时，保留它从哪来
        last.sourceDescription = sourceDescription ?? last.sourceDescription;
        await this.store(resource, model);
        return last;
      }
      await mkdir(dir, { recursive: true });
      const entry = {
        id: randomId(resource, model.entries),
        timestamp,
        started: timestamp,
        ...(source ? { source } : {}),
        ...(sourceDescription ? { sourceDescription } : {})
      };
      model.entries.push(entry);
      // 文件的第一份副本：清单先写，文件夹在任何副本进去之前就说明了它是谁的。没有清单的副本
      // all() 或 move() 都叫不出名字；清单有而副本没到，只丢那一条（load() 会跳过）
      if (model.entries.length === 1) await this.store(resource, model);
      await writeFile(join(dir, entry.id), content);
      await this.trim(resource, model, timestamp);
      await this.store(resource, model);
      return entry;
    });
  }

  /** 最旧的在前，与 VS Code 一致 */
  list(resource) {
    return this.queue(async () => (await this.load(resource)).entries);
  }

  /** 一条条目的内容；id 不在文件的历史清单里时为 null */
  read(resource, id) {
    return this.queue(async () => {
      const model = await this.load(resource);
      if (!model.entries.some((e) => e.id === id)) return null;
      return readFile(join(this.folder(resource), id), 'utf8').catch(() => null);
    });
  }

  remove(resource, id) {
    return this.queue(async () => {
      const model = await this.load(resource);
      const at = model.entries.findIndex((e) => e.id === id);
      if (at < 0) return false;
      model.entries.splice(at, 1);
      await rm(join(this.folder(resource), id), { force: true });
      await this.store(resource, model);
      return true;
    });
  }

  /** VS Code 的重命名：条目的标签，也就是它的 source */
  rename(resource, id, label) {
    return this.queue(async () => {
      const name = label.trim();
      const model = await this.load(resource);
      const entry = model.entries.find((e) => e.id === id);
      if (!entry || !name) return false;
      entry.source = name;
      await this.store(resource, model);
      return true;
    });
  }

  /**
   * `under` 之下每个有历史的文件，最新的在前，不管它还在不在：VS Code 的 Find Entry to Restore，
   * 已删除文件的副本就是靠它找到的。
   */
  all(under) {
    return this.queue(async () => {
      // 盘符根上的项目已经以分隔符结尾；便携版 app 自己盘的根存成 '.'，盘上的一切都在它之下
      const key = this.key(under);
      const prefix = key === '.' ? '' : key.endsWith(sep) ? key : key + sep;
      let folders;
      try {
        folders = await readdir(this.home);
      } catch {
        return [];
      }
      const found = [];
      for (const name of folders) {
        const resource = await this.listedPath(name);
        if (resource === null || !this.key(resource).startsWith(prefix)) continue;
        const { entries } = await this.load(resource);
        if (entries.length) found.push({ resource, count: entries.length, newest: entries.at(-1).timestamp });
      }
      return found.sort((a, b) => b.newest - a.newest);
    });
  }

  /** VS Code 的 Delete All：每个文件的每一条 */
  removeAll() {
    return this.queue(() => rm(this.home, { recursive: true, force: true }));
  }

  /** 所有副本一起占的空间，字节 */
  usage() {
    return this.queue(async () => (await this.sizes()).reduce((sum, c) => sum + c.size, 0));
  }

  /** 磁盘上每个副本，带它的大小与所属的文件 */
  async sizes() {
    let folders;
    try {
      folders = await readdir(this.home);
    } catch {
      return [];
    }
    const out = [];
    for (const name of folders) {
      const resource = await this.listedPath(name);
      if (resource === null) continue;
      for (const entry of (await this.load(resource)).entries) {
        const s = await stat(join(this.home, name, entry.id)).catch(() => null);
        if (s) out.push({ resource, entry, size: s.size });
      }
    }
    return out;
  }

  /**
   * 内务整理，隔一段时间跑一次而不是每次保存都跑：每个文件的历史按时间修剪（放着不管的文件否则
   * 永远不修剪，因为修剪发生在保存时），然后跨所有文件删最旧的副本，直到总量低于上限。
   * 每个文件的最新副本最后才删，作者命名的根本不删。
   */
  prune(now = Date.now()) {
    return this.queue(async () => {
      let folders;
      try {
        folders = await readdir(this.home);
      } catch {
        return;
      }
      for (const name of folders) {
        const resource = await this.listedPath(name);
        if (resource === null) continue;
        const model = await this.load(resource);
        if (!model.entries.length) continue;
        const before = model.entries.length;
        await this.trim(resource, model, now);
        if (model.entries.length !== before) await this.store(resource, model);
      }
      const copies = await this.sizes();
      let total = copies.reduce((sum, c) => sum + c.size, 0);
      if (total <= this.limits.maxTotalBytes) return;
      const newest = new Map();
      for (const c of copies) newest.set(c.resource, Math.max(newest.get(c.resource) ?? 0, c.entry.timestamp));
      // 最旧的在前，每个文件的最新副本排在其它所有副本之后。作者命名的副本不在其中：
      // 作者被告知它会留到删除为止，而它通常就是最旧的
      const order = copies
        .filter((c) => !named(c.entry))
        .sort(
          (a, b) =>
            Number(a.entry.timestamp === newest.get(a.resource)) - Number(b.entry.timestamp === newest.get(b.resource)) ||
            a.entry.timestamp - b.entry.timestamp
        );
      const drop = new Map();
      for (const c of order) {
        if (total <= this.limits.maxTotalBytes) break;
        total -= c.size;
        drop.set(c.resource, (drop.get(c.resource) ?? new Set()).add(c.entry.id));
      }
      for (const [resource, ids] of drop) {
        const model = await this.load(resource);
        model.entries = model.entries.filter((e) => !ids.has(e.id));
        for (const id of ids) await rm(join(this.folder(resource), id), { force: true });
        await this.store(resource, model);
      }
    });
  }

  /**
   * 文件或文件夹被重命名或移动：`from` 之下每个文件的条目带到新路径，与新路径已有的条目合并，
   * 并多加一条说明它从哪来。这里不从磁盘读任何东西，所以那一条先是文件自己最新一份的副本；
   * 窗口随后交来文件现在持有的内容（moveLocalHistory），在合并窗口内替换它，与 VS Code 的条目
   * 是文件本身的副本一样。解析为新的路径。`record` 为 false（关闭了保留本地历史）时带走条目、不添加。
   */
  move(from, to, record = true) {
    return this.queue(async () => {
      const src = this.key(from);
      // 文件本身由它自己的文件夹找到，文件夹名来自它的路径，所以读不出的清单不会把副本困在旧名字下
      // （load() 会重建它）。被移动文件夹下的文件只能靠清单找到，它们的路径写在清单里。
      const sources = [];
      if ((await this.load(from)).entries.length) sources.push(resolve(from));
      let folders = [];
      try {
        folders = await readdir(this.home);
      } catch {
        // 还什么都没保存
      }
      for (const name of folders) {
        const resource = await this.listedPath(name);
        if (resource !== null && this.key(resource).startsWith(src + sep)) sources.push(resource);
      }
      const moved = [];
      for (const source of sources) {
        const target = resolve(to) + resolve(source).slice(resolve(from).length);
        if (await this.carry(source, target, record)) moved.push(target);
      }
      return moved;
    });
  }

  /** 一个文件的条目搬到新路径；它本来没有条目时为 false。只有每一份副本都过去了才删旧文件夹：
   *  另一个程序短暂占着一份（索引器、Windows 上的病毒扫描）会留住这个文件夹与里面的其余部分，
   *  而不是把它们弄丢 */
  async carry(source, target, record) {
    const carried = (await this.load(source)).entries;
    if (!carried.length) return false;
    const fromDir = this.folder(source);
    const toDir = this.folder(target);
    // 在 macOS 或 Windows 上只改大小写的重命名用的是同一个文件夹：没什么可搬的
    const same = fromDir === toDir;
    const into = same ? { version: 1, resource: target, entries: carried } : await this.load(target);
    let complete = true;
    // 这个文件过去了的最新副本，下面那条会重复它：`into` 里最新可能是另一个文件的（早先从新路径删掉的）
    let newest = same ? carried.at(-1) : undefined;
    if (!same) {
      await mkdir(toDir, { recursive: true });
      for (const entry of carried) {
        let bytes;
        try {
          bytes = await readFile(join(fromDir, entry.id));
        } catch (e) {
          if (e?.code !== 'ENOENT') complete = false;
          continue;
        }
        // 比较时不分大小写，像 macOS 与 Windows 的磁盘那样：新路径已有同名副本时会被覆盖，
        // 所以这一份拿一个自己的名字
        const taken = into.entries.some((e) => e.id.toLowerCase() === entry.id.toLowerCase());
        const copy = taken ? { ...entry, id: randomId(target, into.entries) } : entry;
        await writeFile(join(toDir, copy.id), bytes);
        into.entries.push(copy);
        newest = copy;
      }
      into.entries.sort((a, b) => a.timestamp - b.timestamp);
    }
    into.resource = target;
    const now = Date.now();
    if (newest && record) {
      const entry = {
        id: randomId(target, into.entries),
        timestamp: now,
        started: now,
        source: resolve(target, '..') === resolve(source, '..') ? 'renamed' : 'moved',
        sourceDescription: source
      };
      const bytes = await readFile(join(toDir, newest.id)).catch(() => null);
      if (bytes) {
        await writeFile(join(toDir, entry.id), bytes);
        into.entries.push(entry);
      }
    }
    // 这里不修剪：移动不是放开任何东西的理由，下一次保存或 prune() 按同样的规则做
    await this.store(target, into);
    if (!same && complete) await rm(fromDir, { recursive: true, force: true });
    return true;
  }
}
