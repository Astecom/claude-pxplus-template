#!/usr/bin/env node

/**
 * Check the trace of pxplus_run and pxplus_trace_read
 *
 * Run after npm run build: npm run check-trace
 * The parser and the summary are checked on every system; the traced runs only on macOS with PxPlus configured
 * (pxplus_run needs the macOS sandbox). Files are made in a temporary folder inside the current folder and removed.
 */

import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { dirname, join, relative } from 'path';
import { tmpdir } from 'os';
import { config } from '../dist/utils/config.js';
import { parseTraceLine, summariseTrace } from '../dist/utils/pxplusTrace.js';
import { runTool, traceReadTool } from '../dist/tools/runTool.js';

let failed = 0;
const check = (ok, text) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`);
};

const dir = mkdtempSync(join(process.cwd(), 'trace-check-'));
const rel = path => relative(process.cwd(), path);

try {
  // --- The line formats ('TT' 2, 3, 10, 11), as measured with PxPlus ---------------------------------------------
  const tt2 = parseTraceLine('/app/prog.txt|0012 CALL "sub",A');
  const tt3 = parseTraceLine('C:\\app\\prog|0000.15|0003 IF X>4 THEN PRINT "a|b"');
  const tt10 = parseTraceLine('2|/app/sub.txt|0001 ENTER X');
  const tt11 = parseTraceLine('1|/app/lead.txt|0000.00|0014 ENDTRACE ');
  const lib = parseTraceLine('2|/pxplus/lib/_obj/x.pvc|');
  check(tt2?.program === '/app/prog.txt' && tt2.statement === 12 && tt2.text === 'CALL "sub",A' && tt2.depth === undefined, `'TT' 2 line (${JSON.stringify(tt2)})`);
  check(tt3?.program === 'C:\\app\\prog' && tt3.time === '0000.15' && tt3.statement === 3 && tt3.text === 'IF X>4 THEN PRINT "a|b"', `'TT' 3 line with a | in the statement (${JSON.stringify(tt3)})`);
  check(tt10?.depth === 2 && tt10.program === '/app/sub.txt' && tt10.statement === 1, `'TT' 10 line (${JSON.stringify(tt10)})`);
  check(tt11?.depth === 1 && tt11.time === '0000.00' && tt11.text === 'ENDTRACE', `'TT' 11 line (${JSON.stringify(tt11)})`);
  check(lib?.program === '/pxplus/lib/_obj/x.pvc' && lib.statement === undefined && lib.text === '', `a line without statement text (protected or library) (${JSON.stringify(lib)})`);
  check(parseTraceLine('   If: X>4 ! True') === undefined && parseTraceLine('a note without a path') === undefined, 'an If: line and a SETTRACE PRINT note have no program');

  // --- The summary -------------------------------------------------------------------------------------------------
  const synthetic = join(dir, 'synthetic.trc');
  writeFileSync(synthetic, [
    '1|/run/runner.txt|0010 SETTRACE (CH)',
    `1|/run/runner.txt|0011 CALL ENV("PXPLUS_RUN_PROGRAM")`,
    `2|${dir}/a.txt|0001 ENTER X`,
    `2|${dir}/a.txt|0002 IF X>1 THEN CALL "b"`,
    '   If: X>1 ! True',
    '3|/lib/b.pvc|',
    `2|${dir}/a.txt|0003 END`,
    ''
  ].join('\r\n'));
  const sum = await summariseTrace(synthetic, { hide: ['/run/runner.txt'], base: dir, tailLines: 3, search: 'if' });
  check(sum.lines === 7 && sum.perProgram['a.txt'] === 3 && sum.perProgram['/lib/b.pvc'] === 1 && !('/run/runner.txt' in sum.perProgram),
    `perProgram counts statements, hidden programs left out, paths relative (${JSON.stringify(sum.perProgram)})`);
  check(/^7: 2\|a\.txt\|0003 END$/.test(sum.lastStatement || '') && sum.tail.length === 3 && sum.tail[0].startsWith('5: If: X>1'),
    `lastStatement and tail, an If: line with its statement (${sum.lastStatement}; ${JSON.stringify(sum.tail)})`);
  check(sum.matches?.length === 2 && sum.lastLine?.statement === 3, `search finds statement and If: line (${JSON.stringify(sum.matches)})`);
  const filtered = await summariseTrace(synthetic, { filter: 'b.pvc' });
  check(Object.keys(filtered.perProgram).join() === '/lib/b.pvc' && /protected program or the PxPlus library/.test(filtered.lastStatement || ''),
    `filter keeps one program; a line without text says why (${filtered.lastStatement})`);

  const read = await traceReadTool.handler({ filePath: rel(synthetic), search: 'END' });
  check(read.success && read.data.lines === 7 && read.data.matches.length === 1, `pxplus_trace_read reads a trace in the project folder (${read.error || JSON.stringify(read.data.matches)})`);
  const outsideFile = join(mkdtempSync(join(tmpdir(), 'trace-outside-')), 'x.trc');
  writeFileSync(outsideFile, '/a|0001 END\n');
  const outside = await traceReadTool.handler({ filePath: outsideFile });
  rmSync(dirname(outsideFile), { recursive: true, force: true });
  check(!outside.success && /outside the folder/.test(outside.error), `pxplus_trace_read refuses a file outside the project folder (${outside.error})`);

  // --- Traced runs (macOS sandbox) ---------------------------------------------------------------------------------
  if (process.platform !== 'darwin' || !config.pxplusExecutablePath) {
    console.log('Traced runs skipped: pxplus_run needs macOS and PXPLUS_EXECUTABLE_PATH');
  } else {
    const sub = join(dir, 'sub.txt');
    writeFileSync(sub, 'ENTER x\nx=x*2\nIF x>4 THEN PRINT "groot" ELSE PRINT "klein"\nEND\n');
    const run = code => runTool.handler({ code: code.join('\n'), args: ['een', 'twee drie'], trace: { ifConditions: true } });

    const normal = await run(['a=3', `CALL "${sub}",a`, 'PRINT ARG(1),"/",ARG(2),"/",a', 'END']);
    const t = normal.data?.trace || {};
    check(normal.success && /een\/twee drie\/ ?6/.test(normal.data.output) && !t.incomplete,
      `a traced run gets its arguments unchanged and completes (${normal.error || normal.data.output})`);
    check(t.perProgram?.['(code)'] === 5 && t.perProgram?.[rel(sub)] === 4 && Object.keys(t.perProgram).length === 2,
      `perProgram: the code and the program it CALLs, not the runner (${JSON.stringify(t.perProgram)})`);
    check(/\(code\)\|0004 END/.test(t.lastStatement || '') && t.tail?.some(l => /If: X>4 ! True/.test(l)),
      `lastStatement is the last statement of the program; If: lines with 'IT' (${t.lastStatement})`);

    const broken = await runTool.handler({ code: `a=1\nCALL "${sub}",a\nb=1/0\nPRINT "never"\n`, trace: {} });
    check(!broken.success && broken.data?.error?.number === 40 && /\(code\)\|0003 LET B=1\/0/.test(broken.data.trace?.lastStatement || ''),
      `an error: lastStatement is the statement that failed (${broken.data?.message}; ${broken.data?.trace?.lastStatement})`);

    const quit = await runTool.handler({ code: 'a=1\nIF a<3 THEN QUIT\nPRINT "never"\n', trace: {} });
    check(!quit.success && /ended without reporting back/.test(quit.error) && /0002 IF A<3 THEN QUIT/.test(quit.data?.trace?.lastStatement || ''),
      `a program that QUITs: the trace still says where (${quit.data?.trace?.lastStatement})`);

    const ended = await runTool.handler({ code: 'a=1\nENDTRACE\nb=2\nEND\n', trace: {} });
    check(ended.success && /ended the trace itself/.test(ended.data?.trace?.incomplete || '') && /0002 ENDTRACE/.test(ended.data.trace.lastStatement || ''),
      `a program that ends the trace itself: marked incomplete (${ended.data?.trace?.lastStatement})`);

    const begun = await runTool.handler({ code: 'a=1\nBEGIN\nb=2\nEND\n', trace: {} });
    check(begun.success && !begun.data?.trace?.incomplete && /0004 END/.test(begun.data.trace.lastStatement || ''),
      `BEGIN in the program does not end the trace (global channel) (${begun.data?.trace?.lastStatement})`);

    const big = await runTool.handler({ code: 'WHILE 1\nx++\nWEND\n', timeoutSeconds: 60, trace: { maxTraceMegabytes: 1 } });
    check(!big.success && /The trace passed 1 MB/.test(big.error) && big.data?.trace?.bytes > 1e6 && big.data.trace.bytes < 30e6,
      `a trace that grows too big stops the run (${big.error}; ${big.data?.trace?.bytes} bytes)`);

    const keep = join(dir, 'kept.trc');
    const kept = await runTool.handler({ code: `a=1\nCALL "${sub}",a\n`, trace: { keepTrace: rel(keep), tailLines: 0 } });
    check(kept.success && existsSync(keep) && kept.data.trace.tail.length === 0, `keepTrace keeps the trace as a new file (${kept.error || rel(keep)})`);
    const again = await runTool.handler({ code: 'a=1\n', trace: { keepTrace: rel(keep) } });
    check(!again.success && /already exists/.test(again.error), `keepTrace never overwrites (${again.error})`);
    const keptRead = await traceReadTool.handler({ filePath: rel(keep), search: 'ENTER' });
    check(keptRead.success && keptRead.data.matches.length === 1 && keptRead.data.perProgram[rel(sub)] === 4,
      `pxplus_trace_read on the kept trace (${JSON.stringify(keptRead.data?.perProgram)})`);

    const unknown = await runTool.handler({ code: 'a=1\n', trace: { libary: true } });
    check(!unknown.success && /Unknown trace option "libary"/.test(unknown.error), `an unknown trace option is refused (${unknown.error})`);
    const plain = await runTool.handler({ code: 'PRINT "plain"\n' });
    check(plain.success && plain.data.output === 'plain' && !plain.data.trace, 'without trace a run is as before');
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll trace checks passed');
process.exit(failed ? 1 : 0);
