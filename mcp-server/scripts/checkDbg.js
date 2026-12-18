#!/usr/bin/env node

/**
 * Check pxplus_dbg
 *
 * Run after npm run build: npm run check-dbg
 * Everywhere: which variables print accepts, that the one-off helper only uses the TSK calls that read, that the
 * session helper never uses *EXECUTE, and that the tool says it works on Windows only.
 * On Windows with PxPlus configured (an installation file of its own turns dbg.start and dbg.attach on):
 * - a program of its own is started halted and stepped through: function values must come out right (a step on a
 *   function's RETURN must not lose the value), out of a GOSUB full of function calls, into a CALLed program, list,
 *   stack, files, print, go; it must end with the right values;
 * - a second one is stopped with end;
 * - a running process of its own is looked at with pid (refused without acceptRisk) and must end unchanged.
 * Only processes this check started are stopped, and only when needed.
 */

import { execFile } from 'child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, relative } from 'path';

let failed = 0;
const check = (ok, text) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`);
};
const sleep = ms => new Promise(done => setTimeout(done, ms));

// An installation file of its own, before the server's modules read the settings
const configDir = mkdtempSync(join(tmpdir(), 'pxplus-dbg-config-'));
writeFileSync(join(configDir, 'pxplus-mcp.json'), JSON.stringify({ dbg: { enabled: true, start: true, attach: true } }));
process.env.PXPLUS_MCP_CONFIG = join(configDir, 'pxplus-mcp.json');

const { config } = await import('../dist/utils/config.js');
const { dbgProgram, plainVariable, DBG_OPS } = await import('../dist/utils/pxplusDbg.js');
const { helperCode, leadCode } = await import('../dist/utils/pxplusDbgSession.js');
const { dbgTool } = await import('../dist/tools/dbgTool.js');

// --- What print accepts --------------------------------------------------------------------------------------------
for (const name of ['X$', 'naam$', '%GLOBAL$', 'REC.FIELD$', 'A[3]', 'B$[1, 2]', 'TOTAAL']) {
  check(plainVariable(name) === undefined, `print accepts ${name}`);
}
for (const name of ['FNX$(1)', 'FNA', 'LEN(X$)', 'X$+Y$', 'obj\'prop$', 'A[I]', 'X$(1,3)', 'EVS("1")', '', 'X$;Y$']) {
  check(plainVariable(name) !== undefined, `print refuses ${JSON.stringify(name)}`);
}

// --- The helpers ---------------------------------------------------------------------------------------------------
const forbidden = /\*(EXECUTE|STOP|RUN|PROCEED|QUIT)\b/i;
for (const op of DBG_OPS) {
  const code = dbgProgram({ op, pid: 123, variable: 'X$', from: 1, to: 5 }, '/tmp/out.txt');
  check(!forbidden.test(code) && (op === 'tasks' || /TSK\(\*CLOSE\)/.test(code)),
    `the one-off ${op} helper uses no TSK call that changes the process, and closes its connection`);
}
check(!/\*EXECUTE/i.test(helperCode()) && !/EXECUTE/i.test(leadCode()), 'the session helper and the lead never execute a statement in the program');
check(!/\*PROCEED:"~"/.test(helperCode()), 'the session helper never steps around (~ does not halt again)');

if (process.platform !== 'win32') {
  const refused = await dbgTool.handler({ op: 'tasks' });
  check(!refused.success && /Windows only/.test(refused.error), `pxplus_dbg says it works on Windows only (${refused.error})`);
  console.log('Debugging skipped: Windows only');
} else if (!config.pxplusExecutablePath) {
  console.log('Debugging skipped: PXPLUS_EXECUTABLE_PATH not set');
} else {
  // The programs must be in the workspace (the folder the check runs in)
  const dir = mkdtempSync(join(process.cwd(), '.dbg-check-'));
  const file = name => join(dir, name);
  const rel = name => relative(process.cwd(), file(name));
  const own = [];
  try {
    // --- A program started halted ----------------------------------------------------------------------------------
    writeFileSync(file('prog.txt'), [
      'DEF FNDUB(X)',                 // 1
      'LOCAL Y',                      // 2
      'Y=X*2',                        // 3
      'RETURN Y',                     // 4
      'END DEF',                      // 5
      'DEF FNTXT$(X$)',               // 6
      'RETURN X$+"-ok"',              // 7
      'END DEF',                      // 8
      'naam$="check value"',          // 9
      'r=FNDUB(21)',                  // 10
      's$=FNTXT$("abc")',             // 11
      'GOSUB SOM',                    // 12
      `CALL "${file('sub.txt')}",q$`, // 13
      `OPEN (5,ISZ=-1)"${file('klaar.txt')}"`,
      'PRINT (5)"klaar "+STR(r)+" "+s$+" "+STR(t)+" "+q$+" "+ARG(1)',
      'CLOSE (5)',
      'END',
      'SOM:',
      't=0',
      'FOR k=1 TO 20000',
      't=t+FNDUB(1)',
      'NEXT',
      'RETURN',
      ''
    ].join('\n'));
    writeFileSync(file('sub.txt'), 'ENTER q$\nq$="from-sub"\nEXIT\n');
    writeFileSync(file('klaar.txt'), '');

    const at = res => res.data?.where?.line;
    const stepTo = async (session, line, max = 12) => {
      let res;
      for (let i = 0; i < max; i++) {
        res = await dbgTool.handler({ op: 'step', session });
        if (!res.success || at(res) === line || res.data?.finished) break;
      }
      return res;
    };

    const start = await dbgTool.handler({ op: 'start', program: rel('prog.txt'), arguments: ['argX'] });
    check(start.success && /prog\.txt/i.test(start.data.where.where) && start.data.where.state === 'stopped',
      `start: halted in the program (${start.error || JSON.stringify(start.data.where)})`);
    const session = start.data?.session;
    if (start.data?.pid) own.push(start.data.pid);

    const second = await dbgTool.handler({ op: 'start', program: rel('prog.txt') });
    check(!second.success && /already/.test(second.error), 'start: one program at a time');

    let res = await stepTo(session, 10);
    check(res.success && at(res) === 10, `step: to the first function call (${res.error || at(res)})`);
    res = await dbgTool.handler({ op: 'print', session, variable: 'naam$' });
    check(res.success && res.data.value === 'check value', `print in a session (${res.error || res.data.value})`);

    // Into FNDUB and over its RETURN: the value must be kept
    res = await dbgTool.handler({ op: 'step', session });
    check(res.success && at(res) >= 2 && at(res) <= 4, `step: into the function (${res.error || at(res)})`);
    res = await dbgTool.handler({ op: 'stack', session });
    check(res.success && res.data.stack.some(l => /DEF/i.test(l)), `stack: inside a DEF (${res.error || JSON.stringify(res.data.stack)})`);
    res = await stepTo(session, 12);
    check(res.success && at(res) === 12, `step: over both function returns to the GOSUB (${res.error || at(res)})`);
    const r = await dbgTool.handler({ op: 'print', session, variable: 'r' });
    const s = await dbgTool.handler({ op: 'print', session, variable: 's$' });
    check(r.success && Number(r.data.value) === 42 && s.success && s.data.value === 'abc-ok',
      `the function values are right after stepping over their RETURN (${r.error || r.data.value}, ${s.error || s.data.value})`);

    // Into the GOSUB, then out of it while it calls a function 20000 times
    res = await dbgTool.handler({ op: 'step', session, count: 3 });
    check(res.success && res.data.steps === 3 && at(res) > 17, `step count 3: inside the GOSUB (${res.error || at(res)})`);
    res = await dbgTool.handler({ op: 'list', session });
    check(res.success && res.data.statements.some(l => /FNDUB\(1\)/.test(l)), `list around the current statement (${res.error || res.data.statements?.length})`);
    // Out from the FOR loop inside the GOSUB: halts after the GOSUB (measured); 20000 function calls run while the
    // helper waits for the halt
    res = await dbgTool.handler({ op: 'out', session });
    check(res.success && at(res) === 13, `out: halted after the GOSUB (${res.error || JSON.stringify(res.data)})`);
    const t = await dbgTool.handler({ op: 'print', session, variable: 't' });
    check(t.success && Number(t.data.value) === 40000, `out: the GOSUB ran with every function value right (${t.error || t.data.value})`);

    // Into the CALLed program: out is refused there (a method return would be lost the same way)
    res = await dbgTool.handler({ op: 'step', session });
    check(res.success && /sub\.txt/i.test(res.data.where.where), `step: into the CALLed program (${res.error || res.data?.where?.where})`);
    res = await dbgTool.handler({ op: 'out', session });
    check(!res.success && /not inside a function or at the top/.test(res.error), `out: refused at the top of a called program (${res.error})`);
    res = await dbgTool.handler({ op: 'files', session });
    check(res.success && Array.isArray(res.data.files), `files in a session (${res.error || res.data.files.length})`);

    res = await dbgTool.handler({ op: 'go', session });
    const klaar = readFileSync(file('klaar.txt'), 'latin1').trim();
    check(res.success && /normally/.test(res.data.ended) && klaar === 'klaar 42 abc-ok 40000 from-sub argX',
      `go: ran to its end with the right values (${res.error || res.data.ended}; ${klaar})`);
    res = await dbgTool.handler({ op: 'where', session });
    check(!res.success && /No session/.test(res.error), 'the session is gone after go');

    // --- end stops it ------------------------------------------------------------------------------------------------
    writeFileSync(file('klaar.txt'), '');
    const again = await dbgTool.handler({ op: 'start', program: rel('prog.txt') });
    check(again.success, `start again (${again.error || again.data.session})`);
    if (again.data?.pid) own.push(again.data.pid);
    res = await dbgTool.handler({ op: 'end', session: again.data?.session });
    check(res.success && res.data.ended === 'stopped' && readFileSync(file('klaar.txt'), 'latin1') === '', 'end: stopped before it wrote anything');
    const tasks = await dbgTool.handler({ op: 'tasks' });
    check(tasks.success && !tasks.data.tasks.some(t => own.includes(t.pid)), 'no program of the check is left running');

    res = await dbgTool.handler({ op: 'start', program: '../outside.txt' });
    check(!res.success, `start: a program outside the workspace is refused (${res.error})`);

    // --- A process the server did not start ------------------------------------------------------------------------
    writeFileSync(file('wacht.txt'), 'ENTER s\nw$="in wacht"\ni=0\nWHILE i<s*10\ni++\nWAIT .1\nWEND\nEND\n');
    writeFileSync(file('target.txt'), [
      `OPEN (5,ISZ=-1)"${file('pid.txt')}"`,
      'PRINT (5)STR(TCB(506))',
      'CLOSE (5)',
      'naam$="check value"',
      '%CHECK$="global value"',
      `CALL "${file('wacht.txt')}",15`,
      `OPEN (5,ISZ=-1)"${file('klaar.txt')}"`,
      'PRINT (5)"klaar "+naam$',
      'CLOSE (5)',
      'QUIT',
      ''
    ].join('\n'));
    writeFileSync(file('pid.txt'), '');
    writeFileSync(file('klaar.txt'), '');
    const target = execFile(config.pxplusExecutablePath, ['-hd', file('target.txt')], { cwd: dir });
    let ended = false;
    target.on('exit', () => { ended = true; });
    let pid = 0;
    for (let i = 0; i < 50 && !pid; i++) {
      await sleep(200);
      pid = parseInt(readFileSync(file('pid.txt'), 'latin1'), 10) || 0;
    }
    check(pid > 0, `a running process of our own (${pid})`);
    await sleep(1000);
    res = await dbgTool.handler({ op: 'where', pid });
    check(!res.success && /acceptRisk/.test(res.error) && /corrupt/.test(res.error), 'a pid without acceptRisk is refused, with the warning');
    res = await dbgTool.handler({ op: 'where', pid, acceptRisk: true });
    check(res.success && /wacht\.txt/i.test(res.data.where.where) && res.data.where.state === 'running' && /corrupt/.test(res.data.warning),
      `where on a pid: running, with the warning (${res.error || JSON.stringify(res.data.where)})`);
    res = await dbgTool.handler({ op: 'print', pid, acceptRisk: true, variable: '%CHECK$' });
    check(res.success && res.data.value === 'global value', `print on a pid (${res.error || res.data.value})`);
    res = await dbgTool.handler({ op: 'step', pid, acceptRisk: true });
    check(!res.success && /needs session/.test(res.error), 'step on a pid is refused: only a program the server started is halted or stepped');
    for (let n = 0; n < 150 && !ended; n++) await sleep(200);
    check(ended && /klaar check value/.test(readFileSync(file('klaar.txt'), 'latin1')), 'the process ran on and ended unchanged');
    if (!ended) target.kill();
  } finally {
    for (let n = 0; n < 25; n++) {
      try { rmSync(dir, { recursive: true, force: true }); break; } catch { await sleep(200); }
    }
    check(!existsSync(dir), 'the check folder is removed');
  }
}

rmSync(configDir, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) failed` : '\nAll dbg checks passed');
process.exit(failed ? 1 : 0);
