import { existsSync, realpathSync } from 'fs';
import { dirname, resolve, sep } from 'path';
import { ToolHandler, ToolResponse } from '../types.js';
import { runProgram, programInWorkspace, DEFAULT_TIMEOUT, MAX_TIMEOUT } from '../utils/pxplusRun.js';
import { summariseTrace } from '../utils/pxplusTrace.js';
import { isPxPlusConfigured, getConfigError } from '../utils/config.js';
import { settings } from '../utils/settings.js';

/** The longest run: run.maxSeconds of the settings, never more than the server's own limit */
const maxSeconds = () => Math.min(settings().run.maxSeconds, MAX_TIMEOUT);

const DEFAULT_TRACE_MB = 20;
const MAX_TRACE_MB = 200;

interface TraceArgs {
  systemLibrary?: boolean;
  ifConditions?: boolean;
  time?: boolean;
  depth?: boolean;
  tailLines?: number;
  filter?: string;
  maxTraceMegabytes?: number;
  keepTrace?: string;
}

const TRACE_KEYS = ['systemLibrary', 'ifConditions', 'time', 'depth', 'tailLines', 'filter', 'maxTraceMegabytes', 'keepTrace'];

/** A new file in the workspace for a kept trace; an existing file is never overwritten */
function keepPath(workspace: string, path: string): { path?: string; error?: string } {
  const target = resolve(workspace, path);
  if (existsSync(target)) return { error: `keepTrace: ${path} already exists; give a new file name` };
  if (!existsSync(dirname(target))) return { error: `keepTrace: the folder of ${path} does not exist` };
  const folder = realpathSync(dirname(target));
  if (folder !== workspace && !folder.startsWith(workspace + sep)) {
    return { error: `keepTrace: ${path} is outside the folder the MCP server runs in (${workspace})` };
  }
  return { path: resolve(folder, target.slice(dirname(target).length + 1)) };
}

/**
 * PxPlus Run Tool
 * Runs a PxPlus program in the macOS sandbox and reports its output and how it ended, optionally with a trace
 */
