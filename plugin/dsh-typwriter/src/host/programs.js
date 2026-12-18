import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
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
