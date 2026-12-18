import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { inside } from './paths.js';

// The .env file of the mcp-server folder (PXPLUS_EXECUTABLE_PATH and the other environment variables below)
dotenv.config({ path: path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.env') });

/**
 * What the server may do, from (in this order):
 *
 * 1. defaults: today's behaviour without any file;
 * 2. the start flags and environment variables that already existed (--enable-dict-apply, --enable-pxplus-run,
 *    PXPLUS_EXECUTABLE_PATH, PXPLUS_DICT_AUTO, PXPLUS_DICT_LOG);
 * 3. the installation file of whoever runs the server (PXPLUS_MCP_CONFIG, or pxplus-mcp/pxplus-mcp.json in the
 *    user's configuration folder): it may set anything, and a value it names wins over 2;
 * 4. the profile block of the installation file, then the project file (.pxplus-mcp.json in the folder the server
 *    runs in), then the project file's profile block: these may only CLOSE (turn off, lower, narrow), never open.
 *
 * The files are read once; flags and environment variables every time, as before.
 */

export const DICT_APPLY_FLAG = '--enable-dict-apply';
export const RUN_FLAG = '--enable-pxplus-run';
export const DBG_FLAG = '--enable-pxplus-dbg';
export const PROFILE_FLAG = '--profile';
export const PROJECT_FILE = '.pxplus-mcp.json';
export const RUN_MAX_SECONDS = 120;

export const PROFILES = ['interactive', 'unattended'] as const;
export type Profile = typeof PROFILES[number];

export interface Settings {
  pxplusExecutable: string;
  dict: { read: boolean; apply: boolean; autoFolders: string[]; log: string };
  run: { enabled: boolean; maxSeconds: number };
  dbg: { enabled: boolean; start: boolean; attach: boolean };
  disable: string[];
}

export interface FileInfo {
  path: string | null;
  state: 'found' | 'absent' | 'invalid' | 'not used';
  note?: string;
}

export interface SettingsReport {
  profile: Profile;
  files: { installation: FileInfo; project: FileInfo };
  settings: Settings;
  /** Per setting where its value came from */
  sources: Record<string, string>;
  problems: string[];
}

/**
 * open: a switch that turns something on; after the installation file it can only be turned off
 * limit: a number; after the installation file it can only be lowered
 * folders: allowed folders; after the installation file only folders inside the allowed ones are kept
 * closing: names of things that are closed (disable); every file can add to it
 * installation: only the installation file (and the matching flag or environment variable) sets it
 */
type Kind = 'open' | 'limit' | 'folders' | 'closing' | 'installation';
type Type = 'boolean' | 'number' | 'string' | 'string[]';

/** isPath: a file path; ~ is the home folder and a relative path is taken from the file's own folder */
const KEYS: Record<string, { kind: Kind; type: Type; min?: number; max?: number; isPath?: boolean }> = {
  'pxplusExecutable': { kind: 'installation', type: 'string', isPath: true },
  'dict.read': { kind: 'open', type: 'boolean' },
  'dict.apply': { kind: 'open', type: 'boolean' },
  'dict.autoFolders': { kind: 'folders', type: 'string[]' },
  'dict.log': { kind: 'installation', type: 'string', isPath: true },
  'run.enabled': { kind: 'open', type: 'boolean' },
  'run.maxSeconds': { kind: 'limit', type: 'number', min: 1, max: RUN_MAX_SECONDS },
  'dbg.enabled': { kind: 'open', type: 'boolean' },
  'dbg.start': { kind: 'open', type: 'boolean' },
  'dbg.attach': { kind: 'open', type: 'boolean' },
  'disable': { kind: 'closing', type: 'string[]' },
};

const SECTIONS = ['dict', 'run', 'dbg'];

const DEFAULTS: Record<string, any> = {
  'pxplusExecutable': '',
  'dict.read': true,
  'dict.apply': false,
  'dict.autoFolders': [],
  'dict.log': '',
  'run.enabled': false,
  'run.maxSeconds': RUN_MAX_SECONDS,
  'dbg.enabled': false,
  'dbg.start': false,
  'dbg.attach': false,
  'disable': [],
};

/** Switches turned off when the file that should say something about them cannot be read or is wrong */
const RISKY = ['dict.apply', 'run.enabled', 'dbg.enabled', 'dbg.start', 'dbg.attach'];

interface Parsed {
  values: Record<string, any>;
  /** Sections with an error ('*' = the whole file) */
  invalid: Set<string>;
  profile?: string;
  profiles: Record<string, Parsed>;
}

export interface LoadInput {
  argv: string[];
  env: Record<string, string | undefined>;
  cwd: string;
  home: string;
  platform: NodeJS.Platform;
  /** Contents of a file, or undefined when it does not exist (throws when it cannot be read) */
  read: (file: string) => string | undefined;
}

const isObject = (value: unknown): value is Record<string, any> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function expandHome(folder: string, home: string): string {
  return folder === '~' ? home : folder.startsWith('~/') || folder.startsWith('~\\') ? path.join(home, folder.slice(2)) : folder;
}

/**
 * The installation file: PXPLUS_MCP_CONFIG, else pxplus-mcp/pxplus-mcp.json in the user's configuration folder
 * (%APPDATA% on Windows, $XDG_CONFIG_HOME or ~/.config elsewhere). Outside the server's own folder, because an
 * installer replaces that folder.
 */
export function installationFile(input: Pick<LoadInput, 'env' | 'home' | 'platform' | 'cwd'>): string {
  const { env, home, platform, cwd } = input;
  if (env.PXPLUS_MCP_CONFIG) return path.resolve(cwd, expandHome(env.PXPLUS_MCP_CONFIG, home));
  const base = platform === 'win32'
    ? env.APPDATA || path.join(home, 'AppData', 'Roaming')
    : env.XDG_CONFIG_HOME || path.join(home, '.config');
  return path.join(base, 'pxplus-mcp', 'pxplus-mcp.json');
}

function checkValue(key: string, value: unknown): string | null {
  const spec = KEYS[key];
  switch (spec.type) {
    case 'boolean':
      return typeof value === 'boolean' ? null : 'must be true or false';
    case 'string':
      return typeof value === 'string' ? null : 'must be text';
    case 'string[]':
      return Array.isArray(value) && value.every(item => typeof item === 'string') ? null : 'must be a list of texts';
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) return 'must be a number';
      if (spec.min !== undefined && value < spec.min) return `must be at least ${spec.min}`;
      if (spec.max !== undefined && value > spec.max) return `must be at most ${spec.max}`;
      return null;
  }
}

/**
 * One file (or one profile block of it) to flat values; every error is reported and makes its section invalid
 */
function parse(raw: unknown, where: string, base: string, home: string, problems: string[], top: boolean): Parsed {
  const parsed: Parsed = { values: {}, invalid: new Set(), profiles: {} };
  if (!isObject(raw)) {
    problems.push(`${where}: not a JSON object; ignored`);
    parsed.invalid.add('*');
    return parsed;
  }
  const take = (key: string, value: unknown) => {
    const section = key.includes('.') ? key.split('.')[0] : key;
    const error = checkValue(key, value);
    if (error) {
      problems.push(`${where}: ${key} ${error}; the ${section} settings of this file are ignored`);
      parsed.invalid.add(section);
      return;
    }
    if (KEYS[key].kind === 'folders') {
      value = (value as string[]).map(folder => path.resolve(base, expandHome(folder, home)));
    } else if (KEYS[key].isPath && value !== '') {
      value = path.resolve(base, expandHome(value as string, home));
    }
    parsed.values[key] = value;
  };
  for (const [key, value] of Object.entries(raw)) {
    if (key === '$schema' || key === 'comment') continue;
    if (key === 'profile' || key === 'profiles') {
      if (!top) {
        problems.push(`${where}: ${key} is not allowed inside a profile; ignored`);
      } else if (key === 'profile') {
        parsed.profile = String(value);
      } else if (!isObject(value)) {
        problems.push(`${where}: profiles must be an object with "interactive" and/or "unattended"; ignored`);
        parsed.invalid.add('*');
      } else {
        for (const [name, block] of Object.entries(value)) {
          if (!(PROFILES as readonly string[]).includes(name)) {
            problems.push(`${where}: unknown profile "${name}" (known: ${PROFILES.join(', ')}); ignored`);
            continue;
          }
          parsed.profiles[name] = parse(block, `${where}, profile ${name}`, base, home, problems, false);
        }
      }
    } else if (key in KEYS) {
      take(key, value);
    } else if (SECTIONS.includes(key)) {
      if (!isObject(value)) {
        problems.push(`${where}: ${key} must be an object; the ${key} settings of this file are ignored`);
        parsed.invalid.add(key);
        continue;
      }
      for (const [sub, subValue] of Object.entries(value)) {
        const full = `${key}.${sub}`;
        if (!(full in KEYS)) {
          problems.push(`${where}: unknown setting ${full}; the ${key} settings of this file are ignored`);
          parsed.invalid.add(key);
        } else {
          take(full, subValue);
        }
      }
    } else {
      problems.push(`${where}: unknown setting ${key}; ignored`);
    }
  }
  // A section with an error counts as a whole: none of its values are used
  for (const name of Object.keys(parsed.values)) {
    const section = name.includes('.') ? name.split('.')[0] : name;
    if (parsed.invalid.has('*') || parsed.invalid.has(section)) delete parsed.values[name];
  }
  return parsed;
}

function readFile(file: string, label: string, input: LoadInput, problems: string[], base: string): { info: FileInfo; parsed?: Parsed } {
  let text: string | undefined;
  try {
    text = input.read(file);
  } catch (error) {
    problems.push(`${label} ${file} cannot be read (${error instanceof Error ? error.message : error}); risky features are off`);
    return { info: { path: file, state: 'invalid' }, parsed: { values: {}, invalid: new Set(['*']), profiles: {} } };
  }
  if (text === undefined) return { info: { path: file, state: 'absent' } };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    problems.push(`${label} ${file} is not valid JSON (${error instanceof Error ? error.message : error}); risky features are off`);
    return { info: { path: file, state: 'invalid' }, parsed: { values: {}, invalid: new Set(['*']), profiles: {} } };
  }
  const parsed = parse(raw, `${label} ${file}`, base, input.home, problems, true);
  return { info: { path: file, state: parsed.invalid.has('*') ? 'invalid' : 'found' }, parsed };
}

