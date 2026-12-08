import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { AcpHost } from '../src/host/acp.js';
import { windowsDshLaunch } from '../src/host/programs.js';

test('resolves a Windows PATH launcher before the legacy npm directory', () => {
  const env = { Path: ';"C:\\Official DSH & CLI";C:\\other', APPDATA: 'C:\\AppData', SystemRoot: 'D:\\Windows' };
  const batch = 'C:\\Official DSH & CLI\\dsh.cmd';
  const npm = 'C:\\AppData\\npm\\dsh.exe';
  const launch = windowsDshLaunch(env, (path) => path === batch || path === npm);
  assert.equal(launch.command, 'D:\\Windows\\System32\\cmd.exe');
  assert.deepEqual(launch.args, ['/d', '/v:off', '/s', '/c', `""${batch}" --profile acp"`]);
  assert.equal(launch.windowsVerbatimArguments, true);
  assert.equal(launch.env.NoDefaultCurrentDirectoryInExePath, '1');
  const fallback = windowsDshLaunch(env, (path) => path === npm);
  assert.equal(fallback.command, npm);
  assert.deepEqual(fallback.args, ['--profile', 'acp']);
  assert.equal(fallback.windowsVerbatimArguments, undefined);
});

test('does not probe relative directories or run a PowerShell or expandable batch path', () => {
  const probes = [];
  const launch = windowsDshLaunch(
    { PATH: ';.;tools;C:tools;\\tools;"tools";C:\\%UNSAFE%\\bin', APPDATA: 'relative' },
    (path) => {
      probes.push(path);
      return /\.(cmd|ps1)$/.test(path) && !path.startsWith('C:\\Windows\\');
    }
  );
  assert.equal(launch, null);
  assert.deepEqual(probes, [
    'C:\\%UNSAFE%\\bin\\dsh.exe',
    'C:\\Windows\\System32\\dsh.exe',
    'C:\\Windows\\System32\\dsh.cmd'
  ]);
});

test('starts Windows ACP from the PATH shim, not the paper directory', {
  skip: process.platform !== 'win32', timeout: 15000
}, async (t) => {
  const tmp = await realpath(await mkdtemp(join(tmpdir(), 'typwriter-dsh-')));
  const cwd = join(tmp, 'paper');
  const install = join(tmp, 'Official DSH & CLI');
  const host = new AcpHost(() => {}, { workspace: () => cwd, binDir: cwd });
  const original = { Path: process.env.Path, APPDATA: process.env.APPDATA };
  t.after(async () => {
    host.close();
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(tmp, { recursive: true, force: true, maxRetries: 5 });
  });

  await mkdir(cwd);
  await mkdir(install);
  await writeFile(join(cwd, 'dsh.cmd'), '@exit /b 1\r\n');
  await writeFile(join(cwd, 'node.exe'), '');
  await writeFile(join(install, 'dsh.cmd'), '@node "%~dp0fixture.mjs" %*\r\n');
  await writeFile(join(install, 'fixture.mjs'), `
    import assert from 'node:assert/strict';
    import { createInterface } from 'node:readline';
    assert.deepEqual(process.argv.slice(2), ['--profile', 'acp']);
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line);
      if (method === 'session/new') assert.equal(params.cwd, process.cwd());
      const result = method === 'initialize' ? { protocolVersion: 1 } : { sessionId: 'windows-fixture' };
      console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
    }
  `);

  process.env.APPDATA = join(tmp, 'no-npm-install');
  process.env.Path = `.;${dirname(process.execPath)}`;
  assert.equal(host.detect().dsh, false);
  assert.deepEqual(await host.start(), { ok: false, reason: 'missing', program: 'dsh' });

  process.env.Path = `.;"${install}";${dirname(process.execPath)}`;
  assert.equal(host.detect().dsh, true);
  assert.deepEqual(await host.start(), { ok: true, agent: 'dsh' });
});
