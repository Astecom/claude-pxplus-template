import { realpathSync } from 'fs';
import { ToolHandler, ToolResponse } from '../types.js';
import { isPxPlusConfigured, getConfigError } from '../utils/config.js';
import { MAX_LIST_LINES, plainVariable, runDbg } from '../utils/pxplusDbg.js';
import {
  AnswerLine, finishSession, getSession, MAX_STEPS, sessionCount, sessionOrder, startSession, stopAllSessions, DBG_IDLE_SECONDS
} from '../utils/pxplusDbgSession.js';
import { programInWorkspace } from '../utils/pxplusRun.js';
import { settings } from '../utils/settings.js';

const LOOK_OPS = ['where', 'stack', 'files', 'list', 'print'];
const SESSION_OPS = ['step', 'out', 'go', 'end'];
const OPS = ['tasks', 'start', ...LOOK_OPS, ...SESSION_OPS];
const KEYS = ['op', 'pid', 'session', 'acceptRisk', 'program', 'arguments', 'variable', 'from', 'to', 'count', 'timeoutSeconds'];
const DEFAULT_GO_SECONDS = 30;

/** Measured on Windows: why a process the server did not start is only looked at with acceptRisk */
export const ATTACH_WARNING = 'Looking at a RUNNING process can corrupt it: a request served while a multi-line function ' +
  'is returning its value destroys that value (Error #26 or a silently wrong value). Measured on Windows: a program ' +
  'calling a DEF FN in a loop was hit in 5 of 5 runs after 1 to 6 looks, and in 0 of 3 runs without looking. ' +
  'Use this only on a process whose results do not matter; use op start to debug a program safely.';

process.on('exit', stopAllSessions);

/** "S00012 C:\\path\\prog.txt" -> state, line, protected, and the rest as DBG shows it (TAB-separated fields) */
function whereOf(raw: string) {
  const [head, ...fields] = raw.split('\t');
  const line = parseInt(head.slice(1, 6), 10);
  return {
    state: head[0] === 'R' ? 'running' : 'stopped',
    ...(Number.isFinite(line) ? { line } : {}),
    ...(head[6] === '-' ? { protected: true } : {}),
    where: [head.slice(1).trim(), ...fields].filter(Boolean).join('; '),
    raw
  };
}

const rows = (text: string) => text.split('\n').map(l => l.replace(/\r$/, '')).filter(l => l.trim());
const valueOf = (value: string) =>
  value.length >= 2 && value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1).replace(/""/g, '"') : value;

/** The numbers measured with TSK: #12 at a connect = no such process, #86 = it ended, #0 = busy */
function tskMessage(number: number, message: string, pid?: number): string {
  return number === 12
    ? `No PxPlus process ${pid ?? ''} to connect to (it has ended, or it is not a PxPlus process); op tasks lists them`
    : number === 86
      ? 'The process ended while it was looked at'
      : number === 0
        ? 'The process is busy (inside a long WAIT, an INVOKE WAIT or a spawn) and did not answer; try again'
        : message || `Error #${number}`;
}