export const runTool: ToolHandler = {
  name: 'pxplus_run',
  description: 'Run a PxPlus program and get back what it printed and, if it stopped on an error, the error number, line and message. ' +
    'Give a program file (relative to the project folder) or the code itself. Runs locked in the macOS sandbox: the program can read ' +
    'the PxPlus installation and the project folder, write only the project folder, has no network, cannot start other programs ' +
    '(INVOKE, shell) and gets no keyboard input. The program is CALLed, so END returns normally. ' +
    'With trace, the run is traced (SETTRACE) and the answer says where the program was when it stopped (lastStatement), ' +
    'how many statements ran per program and the last lines of the trace; a trace shows statements, not values. ' +
    'Requires macOS and PXPLUS_EXECUTABLE_PATH to be configured in .env file.',
  inputSchema: {
    type: 'object',
    properties: {
      filePath: {
        type: 'string',
        description: 'The program to run, relative to the project folder (e.g. "tests/dates.txt"); plain text source or compiled'
      },
      code: {
        type: 'string',
        description: 'PxPlus code to run instead of a file (lines with or without line numbers)'
      },
      args: {
        type: 'array',
        items: { type: 'string' },
        description: 'Values the program reads with ARG(1), ARG(2), ...'
      },
      timeoutSeconds: {
        type: 'number',
        description: `Stop the run after this many seconds (default ${Math.min(DEFAULT_TIMEOUT, maxSeconds())}, at most ${maxSeconds()})`
      },
      trace: {
        type: 'object',
        description: 'Trace the run with SETTRACE (every line carries its program path, \'TT\' 2). Give {} for the defaults.',
        properties: {
          systemLibrary: { type: 'boolean', description: 'Also trace the PxPlus library (NOMADS, *obj, ...); default false (\'+-\')' },
          ifConditions: { type: 'boolean', description: 'Add each IF condition and its result (\'IT\'); default false' },
          time: { type: 'boolean', description: 'A time on each line (\'TT\' 1); default false' },
          depth: { type: 'boolean', description: 'The call depth on each line (\'TT\' 8; 1 = the runner, 2 = the program); default false' },
          tailLines: { type: 'number', description: 'Last lines of the trace to give back (default 50, at most 1000)' },
          filter: { type: 'string', description: 'Only lines of programs whose path contains this' },
          maxTraceMegabytes: { type: 'number', description: `Stop the run when the trace passes this size (default ${DEFAULT_TRACE_MB}, at most ${MAX_TRACE_MB})` },
          keepTrace: { type: 'string', description: 'Keep the whole trace as this new file in the project folder (never overwrites); read it with pxplus_trace_read' }
        }
      }
    },
    required: []
  },
  handler: async (args: { filePath?: string; code?: string; args?: string[]; timeoutSeconds?: number; trace?: TraceArgs }): Promise<ToolResponse> => {
    try {
      const { filePath, code, trace } = args;

      if (!filePath && !code) {
        return {
          success: false,
          error: 'Give filePath (a program file) or code'
        };
      }
      if (trace !== undefined && (typeof trace !== 'object' || trace === null || Array.isArray(trace))) {
        return { success: false, error: 'trace is an object: {} for the defaults, or with its options' };
      }
      const unknown = Object.keys(trace || {}).filter(key => !TRACE_KEYS.includes(key));
      if (unknown.length) {
        return { success: false, error: `Unknown trace option ${unknown.map(k => `"${k}"`).join(', ')}; known: ${TRACE_KEYS.join(', ')}` };
      }

      // Check if PxPlus is configured
      if (!isPxPlusConfigured()) {
        return {
          success: false,
          error: getConfigError() || 'PxPlus is not configured'
        };
      }

      let keepAs: string | undefined;
      if (trace?.keepTrace) {
        const kept = keepPath(realpathSync(process.cwd()), trace.keepTrace);
        if (kept.error) return { success: false, error: kept.error };
        keepAs = kept.path;
      }
      const megabytes = Math.min(Math.max(1, trace?.maxTraceMegabytes || DEFAULT_TRACE_MB), MAX_TRACE_MB);

      const result = await runProgram(filePath, filePath ? undefined : code, (args.args || []).map(String),
                                      Math.min(args.timeoutSeconds || DEFAULT_TIMEOUT, maxSeconds()),
                                      trace ? { ...trace, maxBytes: megabytes * 1e6, keepAs } : undefined);
      const traced = result.trace ? { trace: result.trace } : {};

      if (result.errorMessage) {
        return {
          success: false,
          error: result.errorMessage,
          data: {
            output: result.output,
            ...(result.warning ? { warning: result.warning } : {}),
            ...traced
          }
        };
      }

      return {
        success: result.success,
        data: {
          output: result.output,
          ...(result.error ? { error: result.error } : {}),
          ...(result.warning ? { warning: result.warning } : {}),
          message: !result.error
            ? 'Finished without error'
            : result.error.line
              ? `Stopped at line ${result.error.line}: ${result.error.message}`
              : `Stopped: ${result.error.message}`,
          ...traced
        }
      };

    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error occurred while running the program'
      };
    }
  }
};

/**
 * Read a trace file that is already there (kept by pxplus_run, or made by a program or test of its own)
 */
export const traceReadTool: ToolHandler = {
  name: 'pxplus_trace_read',
  description: 'Summarise a PxPlus SETTRACE file in the project folder, read-only: the last statement, the number of traced ' +
    'statements per program, the last lines and the lines that contain a search text. Best with \'TT\' 2 (the program path on ' +
    'every line), as pxplus_run makes it. Works on any system.',
  inputSchema: {
    type: 'object',
    properties: {
      filePath: { type: 'string', description: 'The trace file, relative to the project folder' },
      tailLines: { type: 'number', description: 'Last lines to give back (default 50, at most 1000)' },
      filter: { type: 'string', description: 'Only lines of programs whose path contains this' },
      search: { type: 'string', description: 'Give the lines (at most 100) whose statement or program contain this' }
    },
    required: ['filePath']
  },
  handler: async (args: { filePath: string; tailLines?: number; filter?: string; search?: string }): Promise<ToolResponse> => {
    try {
      const workspace = realpathSync(process.cwd());
      const found = programInWorkspace(workspace, args.filePath || '');
      if (found.error || !found.path) return { success: false, error: (found.error || '').replace('Program not found', 'Trace file not found') };
      const { lastLine, ...summary } = await summariseTrace(found.path, {
        tailLines: args.tailLines, filter: args.filter, search: args.search, base: workspace
      });
      return {
        success: true,
        data: {
          file: args.filePath,
          ...summary,
          ...(summary.lines && !lastLine ? { note: 'No line with a program path: was the trace made with \'TT\' 2?' } : {})
        }
      };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error while reading the trace' };
    }
  }
};
