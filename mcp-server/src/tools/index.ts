import { ToolHandler } from '../types.js';
import { testTool } from './testTool.js';
import { syntaxCheckTool } from './syntaxCheck.js';
import { searchDocsTool } from './searchDocs.js';
import { compileTool } from './compileTool.js';
import { getExecutablePathTool } from './getExecutablePath.js';
import { runTool, traceReadTool } from './runTool.js';
import { dbgTool } from './dbgTool.js';
import { getDocTool, listDocsTool } from './getDoc.js';
import { controlPropertiesTool } from './controlProperties.js';
import { errorTool } from './errorTool.js';
import { lstTool } from './lstTool.js';
import { dictReadTool, dictCheckTool, dictEmbeddedTool, dictApplyTool, readRecordsTool } from './dictTools.js';
import { configTool } from './configTool.js';
import { settings, settingsReport, RUN_FLAG, DICT_APPLY_FLAG } from '../utils/settings.js';

/**
 * pxplus_run is off by default: it is meant for bots that can't start PxPlus themselves (such a bot starts the
 * server with this flag, or sets run.enabled in the installation file). Claude Code runs PxPlus itself, as the
 * instructions describe.
 *
 * pxplus_dict_apply changes data dictionaries and data files, so it is off by default too: a person who works with
 * Claude Code turns it on (and is asked before a file with records changes); agents without a person (the pipeline)
 * only read.
 */
export { RUN_FLAG, DICT_APPLY_FLAG };

const current = settings();

/**
 * Every tool, with whether the settings offer it
 */
const candidates: Array<{ tool: ToolHandler; offered: boolean }> = [
  { tool: testTool, offered: true },
  { tool: syntaxCheckTool, offered: true },
  { tool: searchDocsTool, offered: true },
  { tool: getDocTool, offered: true },
  { tool: listDocsTool, offered: true },
  { tool: controlPropertiesTool, offered: true },
  { tool: errorTool, offered: true },
  { tool: dictReadTool, offered: current.dict.read },
  { tool: dictCheckTool, offered: current.dict.read },
  { tool: dictEmbeddedTool, offered: current.dict.read },
  { tool: dictApplyTool, offered: current.dict.apply },
  { tool: readRecordsTool, offered: current.dict.read },
  { tool: compileTool, offered: true },
  { tool: lstTool, offered: true },
  { tool: getExecutablePathTool, offered: true },
  { tool: runTool, offered: current.run.enabled },
  { tool: traceReadTool, offered: true },
  { tool: dbgTool, offered: current.dbg.enabled },
];

const CONFIG_TOOL = 'pxplus_config';
const known = new Set([...candidates.map(c => c.tool.name), CONFIG_TOOL]);
const disabled = new Set(current.disable);

const registryProblems = [
  ...current.disable.filter(name => !known.has(name)).map(name => `disable: unknown tool ${name}; ignored`),
  ...(disabled.has(CONFIG_TOOL) ? [`disable: ${CONFIG_TOOL} cannot be turned off; it only shows the settings`] : []),
];

/**
 * Tool Registry
 * Add new tools to the candidates above to register them with the MCP server
 */
export const tools: ToolHandler[] = candidates
  .filter(c => c.offered && !disabled.has(c.tool.name))
  .map(c => c.tool);

tools.push(configTool(() => tools.map(tool => tool.name), () => registryProblems));

// What is wrong in the configuration goes to the MCP log once, at start
for (const problem of [...settingsReport().problems, ...registryProblems]) {
  console.error(`pxplus settings: ${problem}`);
}

/**
 * Get a tool by name
 */
export function getToolByName(name: string): ToolHandler | undefined {
  return tools.find(tool => tool.name === name);
}