function chooseProfile(input: LoadInput, fromFile: string | undefined, problems: string[]): { profile: Profile; source: string } {
  let value: string | undefined;
  let source = 'default';
  const index = input.argv.findIndex(arg => arg === PROFILE_FLAG || arg.startsWith(PROFILE_FLAG + '='));
  if (index >= 0) {
    value = input.argv[index].includes('=') ? input.argv[index].split('=')[1] : input.argv[index + 1];
    source = `start flag ${PROFILE_FLAG}`;
  } else if (fromFile !== undefined) {
    value = fromFile;
    source = 'installation file';
  }
  if (value === undefined) return { profile: 'interactive', source };
  if ((PROFILES as readonly string[]).includes(value)) return { profile: value as Profile, source };
  problems.push(`${source}: unknown profile "${value}" (known: ${PROFILES.join(', ')}); using unattended`);
  return { profile: 'unattended', source: `${source} (unknown value)` };
}

/**
 * Work out the settings from flags, environment variables and the two files
 */
export function loadSettings(input: LoadInput): SettingsReport {
  const problems: string[] = [];
  const values: Record<string, any> = structuredClone(DEFAULTS);
  const sources: Record<string, string> = Object.fromEntries(Object.keys(DEFAULTS).map(key => [key, 'default']));
  const forcedOff: Record<string, string> = {};

  // 2. The start flags and environment variables that already existed
  if (input.argv.includes(DICT_APPLY_FLAG)) {
    values['dict.apply'] = true;
    sources['dict.apply'] = `start flag ${DICT_APPLY_FLAG}`;
  }
  if (input.argv.includes(RUN_FLAG)) {
    values['run.enabled'] = true;
    sources['run.enabled'] = `start flag ${RUN_FLAG}`;
  }
  if (input.argv.includes(DBG_FLAG)) {
    values['dbg.enabled'] = true;
    sources['dbg.enabled'] = `start flag ${DBG_FLAG}`;
  }
  if (input.env.PXPLUS_EXECUTABLE_PATH) {
    values['pxplusExecutable'] = input.env.PXPLUS_EXECUTABLE_PATH;
    sources['pxplusExecutable'] = 'PXPLUS_EXECUTABLE_PATH';
  }
  if (input.env.PXPLUS_DICT_AUTO) {
    values['dict.autoFolders'] = input.env.PXPLUS_DICT_AUTO.split(input.platform === 'win32' ? ';' : ':')
      .map(folder => folder.trim()).filter(Boolean).map(folder => path.resolve(input.cwd, folder));
    sources['dict.autoFolders'] = 'PXPLUS_DICT_AUTO';
  }
  if (input.env.PXPLUS_DICT_LOG) {
    values['dict.log'] = input.env.PXPLUS_DICT_LOG;
    sources['dict.log'] = 'PXPLUS_DICT_LOG';
  }

  // 3. The installation file
  const installPath = installationFile(input);
  const install = readFile(installPath, 'installation file', input, problems, path.dirname(installPath));
  if (install.parsed) {
    for (const [key, value] of Object.entries(install.parsed.values)) {
      if (KEYS[key].kind === 'folders') {
        values[key] = [...new Set([...values[key], ...value])];
        sources[key] = sources[key] === 'default' ? 'installation file' : `${sources[key]} + installation file`;
      } else {
        values[key] = value;
        sources[key] = 'installation file';
      }
    }
  }

  const { profile, source: profileSource } = chooseProfile(input, install.parsed?.profile, problems);

  // 4. What may only close
  const narrow = (parsed: Parsed | undefined, label: string) => {
    if (!parsed) return;
    for (const [key, value] of Object.entries(parsed.values)) {
      const kind = KEYS[key].kind;
      if (kind === 'installation') {
        problems.push(`${label}: ${key} can only be set in the installation file; ignored`);
      } else if (kind === 'open') {
        if (value === false && values[key] !== false) {
          values[key] = false;
          sources[key] = label;
        } else if (value === true && values[key] === false) {
          problems.push(`${label}: ${key} true ignored; only the installation file can turn it on`);
        }
      } else if (kind === 'limit') {
        if (value < values[key]) {
          values[key] = value;
          sources[key] = label;
        } else if (value > values[key]) {
          problems.push(`${label}: ${key} ${value} ignored; it can only be lowered here (now ${values[key]})`);
        }
      } else if (kind === 'folders') {
        const kept = (value as string[]).filter(folder => (values[key] as string[]).some(allowed => inside(folder, allowed)));
        for (const folder of value as string[]) {
          if (!kept.includes(folder)) problems.push(`${label}: ${key} ${folder} ignored; it is not inside a folder the installation allows`);
        }
        values[key] = kept;
        sources[key] = label;
      } else {
        values[key] = [...new Set([...values[key], ...value])];
        sources[key] = sources[key] === 'default' ? label : `${sources[key]} + ${label}`;
      }
    }
  };

  narrow(install.parsed?.profiles[profile], `installation file, profile ${profile}`);

  // The project file: in the folder the server runs in, not in the home folder or the root
  const projectPath = path.join(input.cwd, PROJECT_FILE);
  let projectInfo: FileInfo;
  const cwd = path.resolve(input.cwd);
  if (cwd === path.resolve(input.home) || cwd === path.parse(cwd).root) {
    projectInfo = { path: null, state: 'not used', note: `the server runs in ${cwd}, which is not a project folder` };
  } else {
    const project = readFile(projectPath, 'project file', input, problems, cwd);
    projectInfo = project.info;
    if (project.parsed?.profile !== undefined) {
      problems.push(`project file: profile can only be chosen in the installation file or with ${PROFILE_FLAG}; ignored`);
    }
    narrow(project.parsed, 'project file');
    narrow(project.parsed?.profiles[profile], `project file, profile ${profile}`);
    for (const section of project.parsed?.invalid || []) {
      for (const key of RISKY) {
        if (section === '*' || key.startsWith(section + '.')) forcedOff[key] = `project file has an error in ${section === '*' ? 'it' : section}`;
      }
    }
    for (const block of Object.values(project.parsed?.profiles || {})) {
      for (const section of block.invalid) {
        for (const key of RISKY) {
          if (section === '*' || key.startsWith(section + '.')) forcedOff[key] = `project file has an error in a profile's ${section === '*' ? 'block' : section}`;
        }
      }
    }
  }

  // An error in the installation file: what it says about risky features cannot be trusted
  const installInvalid = [...(install.parsed?.invalid || [])];
  for (const block of Object.values(install.parsed?.profiles || {})) installInvalid.push(...block.invalid);
  for (const section of installInvalid) {
    for (const key of RISKY) {
      if (section === '*' || key.startsWith(section + '.')) forcedOff[key] = `installation file has an error in ${section === '*' ? 'it' : section}`;
    }
  }
  for (const [key, reason] of Object.entries(forcedOff)) {
    if (values[key] !== false) {
      values[key] = false;
      sources[key] = `off: ${reason}`;
    }
  }

  return {
    profile,
    files: { installation: install.info, project: projectInfo },
    settings: {
      pxplusExecutable: values['pxplusExecutable'],
      dict: { read: values['dict.read'], apply: values['dict.apply'], autoFolders: values['dict.autoFolders'], log: values['dict.log'] },
      run: { enabled: values['run.enabled'], maxSeconds: values['run.maxSeconds'] },
      dbg: { enabled: values['dbg.enabled'], start: values['dbg.start'], attach: values['dbg.attach'] },
      disable: values['disable'],
    },
    sources: { ...sources, profile: profileSource },
    problems,
  };
}

// The files are read once per server process; flags and environment variables every time
const fileCache = new Map<string, string | undefined>();

function cachedRead(file: string): string | undefined {
  if (!fileCache.has(file)) {
    fileCache.set(file, fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined);
  }
  return fileCache.get(file);
}

/**
 * The settings of this server process now
 */
export function settingsReport(): SettingsReport {
  return loadSettings({
    argv: process.argv,
    env: process.env,
    cwd: process.cwd(),
    home: os.homedir(),
    platform: process.platform,
    read: cachedRead,
  });
}

export function settings(): Settings {
  return settingsReport().settings;
}
