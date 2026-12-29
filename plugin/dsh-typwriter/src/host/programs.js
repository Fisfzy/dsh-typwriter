import { accessSync, constants, statSync } from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const EXTS = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];

function pluginBinDir() {
  return join(process.env.TYPWRITER_PLUGIN_ROOT || resolve(HERE, '..', '..'), 'bin');
}

function dirKey(dir) {
  const path = resolve(dir);
  return process.platform === 'win32' ? path.toLowerCase() : path;
}

export function cleanDirList(dirs) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(dirs) ? dirs : [dirs]) {
    const dir = typeof raw === 'string' ? raw.trim().replace(/^"(.*)"$/, '$1') : '';
    if (!dir || seen.has(dirKey(dir))) continue;
    seen.add(dirKey(dir));
    out.push(dir);
  }
  return out;
}

export function userToolDirs(settings) {
  const value = settings && typeof settings === 'object' ? settings : {};
  return cleanDirList(value.toolDirs ?? value.toolchainDirs);
}

export function extraDirsOf(getExtraDirs) {
  if (typeof getExtraDirs !== 'function') return [];
  try {
    const dirs = getExtraDirs();
    return Array.isArray(dirs) ? dirs : [];
  } catch {
    return [];
  }
}

function inheritedPath(env) {
  const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH');
  return key ? String(env[key] ?? '') : '';
}

