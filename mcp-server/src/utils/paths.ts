import fs from 'fs';
import path from 'path';

/**
 * A path as it is compared: absolute, through symbolic links where it exists; on Windows without regard to case
 */
export function comparable(target: string): string {
  let full = path.resolve(target);
  try {
    full = fs.realpathSync(full);
  } catch {
    // A file that is still to be made: its folder decides
    try {
      full = path.join(fs.realpathSync(path.dirname(full)), path.basename(full));
    } catch {
      // keep the resolved path
    }
  }
  return process.platform === 'win32' ? full.toLowerCase() : full;
}

/**
 * Whether target is folder itself or lies inside it
 */
export function inside(target: string, folder: string): boolean {
  const relative = path.relative(comparable(folder), comparable(target));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}
