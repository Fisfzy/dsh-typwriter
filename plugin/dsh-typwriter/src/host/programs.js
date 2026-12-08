import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, join, resolve, win32 } from 'node:path';

export function toolEnv(binDir, windowsDirs = []) {
  const env = { ...process.env };
  env.PATH = [binDir, ...windowsDirs, env.PATH || env.Path].filter(Boolean).join(delimiter);
  delete env.Path;
  return env;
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
  const dirs = path.split(delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = resolve(dir, name);
    if (isProgram(candidate)) return candidate;
  }
  return null;
}

function windowsPathDir(entry) {
  const dir = entry.trim().replace(/^"(.*)"$/, '$1');
  return win32.isAbsolute(dir) && win32.parse(dir).root.length > 1 ? dir : null;
}

export function windowsDshLaunch(args, env = process.env, programExists = isProgram) {
  const systemRoot = windowsPathDir(env.SystemRoot || env.windir || '') || 'C:\\Windows';
  const system32 = win32.join(systemRoot, 'System32');
  const appData = windowsPathDir(env.APPDATA || '');
  const dirs = (env.PATH || env.Path || '').split(';').map(windowsPathDir).filter(Boolean);
  if (appData) dirs.push(win32.join(appData, 'npm'));
  dirs.push(system32);
  const childEnv = { ...env, PATH: dirs.join(';'), NoDefaultCurrentDirectoryInExePath: '1' };
  delete childEnv.Path;
  for (const dir of dirs) {
    const exe = win32.join(dir, 'dsh.exe');
    if (programExists(exe)) return { command: exe, args, env: childEnv };
    const batch = win32.join(dir, 'dsh.cmd');
    // CMD expands percent variables even in quotes. Reject unsafe input rather than dropping arguments.
    const commandLine = [batch, ...args];
    if (commandLine.every((part) => !/["%\r\n\0]/.test(part)) && programExists(batch)) {
      return {
        command: win32.join(system32, 'cmd.exe'),
        args: ['/d', '/v:off', '/s', '/c', `"${commandLine.map((part) => `"${part.replace(/\\+$/, '$&$&')}"`).join(' ')}"`],
        env: childEnv,
        windowsVerbatimArguments: true
      };
    }
  }
  return null;
}

export function findTinymist(binDir, managedOnly = false) {
  const name = process.platform === 'win32' ? 'tinymist.exe' : 'tinymist';
  const bundled = binDir && join(binDir, name);
  if (bundled && isProgram(bundled)) return { command: bundled, source: 'managed' };
  const command = !managedOnly && findOnPath(name);
  return command ? { command, source: 'path' } : null;
}
