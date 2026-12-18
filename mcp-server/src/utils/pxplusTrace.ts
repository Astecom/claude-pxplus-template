import { createReadStream, statSync } from 'fs';
import { createInterface } from 'readline';

/**
 * Reading a PxPlus SETTRACE file.
 *
 * With 'TT' 2 (the full program path on every line) one line is one statement, also a long one (no wrapping):
 *   'TT' 2:  <path>|<nnnn> <statement>
 *   'TT' 3:  <path>|<time>|<nnnn> <statement>            (+ 1: time)
 *   'TT' 10: <depth>|<path>|<nnnn> <statement>           (+ 8: stack depth, 1 = the main program)
 *   'TT' 11: <depth>|<path>|<time>|<nnnn> <statement>
 * A line of a password-protected program, or of the PxPlus library without '+-', has only the path (no statement).
 * 'IT' adds a line "   If: <condition> ! True|False" after an IF. A SETTRACE PRINT line has no prefix at all.
 */

export interface TraceLine {
  depth?: number;
  program: string;
  time?: string;
  statement?: number;
  text: string;
}

const LINE = /^(?:(\d+)\|)?([^|]+)\|(?:(\d+\.\d+)\|)?(.*)$/;

/** One line of a trace; undefined for a line without a program (an If: line, a SETTRACE PRINT note) */
export function parseTraceLine(line: string): TraceLine | undefined {
  if (/^\s/.test(line)) return undefined;
  const m = line.match(LINE);
  if (!m) return undefined;
  const [, depth, program, time, rest] = m;
  const stmt = rest.match(/^(\d+)(?: (.*))?$/);
  return {
    ...(depth ? { depth: Number(depth) } : {}),
    program,
    ...(time ? { time } : {}),
    ...(stmt ? { statement: Number(stmt[1]), text: (stmt[2] || '').trimEnd() } : { text: rest.trimEnd() })
  };
}

export interface TraceOptions {
  /** Lines at the end to give back (after filter) */
  tailLines?: number;
  /** Only lines of programs whose path contains this (case ignored) */
  filter?: string;
  /** Lines whose statement or program contain this (case ignored), at most MAX_MATCHES */
  search?: string;
  /** Program paths to leave out of perProgram, tail and lastStatement (the runner's own lines) */
  hide?: string[];
  /** Paths inside this folder are shown relative to it */
  base?: string;
  /** Shown instead of a path (e.g. the file with the code of a run) */
  rename?: Record<string, string>;
}

export interface TraceSummary {
  lines: number;
  bytes: number;
  /** The last statement of the programs traced: where the run stopped */
  lastStatement?: string;
  /** Number of traced statements per program, most first */
  perProgram: Record<string, number>;
  tail: string[];
  matches?: string[];
  /** The last line of the trace, hidden programs included */
  lastLine?: TraceLine;
}

const MAX_MATCHES = 100;
const MAX_TEXT = 300;

/** A line as text for the summary: [depth] program|nnnn statement */
function shown(line: TraceLine, nameOf: (program: string) => string, no: number): string {
  const program = nameOf(line.program);
  const text = line.text.length > MAX_TEXT ? line.text.slice(0, MAX_TEXT) + '…' : line.text;
  const stmt = line.statement !== undefined ? `${String(line.statement).padStart(4, '0')} ${text}` : '(no statement text: a protected program or the PxPlus library)';
  return `${no}: ${line.depth !== undefined ? line.depth + '|' : ''}${program}|${line.time !== undefined ? line.time + '|' : ''}${stmt}`;
}

/**
 * Summarise a trace file without reading it into memory at once
 */
export async function summariseTrace(file: string, options: TraceOptions = {}): Promise<TraceSummary> {
  const tailLines = Math.min(Math.max(0, Math.trunc(options.tailLines ?? 50)), 1000);
  const filter = options.filter?.toLowerCase();
  const search = options.search?.toLowerCase();
  const hide = new Set(options.hide || []);
  const rename = options.rename || {};
  const base = options.base ? options.base.replace(/[\\/]+$/, '') : undefined;
  const nameOf = (program: string) => rename[program]
    ?? (base && (program.startsWith(base + '/') || program.startsWith(base + '\\')) ? program.slice(base.length + 1) : program);
  const perProgram = new Map<string, number>();
  const tail: string[] = [];
  const matches: string[] = [];
  let lines = 0;
  let last: TraceLine | undefined;
  let lastShown: { line: TraceLine; no: number } | undefined;
  let previousShown = false;  // an If: line or note belongs to the line before it

  const input = createInterface({ input: createReadStream(file, { encoding: 'latin1' }), crlfDelay: Infinity });
  for await (const raw of input) {
    lines++;
    const line = parseTraceLine(raw);
    let text: string | undefined;
    if (line) {
      last = line;
      const visible = !hide.has(line.program) && (!filter || nameOf(line.program).toLowerCase().includes(filter));
      previousShown = visible;
      if (!visible) continue;
      const name = nameOf(line.program);
      perProgram.set(name, (perProgram.get(name) || 0) + 1);
      lastShown = { line, no: lines };
      text = shown(line, nameOf, lines);
    } else {
      if (!previousShown || !raw.trim()) continue;
      text = `${lines}: ${raw.trim().slice(0, MAX_TEXT)}`;
    }
    if (tailLines) {
      tail.push(text);
      if (tail.length > tailLines) tail.shift();
    }
    if (search && matches.length < MAX_MATCHES && text.toLowerCase().includes(search)) matches.push(text);
  }

  return {
    lines,
    bytes: statSync(file).size,
    ...(lastShown ? { lastStatement: shown(lastShown.line, nameOf, lastShown.no) } : {}),
    perProgram: Object.fromEntries([...perProgram.entries()].sort((a, b) => b[1] - a[1])),
    tail,
    ...(search ? { matches } : {}),
    ...(last ? { lastLine: last } : {})
  };
}
