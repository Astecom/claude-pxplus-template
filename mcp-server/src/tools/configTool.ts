import { ToolHandler, ToolResponse } from '../types.js';
import { settingsReport } from '../utils/settings.js';

/**
 * PxPlus Config Tool
 * Shows what this server may do, where each setting came from, and what is wrong in the configuration files
 */
export function configTool(registered: () => string[], registryProblems: () => string[]): ToolHandler {
  return {
    name: 'pxplus_config',
    description: 'Show what this PxPlus MCP server may do and why: the tools it offers, each setting with where it came from ' +
      '(default, start flag, environment variable, installation file, project file .pxplus-mcp.json, profile), the files it read ' +
      'and the problems in them. Read-only. Use it when a tool is missing or refuses something, to tell the person which setting ' +
      'in which file decides it; only a person changes these files.',
    inputSchema: {
      type: 'object',
      properties: {},
      required: []
    },
    handler: async (): Promise<ToolResponse> => {
      const report = settingsReport();
      return {
        success: true,
        data: {
          profile: report.profile,
          tools: registered(),
          settings: report.settings,
          sources: report.sources,
          files: report.files,
          problems: [...report.problems, ...registryProblems()],
          note: 'The files are read when the server starts; after a change restart it (in Claude Code: /mcp, reconnect).'
        }
      };
    }
  };
}