/** The data of a look (where/stack/files/list/print) from answer lines, the same for a session and a pid */
function lookData(op: string, lines: AnswerLine[], variable?: string): { data: Record<string, unknown>; error?: string } {
  const get = (kind: string) => lines.find(l => l[0] === kind)?.[1];
  const data: Record<string, unknown> = {};
  const where = get('WHERE');
  if (where !== undefined) data.where = whereOf(where);
  switch (op) {
    case 'stack':
      // As DBG shows it: a line starting with + begins a level
      data.stack = rows(get('STACK') || '').map(l => l.startsWith('+') ? l.slice(1) : '  ' + l.slice(1).trim());
      break;
    case 'files':
      data.files = rows(get('FILES') || '').map(l => l.split('\t').filter(Boolean).join('; '));
      break;
    case 'list':
      if (lines.some(l => l[0] === 'PROTECTED')) data.note = 'The program is password-protected: no source';
      else data.statements = lines.filter(l => l[0] === 'LINE').map(l => l[1]);
      break;
    case 'print': {
      const failed = lines.find(l => l[0] === 'VALERR');
      if (failed) {
        const at = (data.where as any)?.where;
        return { data, error: `print ${variable} in the program it is in now${at ? ` (${at})` : ''}: ${failed[2] || `Error #${failed[1]}`}` };
      }
      data.variable = variable;
      data.value = valueOf(get('VALUE') ?? '');
      break;
    }
  }
  return { data };
}

/** An error line of the helper, if any */
function failureOf(lines: AnswerLine[], pid?: number): string | undefined {
  const tsk = lines.find(l => l[0] === 'TSKERR');
  if (tsk) return tskMessage(Number(tsk[1]), tsk[2], pid);
  const err = lines.find(l => l[0] === 'ERR');
  if (err) return `the helper failed: Error #${err[1]} ${err[2]}`;
  const refused = lines.find(l => l[0] === 'REFUSED');
  if (refused) return refused[1];
  return undefined;
}

/**
 * Debug a PxPlus program (Windows): start it halted and step through it, or look at a process
 */
export const dbgTool: ToolHandler = {
  name: 'pxplus_dbg',
  description: 'Debug a PxPlus program on this machine with the TSK calls the DBG console command uses (Windows only). ' +
    'op start (setting dbg.start): run a program from the workspace, halted before its first statement; returns a session. ' +
    'With session: where (program and statement), stack, files (open files), list (statements around the current one, or from/to), ' +
    'print (one plain variable of the program it is in now: X$, %G$, REC.FIELD$, A[3]; no functions or expressions), ' +
    `step (count statements, at most ${MAX_STEPS}; a step on a function's RETURN halts after the calling statement, so the value is kept), ` +
    'out (run on until the GOSUB it is in has returned, also from a FOR/WHILE inside it; not inside a function or at the top of a called program), go (let it run to its end and report how it ended), ' +
    `end (stop it). Every request goes to a halted program. A session ends itself after ${DBG_IDLE_SECONDS} seconds without a request. ` +
    'op tasks: the PxPlus processes. where/stack/files/list/print with pid instead of session look at a process the server did not start: ' +
    'only with setting dbg.attach and acceptRisk=true, because that can corrupt the process (see the warning in the answer).',
  inputSchema: {
    type: 'object',
    properties: {
      op: { type: 'string', enum: OPS, description: 'What to do' },
      session: { type: 'string', description: 'The session from op start' },
      program: { type: 'string', description: 'For start: the program, a path in the workspace' },
      arguments: { type: 'array', items: { type: 'string' }, description: 'For start: values the program reads with ARG(1), ARG(2), ...' },
      count: { type: 'number', description: `For step: how many statements (1 to ${MAX_STEPS}, default 1)` },
      timeoutSeconds: { type: 'number', description: `For go: how long the program may still run (default ${DEFAULT_GO_SECONDS}, at most run.maxSeconds); after that it is stopped. For out: how long to wait for it to halt again` },
      variable: { type: 'string', description: 'For print: one plain variable' },
      from: { type: 'number', description: 'For list: first statement number (default: 5 before the current one)' },
      to: { type: 'number', description: `For list: last statement number (at most ${MAX_LIST_LINES} after from)` },
      pid: { type: 'number', description: 'Instead of session, a process from op tasks (setting dbg.attach, and acceptRisk)' },
      acceptRisk: { type: 'boolean', description: 'With pid: true to accept that looking at a running process can corrupt it' }
    },
    required: ['op']
  },
  handler: async (args: Record<string, any>): Promise<ToolResponse> => {
    try {
      const unknown = Object.keys(args).filter(k => !KEYS.includes(k));
      if (unknown.length) return { success: false, error: `Unknown key ${unknown.map(k => `"${k}"`).join(', ')}` };
      const op: string = args.op;
      if (!OPS.includes(op)) return { success: false, error: `op must be one of ${OPS.join(', ')}` };
      if (process.platform !== 'win32') {
        return {
          success: false,
          error: 'pxplus_dbg works on Windows only: on macOS PxPlus does not let one process look at another ' +
            '(TSK(*PROCESS LIST) is empty, TSK(*OPEN) gives Error #15).'
        };
      }
      if (!isPxPlusConfigured()) return { success: false, error: getConfigError() || 'PxPlus is not configured' };
      const current = settings();

      if (op === 'print') {
        const refused = plainVariable(args.variable || '');
        if (refused) return { success: false, error: refused };
      }
      let from = 0, to = 0;
      if (op === 'list') {
        from = Math.trunc(args.from || 0);
        to = Math.trunc(args.to ?? from);
        if (from < 0 || to < from || to - from > MAX_LIST_LINES) {
          return { success: false, error: `list: from 1 or more, to at least from and at most ${MAX_LIST_LINES} after it` };
        }
      }

      // --- tasks ---------------------------------------------------------------------------------------------------
      if (op === 'tasks') {
        const result = await runDbg({ op: 'tasks' });
        if (result.error) return { success: false, error: `tasks: ${result.error.message}` };
        const own = result.lines.find(l => l[0] === 'OWN')?.[1];
        const tasks = rows(result.lines.find(l => l[0] === 'TASKS')?.[1] || '').map(row => {
          const [pid, user, command] = row.split('\t');
          return { pid: Number(pid), user: user || undefined, command: command || undefined };
        }).filter(t => String(t.pid) !== own);
        return { success: true, data: { tasks } };
      }

      // --- start ---------------------------------------------------------------------------------------------------
      if (op === 'start') {
        if (!current.dbg.start) {
          return { success: false, error: 'start is off: it runs a program outside any sandbox. Whoever installs the server can turn it on with "dbg": { "start": true } in the installation file.' };
        }
        if (sessionCount() > 0) return { success: false, error: 'A program is already being debugged: end it (op end or go) first' };
        const programArgs = args.arguments ?? [];
        if (!Array.isArray(programArgs) || !programArgs.every((a: unknown) => typeof a === 'string')) {
          return { success: false, error: 'arguments must be a list of texts' };
        }
        const found = programInWorkspace(realpathSync(process.cwd()), String(args.program || ''));
        if (found.error) return { success: false, error: `start: ${found.error}` };
        const { session, lines } = await startSession(found.path!, programArgs);
        const failure = failureOf(lines, session.pid);
        const { data } = lookData('where', lines);
        if (failure) {
          await finishSession(session, 'end', 5);
          return { success: false, error: `start: ${failure}` };
        }
        return { success: true, data: { session: session.id, pid: session.pid, ...data, note: 'Halted before the first statement of the program' } };
      }

      // --- a process the server did not start --------------------------------------------------------------------
      if (args.session === undefined) {
        if (!LOOK_OPS.includes(op)) return { success: false, error: `${op} needs session, from op start` };
        if (!(Number.isInteger(args.pid) && args.pid > 0)) return { success: false, error: `${op} needs session (from op start), or pid` };
        if (!current.dbg.attach) {
          return { success: false, error: `Looking at a process the server did not start is off (setting dbg.attach). ${ATTACH_WARNING}` };
        }
        if (args.acceptRisk !== true) return { success: false, error: `${op} on pid ${args.pid} needs acceptRisk=true. ${ATTACH_WARNING}` };
        const result = await runDbg({ op: op as any, pid: args.pid, variable: args.variable, from, to });
        if (result.error) {
          return { success: false, error: `${op} on ${args.pid}: ${tskMessage(result.error.number, result.error.message, args.pid)}` };
        }
        const notOpen = result.lines.find(l => l[0] === 'NOTOPEN');
        if (notOpen) return { success: false, error: `Cannot connect to process ${args.pid}: ${notOpen[1] || 'no answer'}` };
        const look = lookData(op, result.lines, args.variable?.trim());
        if (look.error) return { success: false, error: look.error, data: { pid: args.pid, ...look.data, warning: ATTACH_WARNING } };
        return { success: true, data: { pid: args.pid, ...look.data, warning: ATTACH_WARNING } };
      }

      // --- a session ---------------------------------------------------------------------------------------------
      const session = getSession(String(args.session));
      if (!session) return { success: false, error: `No session ${args.session}: it has ended, or was never started (op start)` };
      if (session.helperEnded) {
        const ended = await finishSession(session, 'end', 5);
        return { success: false, error: `Session ${session.id} has ended (no request for ${DBG_IDLE_SECONDS} seconds, or the program stopped)`, data: { ended: ended.ended, error: ended.error } };
      }

      if (op === 'go' || op === 'end') {
        const seconds = Math.min(Math.max(Math.trunc(args.timeoutSeconds || DEFAULT_GO_SECONDS), 1), current.run.maxSeconds);
        const result = await finishSession(session, op, op === 'go' ? seconds : 5);
        return {
          success: op === 'end' || (result.ended === 'ok' && !result.stillRunning),
          data: {
            session: session.id,
            ...(op === 'end' ? { ended: 'stopped' } : result.stillRunning
              ? { ended: `still running after ${seconds} seconds: stopped` }
              : { ended: result.ended === 'ok' ? 'the program ended normally' : result.ended === 'error' ? 'with an error' : 'without reporting back (QUIT, BYE or END in the program?)' }),
            ...(result.error ? { error: result.error } : {})
          }
        };
      }

      let lines: AnswerLine[];
      switch (op) {
        case 'where': lines = await sessionOrder(session, 'WHERE'); break;
        case 'stack': lines = await sessionOrder(session, 'STACK'); break;
        case 'files': lines = await sessionOrder(session, 'FILES'); break;
        case 'list': lines = await sessionOrder(session, 'LIST', from, to); break;
        case 'print': lines = await sessionOrder(session, 'PRINT', String(args.variable).trim()); break;
        case 'step': {
          const count = Math.trunc(args.count ?? 1);
          if (!(count >= 1 && count <= MAX_STEPS)) return { success: false, error: `step: count from 1 to ${MAX_STEPS}` };
          lines = await sessionOrder(session, 'STEP', count, 20);
          break;
        }
        default: {
          const seconds = Math.min(Math.max(Math.trunc(args.timeoutSeconds || DEFAULT_GO_SECONDS), 1), 60);
          lines = await sessionOrder(session, 'OUT', 0, seconds);
        }
      }
      const failure = failureOf(lines, session.pid);
      const look = lookData(op, lines, args.variable?.trim());
      const data: Record<string, unknown> = { session: session.id, ...look.data };
      const steps = lines.find(l => l[0] === 'STEPS');
      if (steps) {
        data.steps = Number(steps[1]);
        if (Number(steps[2])) data.functionReturns = `${steps[2]} step(s) on a RETURN went on to the end of the calling statement, so the returned value was kept`;
      }
      if (lines.some(l => l[0] === 'RUNNING')) {
        data.note = 'It has not halted again yet (a long statement): op where shortly, or go / end';
      }
      if (lines.some(l => l[0] === 'FINISHED')) {
        // Back in the lead after the CALL: the program itself is done, let the lead report and end
        const ended = await finishSession(session, 'go', 10);
        data.finished = ended.ended === 'ok' ? 'the program ended normally' : ended.ended === 'error' ? 'with an error' : 'ended';
        if (ended.error) data.error = ended.error;
        delete data.where;
      }
      if (failure) return { success: false, error: `${op}: ${failure}`, data };
      if (look.error) return { success: false, error: look.error, data };
      return { success: true, data };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error while debugging' };
    }
  }
};