function isDirectory(dir) {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function ownToolDirs({ binDir, extraDirs = [], pluginBin } = {}) {
  const seen = new Set();
  const out = [];
  const add = (raw) => {
    const dir = typeof raw === 'string' ? raw.trim().replace(/^"(.*)"$/, '$1') : '';
    if (!dir || seen.has(dirKey(dir)) || !isDirectory(dir)) return;
    seen.add(dirKey(dir));
    out.push(dir);
  };
  for (const dir of cleanDirList(extraDirs)) add(dir);
  add(binDir);
  add(pluginBin);
  return out;
}

export function resolveToolDirs({ binDir, extraDirs = [], env = process.env, pluginBin = pluginBinDir() } = {}) {
  const seen = new Set();
  const out = [];
  const add = (dir) => {
    const key = dirKey(dir);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(dir);
  };
  for (const dir of ownToolDirs({ binDir, extraDirs, pluginBin })) add(dir);
  for (const raw of inheritedPath(env).split(delimiter)) {
    const dir = raw.trim().replace(/^"(.*)"$/, '$1');
    if (dir && isDirectory(dir)) add(dir);
  }
  return out;
}

export function buildToolEnv({ binDir, extraDirs = [], windowsDirs = [], env = process.env, pluginBin = pluginBinDir() } = {}) {
  const out = { ...env };
  const own = ownToolDirs({ binDir, extraDirs, pluginBin });
  const seen = new Set(own.map(dirKey));
  const paths = [...own];
  for (const dir of [...cleanDirList(windowsDirs), ...inheritedPath(env).split(delimiter)]) {
    const clean = dir.trim().replace(/^"(.*)"$/, '$1');
    if (!clean || seen.has(dirKey(clean))) continue;
    seen.add(dirKey(clean));
    paths.push(clean);
  }
  out.PATH = paths.join(delimiter);
  for (const key of Object.keys(out)) {
    if (key !== 'PATH' && key.toUpperCase() === 'PATH') delete out[key];
  }
  return out;
}

export function toolEnv(binDir, windowsDirs = [], extraDirs = []) {
  return buildToolEnv({ binDir, windowsDirs, extraDirs });
}

export function isProgram(path) {
  try {
    if (!statSync(path).isFile()) return false;
    if (process.platform !== 'win32') accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findOnPath(name, path = process.env.PATH || process.env.Path || '') {
  for (const dir of String(path || '').split(delimiter).filter(Boolean)) {
    const candidate = resolve(dir, name);
    if (isProgram(candidate)) return candidate;
  }
  return null;
}

export function findExecutable(name, { binDir, extraDirs = [], env = process.env, dirs, pluginBin } = {}) {
  if (typeof name !== 'string' || !name) return null;
  for (const dir of dirs ?? resolveToolDirs({ binDir, extraDirs, env, pluginBin })) {
    for (const ext of EXTS) {
      const candidate = join(dir, `${name}${ext}`);
      if (isProgram(candidate)) return candidate;
    }
  }
  return null;
}

export function findTinymist(binDir, managedOnly = false, extraDirs = [], { env = process.env, pluginBin } = {}) {
  const name = process.platform === 'win32' ? 'tinymist.exe' : 'tinymist';
  const managed = typeof binDir === 'string' ? binDir.trim() : '';
  const managedKey = managed ? dirKey(managed) : null;
  const hit = (dir, source) => {
    const command = dir ? join(dir, name) : '';
    return command && isProgram(command) ? { command, source } : null;
  };
  if (!managedOnly) {
    for (const dir of cleanDirList(extraDirs)) {
      if (dirKey(dir) === managedKey) continue;
      const found = hit(dir, 'user');
      if (found) return found;
    }
  }
  const own = hit(managed, 'managed');
  if (own) return own;
  if (managedOnly) return null;
  const bundled = hit(pluginBin ?? pluginBinDir(), 'managed');
  if (bundled) return bundled;
  const command = findOnPath(name, inheritedPath(env));
  return command ? { command, source: 'path' } : null;
}

function cleanEnvValue(value) {
  return typeof value === 'string' ? value.trim().replace(/^"(.*)"$/, '$1') : '';
}

function cliNames(name, platform) {
  if (platform !== 'win32' || /\.(cmd|exe|bat)$/i.test(name)) return [name];
  return [`${name}.cmd`, `${name}.exe`, `${name}.bat`, name];
}

function findInDirs(names, dirs) {
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = resolve(dir, name);
      if (isProgram(candidate)) return candidate;
    }
  }
  return null;
}

function resourcesFromInstallDir(installDir) {
  const bases = [];
  let current = resolve(installDir);
  for (;;) {
    const lower = basename(current).toLowerCase();
    if (lower === 'app.asar' || lower === 'app.asar.unpacked') bases.push(dirname(current));
    if (lower === 'resources') bases.push(current);
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return bases;
}

export function findDshCli(commandOrOptions = {}, maybeOptions = {}) {
  const options = typeof commandOrOptions === 'string'
    ? { ...(maybeOptions && typeof maybeOptions === 'object' ? maybeOptions : {}), command: commandOrOptions }
    : (commandOrOptions && typeof commandOrOptions === 'object' ? commandOrOptions : {});
  const platform = typeof options.platform === 'string' && options.platform ? options.platform : process.platform;
  const safeEnv = options.env && typeof options.env === 'object'
    ? options.env
    : (options.env === undefined ? process.env : {});
  const execPath = options.execPath === undefined ? process.execPath : options.execPath;
  const pluginBin = options.pluginBin === undefined ? pluginBinDir() : options.pluginBin;
  const extraDirs = Array.isArray(options.extraDirs) ? options.extraDirs : [];
  const command = typeof options.command === 'string' && options.command.trim() ? options.command.trim() : 'dsh';
  const names = cliNames(command, platform);

  if (isAbsolute(command) || /[\\/]/.test(command)) {
    const base = resolve(command);
    const direct = platform === 'win32' && !/\.(cmd|exe|bat)$/i.test(command)
      ? [base, `${base}.cmd`, `${base}.exe`, `${base}.bat`]
      : [base];
    for (const candidate of direct) {
      if (isProgram(candidate)) return candidate;
    }
    return null;
  }

  const pathValue = typeof options.path === 'string' ? options.path : inheritedPath(safeEnv);
  const pathDirs = cleanDirList(pathValue.split(delimiter)).filter(isDirectory);
  const dirs = [...ownToolDirs({ binDir: options.binDir, extraDirs, pluginBin }), ...pathDirs];
  const onPath = findInDirs(names, dirs);
  if (onPath) return onPath;
  if (command !== 'dsh') return null;

  const resourceBases = [];
  if (typeof execPath === 'string' && execPath.trim()) {
    const dir = dirname(execPath.trim());
    resourceBases.push(
      resolve(dir, '..', 'Resources'),
      resolve(dir, 'resources'),
      resolve(dir, '..', 'resources'),
      resolve(dir, 'Resources')
    );
  }
  const installDir = cleanEnvValue(safeEnv.DSH_INSTALL_DIR);
  if (installDir) resourceBases.push(...resourcesFromInstallDir(installDir));

  const seen = new Set();
  const binNames = cliNames('dsh', platform);
  for (const base of resourceBases) {
    const key = dirKey(base);
    if (seen.has(key)) continue;
    seen.add(key);
    for (const name of binNames) {
      const candidate = join(base, 'runtime', 'cli', 'bin', name);
      if (isProgram(candidate)) return candidate;
    }
  }
  return null;
}
