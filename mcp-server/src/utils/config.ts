import { settings } from './settings.js';

/**
 * Configuration for the MCP server
 */
export const config = {
  /**
   * Path to the PxPlus executable: PXPLUS_EXECUTABLE_PATH in the .env file, or pxplusExecutable in the
   * installation file (see settings.ts)
   */
  get pxplusExecutablePath(): string {
    return settings().pxplusExecutable;
  },
};

/**
 * Check if PxPlus executable path is configured
 */
export function isPxPlusConfigured(): boolean {
  return config.pxplusExecutablePath.trim().length > 0;
}

/**
 * Get configuration error message if not properly configured
 */
export function getConfigError(): string | null {
  if (!isPxPlusConfigured()) {
    return 'PxPlus executable path is not configured. Please set PXPLUS_EXECUTABLE_PATH in the .env file ' +
      '(or pxplusExecutable in the installation file pxplus-mcp.json).';
  }
  return null;
}
