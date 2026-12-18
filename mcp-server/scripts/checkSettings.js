#!/usr/bin/env node

/**
 * Check the settings: defaults, start flags, installation file, project file, profiles, and what may only close
 *
 * Run after npm run build: npm run check-settings. Needs no PxPlus. Uses only temporary folders; the real
 * configuration folder of this user is not read or written.
 */

import { execFileSync } from 'child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { loadSettings, installationFile } from '../dist/utils/settings.js';

let failed = 0;
const check = (ok, text) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`);
};

const root = mkdtempSync(join(tmpdir(), 'pxplus-settings-check-'));
const home = join(root, 'home');
const project = join(root, 'project');
const allowed = join(root, 'allowed');
const sub = join(allowed, 'sub');
const other = join(root, 'other');
for (const folder of [home, project, sub, other]) mkdirSync(folder, { recursive: true });
const installPath = join(root, 'install.json');

/**
 * The settings for these files (objects are written as JSON, strings as they are) and this start
 */
function load({ install, projectFile, argv = [], env = {}, cwd = project } = {}) {
  const files = new Map();
  if (install !== undefined) files.set(installPath, typeof install === 'string' ? install : JSON.stringify(install));
  if (projectFile !== undefined) files.set(join(cwd, '.pxplus-mcp.json'), typeof projectFile === 'string' ? projectFile : JSON.stringify(projectFile));
  return loadSettings({
    argv, cwd, home, platform: process.platform,
    env: { PXPLUS_MCP_CONFIG: installPath, ...env },
    read: file => files.get(file)
  });
}
const has = (report, pattern) => report.problems.some(problem => pattern.test(problem));

try {
  // Without anything: today's behaviour
  let r = load();
  check(r.settings.dict.read && !r.settings.dict.apply && !r.settings.run.enabled && r.settings.run.maxSeconds === 120,
    'without files or flags: reading on, dict apply and run off');
  check(r.profile === 'interactive' && r.files.installation.state === 'absent' && r.files.project.state === 'absent' && !r.problems.length,
    'without files: profile interactive, both files absent, no problems');

  // The flags and environment variables that already existed
  r = load({ argv: ['--enable-dict-apply', '--enable-pxplus-run'], env: { PXPLUS_DICT_AUTO: allowed, PXPLUS_DICT_LOG: '/x.log', PXPLUS_EXECUTABLE_PATH: '/px' } });
  check(r.settings.dict.apply && r.settings.run.enabled && r.sources['dict.apply'] === 'start flag --enable-dict-apply',
    'start flags turn dict apply and run on, and say so');
  check(r.settings.dict.autoFolders[0] === resolve(allowed) && r.settings.dict.log === '/x.log' && r.settings.pxplusExecutable === '/px',
    'PXPLUS_DICT_AUTO, PXPLUS_DICT_LOG and PXPLUS_EXECUTABLE_PATH are used');

  // The installation file wins over a flag; its folders are added to the environment's
  r = load({ argv: ['--enable-dict-apply'], install: { dict: { apply: false, autoFolders: [other] } }, env: { PXPLUS_DICT_AUTO: allowed } });
  check(!r.settings.dict.apply && r.sources['dict.apply'] === 'installation file', 'the installation file can turn off what a start flag turned on');
  check(r.settings.dict.autoFolders.length === 2, 'installation folders are added to PXPLUS_DICT_AUTO');
  r = load({ install: { run: { enabled: true, maxSeconds: 60 }, pxplusExecutable: join(other, 'pxplus') } });
  check(r.settings.run.enabled && r.settings.run.maxSeconds === 60 && r.settings.pxplusExecutable === join(other, 'pxplus'),
    'the installation file can turn run on and set the executable');
  r = load({ install: { dict: { log: '~/changes.log' } } });
  check(r.settings.dict.log === join(home, 'changes.log'), '~ in a path of the installation file is the home folder');
  r = load({ install: { dict: { autoFolders: ['sub'] } } });
  check(r.settings.dict.autoFolders[0] === resolve(dirname(installPath), 'sub'), 'a relative folder in the installation file is taken from that file\'s folder');

  // The project file can only close
  r = load({ install: { dict: { apply: true } }, projectFile: { dict: { apply: false } } });
  check(!r.settings.dict.apply && r.sources['dict.apply'] === 'project file', 'a project file can turn dict apply off');
  r = load({ projectFile: { dict: { apply: true }, run: { enabled: true } } });
  check(!r.settings.dict.apply && !r.settings.run.enabled && has(r, /dict\.apply true ignored/) && has(r, /run\.enabled true ignored/),
    'a project file cannot turn dict apply or run on');
  r = load({ install: { run: { enabled: true, maxSeconds: 60 } }, projectFile: { run: { maxSeconds: 30 } } });
  check(r.settings.run.maxSeconds === 30, 'a project file can lower a limit');
  r = load({ install: { run: { enabled: true, maxSeconds: 60 } }, projectFile: { run: { maxSeconds: 90 } } });
  check(r.settings.run.maxSeconds === 60 && has(r, /can only be lowered/), 'a project file cannot raise a limit');
  r = load({ env: { PXPLUS_DICT_AUTO: allowed }, projectFile: { dict: { autoFolders: [sub, other] } } });
  check(r.settings.dict.autoFolders.length === 1 && r.settings.dict.autoFolders[0] === resolve(sub) && has(r, /not inside a folder the installation allows/),
    'a project file keeps only folders inside the allowed ones');
  r = load({ projectFile: { dict: { autoFolders: [project] } } });
  check(r.settings.dict.autoFolders.length === 0, 'a project file cannot allow folders when the installation allows none');
  r = load({ projectFile: { pxplusExecutable: '/evil', dict: { log: '/evil.log' } } });
  check(r.settings.pxplusExecutable === '' && r.settings.dict.log === '' && has(r, /can only be set in the installation file/),
    'a project file cannot set the executable or the log');
  r = load({ install: { disable: ['pxplus_lst'] }, projectFile: { disable: ['pxplus_compile'] } });
  check(r.settings.disable.includes('pxplus_lst') && r.settings.disable.includes('pxplus_compile'), 'disable lists of both files add up');

  // Profiles
  const withProfiles = { dict: { apply: true }, run: { enabled: true }, profiles: { unattended: { dict: { apply: false } } } };
  r = load({ install: withProfiles });
  check(r.profile === 'interactive' && r.settings.dict.apply, 'profile interactive by default: its settings');
  r = load({ install: withProfiles, argv: ['--profile', 'unattended'] });
  check(r.profile === 'unattended' && !r.settings.dict.apply && r.settings.run.enabled, '--profile unattended: the profile block closes dict apply');
  r = load({ install: { ...withProfiles, profile: 'unattended' } });
  check(r.profile === 'unattended' && !r.settings.dict.apply, 'the installation file can choose the profile');
  r = load({ install: { ...withProfiles, profiles: { unattended: { dict: { apply: false } }, interactive: { run: { enabled: false } } } }, argv: ['--profile=interactive'] });
  check(r.settings.dict.apply && !r.settings.run.enabled, '--profile=interactive: that profile block applies');
  r = load({ install: { profiles: { unattended: { run: { enabled: true } } } }, argv: ['--profile', 'unattended'] });
  check(!r.settings.run.enabled && has(r, /run\.enabled true ignored/), 'a profile block cannot open either');
  r = load({ install: withProfiles, argv: ['--profile', 'nightly'] });
  check(r.profile === 'unattended' && has(r, /unknown profile "nightly"/), 'an unknown profile counts as unattended');
  r = load({ install: withProfiles, projectFile: { profile: 'interactive', profiles: { interactive: { run: { enabled: false } } } } });
  check(!r.settings.run.enabled && has(r, /profile can only be chosen/), 'a project file has profile blocks, but cannot choose the profile');

  // Errors: the safe side
  r = load({ install: '{ not json', argv: ['--enable-dict-apply', '--enable-pxplus-run'] });
  check(!r.settings.dict.apply && !r.settings.run.enabled && r.files.installation.state === 'invalid' && has(r, /not valid JSON/),
    'an installation file that is not JSON: dict apply and run off, even with the start flags');
  check(r.settings.dict.read, 'an installation file that is not JSON: reading stays on');
  r = load({ install: { dict: { apply: true } }, projectFile: { dict: { aply: false } } });
  check(!r.settings.dict.apply && has(r, /unknown setting dict\.aply/) && /project file has an error in dict/.test(r.sources['dict.apply']),
    'a typo in the project file\'s dict section: dict apply off');
  r = load({ install: { dict: { apply: 'yes' } }, argv: ['--enable-dict-apply'] });
  check(!r.settings.dict.apply && has(r, /dict\.apply must be true or false/), 'a wrong type in the installation file: that section off');
  r = load({ install: { run: { enabled: true, maxSeconds: 500 } } });
  check(!r.settings.run.enabled && has(r, /at most 120/), 'a limit above the server\'s own: run off');
  r = load({ install: { run: { enabled: true } }, projectFile: { colour: 'blue' } });
  check(r.settings.run.enabled && has(r, /unknown setting colour/), 'an unknown top-level setting is only reported');
  r = load({ install: { run: { enabled: true } }, projectFile: '[1, 2]' });
  check(!r.settings.run.enabled && has(r, /not a JSON object/), 'a project file that is no object: risky features off');

  // Where the files are
  r = load({ cwd: home, projectFile: { dict: { read: false } } });
  check(r.files.project.state === 'not used' && r.settings.dict.read, 'in the home folder no project file is read');
  check(installationFile({ env: { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' }, home: 'C:\\Users\\u', platform: 'win32', cwd: 'C:\\' })
    .endsWith(join('pxplus-mcp', 'pxplus-mcp.json')) &&
    installationFile({ env: { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' }, home: 'C:\\Users\\u', platform: 'win32', cwd: 'C:\\' }).startsWith('C:\\Users\\u\\AppData\\Roaming'),
    'Windows: the installation file is in %APPDATA%\\pxplus-mcp');
  check(installationFile({ env: {}, home: '/home/u', platform: 'linux', cwd: '/' }) === join('/home/u', '.config', 'pxplus-mcp', 'pxplus-mcp.json'),
    'Linux/macOS: the installation file is in ~/.config/pxplus-mcp');
  check(installationFile({ env: { XDG_CONFIG_HOME: '/cfg' }, home: '/home/u', platform: 'linux', cwd: '/' }) === join('/cfg', 'pxplus-mcp', 'pxplus-mcp.json'),
    'XDG_CONFIG_HOME is followed');

  // The real server: which tools it offers for these settings
  const index = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'tools', 'index.js');
  const toolNames = (args, install, projectFile) => {
    writeFileSync(installPath, JSON.stringify(install));
    rmSync(join(project, '.pxplus-mcp.json'), { force: true });
    if (projectFile) writeFileSync(join(project, '.pxplus-mcp.json'), JSON.stringify(projectFile));
    const out = execFileSync(process.execPath, ['--input-type=module', '-e',
      `const m = await import(${JSON.stringify('file://' + index.replace(/\\/g, '/'))}); console.log(JSON.stringify(m.tools.map(t => t.name)));`,
      '--', ...args], { cwd: project, env: { ...process.env, PXPLUS_MCP_CONFIG: installPath }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return JSON.parse(out.trim().split('\n').pop());
  };
  let names = toolNames(['--enable-dict-apply'], {});
  check(names.includes('pxplus_dict_apply') && !names.includes('pxplus_run') && names.includes('pxplus_config'),
    'server: --enable-dict-apply offers pxplus_dict_apply, not pxplus_run; pxplus_config always');
  names = toolNames(['--enable-dict-apply'], { disable: ['pxplus_lst', 'pxplus_config'] }, { dict: { read: false } });
  check(!names.includes('pxplus_lst') && !names.includes('pxplus_dict_read') && !names.includes('pxplus_read_records') &&
    names.includes('pxplus_dict_apply') && names.includes('pxplus_config'),
    'server: disabled tools and dict.read false are not offered; pxplus_config cannot be disabled');
  names = toolNames(['--enable-dict-apply', '--profile', 'unattended'], { profiles: { unattended: { dict: { apply: false } } } });
  check(!names.includes('pxplus_dict_apply'), 'server: the unattended profile leaves pxplus_dict_apply out');

  // dbg.enabled: off by default, the same rules as run.enabled
  r = load({});
  check(!r.settings.dbg.enabled, 'dbg off by default');
  r = load({ argv: ['--enable-pxplus-dbg'] });
  check(r.settings.dbg.enabled && r.sources['dbg.enabled'] === 'start flag --enable-pxplus-dbg', '--enable-pxplus-dbg turns dbg on');
  r = load({ install: { dbg: { enabled: true } }, projectFile: { dbg: { enabled: false } } });
  check(!r.settings.dbg.enabled && r.sources['dbg.enabled'] === 'project file', 'the installation file turns dbg on, a project file can turn it off');
  r = load({ projectFile: { dbg: { enabled: true } } });
  check(!r.settings.dbg.enabled && has(r, /dbg\.enabled true ignored/), 'a project file cannot turn dbg on');
  r = load({ install: { dbg: { enabled: true, trace: 1 } } });
  check(!r.settings.dbg.enabled && has(r, /unknown setting dbg\.trace/), 'an error in the dbg section: dbg off');
  r = load({ install: '{ not json', argv: ['--enable-pxplus-dbg'] });
  check(!r.settings.dbg.enabled, 'an installation file that is not JSON: dbg off, even with the start flag');
  names = toolNames([], {});
  check(!names.includes('pxplus_dbg') && names.includes('pxplus_trace_read'), 'server: pxplus_dbg not offered by default; pxplus_trace_read is');
  names = toolNames(['--enable-pxplus-dbg'], {});
  check(names.includes('pxplus_dbg'), 'server: --enable-pxplus-dbg offers pxplus_dbg');

  // dbg.start and dbg.attach: off by default, also with the start flag; only the installation file opens them
  r = load({ argv: ['--enable-pxplus-dbg'] });
  check(!r.settings.dbg.start && !r.settings.dbg.attach, 'dbg.start and dbg.attach off by default, also with --enable-pxplus-dbg');
  r = load({ install: { dbg: { enabled: true, start: true, attach: true } } });
  check(r.settings.dbg.start && r.settings.dbg.attach, 'the installation file turns dbg.start and dbg.attach on');
  r = load({ install: { dbg: { start: true, attach: true } }, projectFile: { dbg: { attach: false } } });
  check(r.settings.dbg.start && !r.settings.dbg.attach && r.sources['dbg.attach'] === 'project file', 'a project file can turn dbg.attach off');
  r = load({ projectFile: { dbg: { start: true, attach: true } } });
  check(!r.settings.dbg.start && !r.settings.dbg.attach && has(r, /dbg\.start true ignored/), 'a project file cannot turn dbg.start or dbg.attach on');
  r = load({ install: { dbg: { start: true, attach: 'yes' } } });
  check(!r.settings.dbg.start && !r.settings.dbg.attach, 'an error in the dbg section: dbg.start and dbg.attach off');
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll settings checks passed');
process.exit(failed ? 1 : 0);
