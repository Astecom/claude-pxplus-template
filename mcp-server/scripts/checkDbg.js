#!/usr/bin/env node

/**
 * Check pxplus_dbg
 *
 * Run after npm run build: npm run check-dbg
 * Everywhere: which variables print accepts, that the helper only uses the TSK calls that read, and that the tool
 * says it works on Windows only. On Windows with PxPlus configured: a target process of its own is started, looked
 * at with every op, and must run on and end with its values unchanged. Only that process is stopped, if needed.
 */

import { execFile } from 'child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { config } from '../dist/utils/config.js';
import { dbgProgram, plainVariable, DBG_OPS } from '../dist/utils/pxplusDbg.js';
import { dbgTool } from '../dist/tools/dbgTool.js';

let failed = 0;
const check = (ok, text) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`);
};
const sleep = ms => new Promise(done => setTimeout(done, ms));

// --- What print accepts --------------------------------------------------------------------------------------------
for (const name of ['X$', 'naam$', '%GLOBAL$', 'REC.FIELD$', 'A[3]', 'B$[1, 2]', 'TOTAAL']) {
  check(plainVariable(name) === undefined, `print accepts ${name}`);
}
for (const name of ['FNX$(1)', 'FNA', 'LEN(X$)', 'X$+Y$', 'obj\'prop$', 'A[I]', 'X$(1,3)', 'EVS("1")', '', 'X$;Y$']) {
  check(plainVariable(name) !== undefined, `print refuses ${JSON.stringify(name)}`);
}

// --- The helper only reads -----------------------------------------------------------------------------------------
const forbidden = /\*(EXECUTE|STOP|RUN|PROCEED|QUIT)\b/i;
for (const op of DBG_OPS) {
  const code = dbgProgram({ op, pid: 123, variable: 'X$', from: 1, to: 5 }, '/tmp/out.txt');
  check(!forbidden.test(code) && (op === 'tasks' || /TSK\(\*CLOSE\)/.test(code)),
    `the ${op} helper uses no TSK call that changes the process, and closes its connection`);
}

if (process.platform !== 'win32') {
  const refused = await dbgTool.handler({ op: 'tasks' });
  check(!refused.success && /Windows only/.test(refused.error), `pxplus_dbg says it works on Windows only (${refused.error})`);
  console.log('Looking at a process skipped: Windows only');
} else if (!config.pxplusExecutablePath) {
  console.log('Looking at a process skipped: PXPLUS_EXECUTABLE_PATH not set');
} else {
  const dir = mkdtempSync(join(tmpdir(), 'pxplus-dbg-check-'));
  const file = name => join(dir, name);
  writeFileSync(file('wacht.txt'), 'ENTER s\nw$="in wacht"\ni=0\nWHILE i<s*10\ni++\nWAIT .1\nWEND\nEND\n');
  writeFileSync(file('target.txt'), [
    `OPEN (5,ISZ=-1)"${file('pid.txt')}"`,
    'PRINT (5)STR(TCB(506))',
    'CLOSE (5)',
    'naam$="check value"',
    'DIM a[3]',
    'a[2]=42',
    '%CHECK$="global value"',
    `SERIAL "${file('open.dat')}",ERR=*NEXT`,
    `OPEN (7)"${file('open.dat')}"`,
    `CALL "${file('wacht.txt')}",25`,
    `OPEN (5,ISZ=-1)"${file('klaar.txt')}"`,
    'PRINT (5)"klaar "+naam$+" "+STR(a[2])',
    'CLOSE (5)',
    'QUIT',
    ''
  ].join('\n'));
  writeFileSync(file('pid.txt'), '');
  writeFileSync(file('klaar.txt'), '');
  const target = execFile(config.pxplusExecutablePath, ['-hd', file('target.txt')], { cwd: dir });
  let ended = false;
  target.on('exit', () => { ended = true; });
  try {
    let pid = 0;
    for (let i = 0; i < 50 && !pid; i++) {
      await sleep(200);
      pid = parseInt(readFileSync(file('pid.txt'), 'latin1'), 10) || 0;
    }
    check(pid > 0, `a target process of our own runs (${pid})`);
    await sleep(1000);

    const tasks = await dbgTool.handler({ op: 'tasks' });
    check(tasks.success && tasks.data.tasks.some(t => t.pid === pid), `tasks lists it (${tasks.error || tasks.data.tasks.length + ' tasks'})`);

    const where = await dbgTool.handler({ op: 'where', pid });
    check(where.success && /wacht\.txt/i.test(where.data.where.where) && where.data.where.state === 'running',
      `where: running, in the CALLed program (${where.error || JSON.stringify(where.data.where)})`);

    const stack = await dbgTool.handler({ op: 'stack', pid });
    check(stack.success && stack.data.stack.some(l => /target\.txt/i.test(l)) && stack.data.stack.some(l => /WHILE/i.test(l)),
      `stack: the CALL and the WHILE (${stack.error || JSON.stringify(stack.data.stack)})`);

    const files = await dbgTool.handler({ op: 'files', pid });
    check(files.success && files.data.files.some(l => /open\.dat/i.test(l)), `files: the open file (${files.error || JSON.stringify(files.data.files)})`);

    const list = await dbgTool.handler({ op: 'list', pid, from: 1, to: 7 });
    check(list.success && list.data.statements.length === 7 && /WAIT/.test(list.data.statements.join('\n')) && list.data.statements[1] === '0002 LET W$="in wacht"',
      `list: the statements of the program it is in (${list.error || JSON.stringify(list.data.statements)})`);

    const around = await dbgTool.handler({ op: 'list', pid });
    check(around.success && around.data.statements.length > 0, `list without from: around the current statement (${around.error || around.data.statements.length})`);

    // print sees the variables of the program the process is in now: the CALLed one has its own
    const w = await dbgTool.handler({ op: 'print', pid, variable: 'w$' });
    const i = await dbgTool.handler({ op: 'print', pid, variable: 'i' });
    const global = await dbgTool.handler({ op: 'print', pid, variable: '%CHECK$' });
    check(w.success && w.data.value === 'in wacht' && i.success && Number(i.data.value) > 0,
      `print: a string and a number of the CALLed program where it is (${w.error || w.data.value}, ${i.error || i.data.value})`);
    check(global.success && global.data.value === 'global value', `print: a global set by the main program (${global.error || global.data.value})`);
    const a2 = await dbgTool.handler({ op: 'print', pid, variable: 'A[2]' });
    check(!a2.success && /Error #\d+/.test(a2.error) && /wacht\.txt/i.test(a2.error),
      `print: an array of the main program is not there in the CALLed one: an error that says where (${a2.error || a2.data.value})`);

    const fn = await dbgTool.handler({ op: 'print', pid, variable: 'LEN(naam$)' });
    check(!fn.success && /plain variable/.test(fn.error), 'print refuses a function before anything runs');

    // The target runs on and ends with its values as they were
    for (let n = 0; n < 150 && !ended; n++) await sleep(200);
    const klaar = readFileSync(file('klaar.txt'), 'latin1');
    check(ended && /klaar check value 42/.test(klaar), `the target ran on and ended unchanged (${klaar.trim() || 'not ended'})`);

    const gone = await dbgTool.handler({ op: 'where', pid });
    check(!gone.success && /No PxPlus process/.test(gone.error), `a process that has ended: a clear error, no hang (${gone.error})`);
  } finally {
    if (!ended) target.kill();
    for (let n = 0; n < 25 && !ended; n++) await sleep(200);
    rmSync(dir, { recursive: true, force: true });
    check(!existsSync(dir), 'the check folder is removed');
  }
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll dbg checks passed');
process.exit(failed ? 1 : 0);
