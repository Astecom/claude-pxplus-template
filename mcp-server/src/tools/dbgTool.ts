import { ToolHandler, ToolResponse } from '../types.js';
import { isPxPlusConfigured, getConfigError } from '../utils/config.js';
import { DBG_OPS, DbgOp, MAX_LIST_LINES, plainVariable, runDbg } from '../utils/pxplusDbg.js';

/** "R 0012-..." -> state, line, protected, and the rest as DBG shows it (TAB-separated fields) */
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

/**
 * Look at a running PxPlus process, read-only (Windows)
 */
export const dbgTool: ToolHandler = {
  name: 'pxplus_dbg',
  description: 'Look at a running PxPlus process on this machine, read-only, the way the DBG console command does (Windows only). ' +
    'op tasks: the PxPlus processes (pid, user, command). With pid: where (program and statement, running or stopped), ' +
    'stack (CALL/GOSUB/FOR/WHILE stack), files (open files), list (statements around the current one, or from/to), ' +
    'print (the value of one plain variable in the program the process is in now, a CALLed program has its own: X$, %G$, REC.FIELD$, A[3]; no functions or expressions, they would run code ' +
    'in the process). Nothing is halted, stepped, executed or killed.',
  inputSchema: {
    type: 'object',
    properties: {
      op: { type: 'string', enum: DBG_OPS, description: 'What to look at' },
      pid: { type: 'number', description: 'Process id (from op tasks); needed for every op but tasks' },
      variable: { type: 'string', description: 'For print: one plain variable' },
      from: { type: 'number', description: 'For list: first statement number (default: 5 before the current one)' },
      to: { type: 'number', description: `For list: last statement number (at most ${MAX_LIST_LINES} after from)` }
    },
    required: ['op']
  },
  handler: async (args: { op: DbgOp; pid?: number; variable?: string; from?: number; to?: number }): Promise<ToolResponse> => {
    try {
      const unknown = Object.keys(args).filter(k => !['op', 'pid', 'variable', 'from', 'to'].includes(k));
      if (unknown.length) return { success: false, error: `Unknown key ${unknown.map(k => `"${k}"`).join(', ')}` };
      if (!DBG_OPS.includes(args.op)) return { success: false, error: `op must be one of ${DBG_OPS.join(', ')}` };
      if (process.platform !== 'win32') {
        return {
          success: false,
          error: 'pxplus_dbg works on Windows only: on macOS PxPlus does not let one process look at another ' +
            '(TSK(*PROCESS LIST) is empty, TSK(*OPEN) gives Error #15).'
        };
      }
      if (!isPxPlusConfigured()) return { success: false, error: getConfigError() || 'PxPlus is not configured' };
      if (args.op !== 'tasks' && !(Number.isInteger(args.pid) && args.pid! > 0)) {
        return { success: false, error: `${args.op} needs pid, a process id from op tasks` };
      }
      if (args.op === 'print') {
        const refused = plainVariable(args.variable || '');
        if (refused) return { success: false, error: refused };
      }
      if (args.op === 'list') {
        const from = Math.trunc(args.from || 0), to = Math.trunc(args.to || from);
        if (from < 0 || to < from || to - from > MAX_LIST_LINES) {
          return { success: false, error: `list: from 1 or more, to at least from and at most ${MAX_LIST_LINES} after it` };
        }
      }

      const result = await runDbg({ op: args.op, pid: args.pid, variable: args.variable, from: args.from, to: args.to ?? args.from });
      if (result.error) {
        // What the numbers mean here (measured with the DBG proposal): #12 at the connect = no such PxPlus process
        // (ended, or not PxPlus); #86 = it ended while we looked; #0 = busy (a long WAIT, INVOKE WAIT, a spawn)
        const message = result.error.number === 12
          ? `No PxPlus process ${args.pid} to connect to (it has ended, or it is not a PxPlus process); op tasks lists them`
          : result.error.number === 86
            ? 'The process ended while it was looked at'
            : result.error.number === 0
              ? 'The process is busy (inside a long WAIT, an INVOKE WAIT or a spawn) and did not answer; try again'
              : result.error.message;
        return { success: false, error: `${args.op}${args.pid ? ` on ${args.pid}` : ''}: ${message}` };
      }
      const get = (kind: string) => result.lines.find(l => l[0] === kind)?.[1];

      if (args.op === 'tasks') {
        const own = get('OWN');
        const tasks = rows(get('TASKS') || '').map(row => {
          const [pid, user, command] = row.split('\t');
          return { pid: Number(pid), user: user || undefined, command: command || undefined };
        }).filter(t => String(t.pid) !== own);
        return { success: true, data: { tasks } };
      }

      const notOpen = result.lines.find(l => l[0] === 'NOTOPEN');
      if (notOpen) return { success: false, error: `Cannot connect to process ${args.pid}: ${notOpen[1] || 'no answer'}` };
      const where = whereOf(get('WHERE') || '');
      const data: Record<string, unknown> = { pid: args.pid, where };

      switch (args.op) {
        case 'stack': {
          // As DBG shows it: a line starting with + begins a level
          data.stack = rows(get('STACK') || '').map(l => l.startsWith('+') ? l.slice(1) : '  ' + l.slice(1).trim());
          break;
        }
        case 'files':
          data.files = rows(get('FILES') || '').map(l => l.split('\t').filter(Boolean).join('; '));
          break;
        case 'list':
          if (result.lines.some(l => l[0] === 'PROTECTED')) data.note = 'The program is password-protected: no source';
          else data.statements = result.lines.filter(l => l[0] === 'LINE').map(l => l[1]);
          break;
        case 'print': {
          const failedValue = result.lines.find(l => l[0] === 'VALERR');
          if (failedValue) {
            return { success: false, error: `print ${args.variable!.trim()} in the program the process is in now (${where.where}): ${failedValue[2] || `Error #${failedValue[1]}`}`, data };
          }
          let value = get('VALUE') ?? '';
          if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1).replace(/""/g, '"');
          data.variable = args.variable!.trim();
          data.value = value;
          break;
        }
      }
      return { success: true, data };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error while looking at the process' };
    }
  }
};
