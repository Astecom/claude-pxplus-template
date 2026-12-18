import { execFile } from 'child_process';
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { config } from './config.js';

/**
 * Looking at another PxPlus process, read-only, with the TSK(*...) calls the DBG console command itself uses
 * (*cmd/system/dbg): *PROCESS LIST, *OPEN:id, *WHERE, *CALL LIST, *FILE LIST, *RETURN:expr and *CLOSE.
 * Never *EXECUTE, *STOP, *RUN, *PROCEED or *QUIT: nothing is changed in, halted in or run in the process, apart from
 * evaluating a plain variable (print) or LST(PGM(n)) (list).
 * Even so, a request served while the process runs can destroy a function value being returned (measured, see
 * pxplusDbgSession.ts): the tool only uses this for a pid with dbg.attach and acceptRisk. Debugging a program the
 * server starts itself goes through pxplusDbgSession.ts.
 *
 * Windows only: on macOS (PxPlus 2023) *PROCESS LIST is empty and *OPEN gives Error #15.
 */

export type DbgOp = 'tasks' | 'where' | 'stack' | 'files' | 'list' | 'print';
export const DBG_OPS: DbgOp[] = ['tasks', 'where', 'stack', 'files', 'list', 'print'];
export const DBG_TIMEOUT = 20;
export const MAX_LIST_LINES = 200;

/**
 * Only a plain variable may be printed: evaluating it runs no code in the process. A function, an FN, an object
 * property (which may run a method) or an expression could change what the process is doing.
 * Allowed: X$, %GLOBAL$, NAME.FIELD$, A[3], B$[1,2] (literal indexes only).
 */
const PLAIN_VARIABLE = /^%?[A-Za-z][A-Za-z0-9_.]*\$?(\[\s*\d+\s*(,\s*\d+\s*){0,2}\])?$/;

export function plainVariable(name: string): string | undefined {
  const v = name.trim();
  if (!PLAIN_VARIABLE.test(v)) {
    return 'print takes a plain variable only (X$, %G$, REC.FIELD$, A[3]): a function, an object property or an ' +
      'expression would run code inside the process';
  }
  if (/^%?FN/i.test(v)) return 'print takes a plain variable only: a name starting with FN is a function';
  return undefined;
}

export interface DbgRequest {
  op: DbgOp;
  pid?: number;
  variable?: string;
  from?: number;
  to?: number;
}

export interface DbgResult {
  /** Lines of the helper: kind and values (hex decoded) */
  lines: string[][];
  error?: { number: number; message: string; line: number };
}

/** A string as a PxPlus literal (variable names are checked before; this is for paths) */
const literal = (text: string) => '"' + text.replace(/"/g, '""') + '"';

/**
 * The helper program for one request; its answer goes into `out`, every value in hex
 */
export function dbgProgram(request: DbgRequest, out: string): string {
  const lines = [
    'SETERR DBG_FAIL',
    'conn=0,o=HFN',
    `OPEN (o,ISZ=-1)${literal(out)}`
  ];
  if (request.op === 'tasks') {
    lines.push('r$=TSK(*PROCESS LIST)', 'PRINT (o)"TASKS"+$09$+HTA(r$)', 'PRINT (o)"OWN"+$09$+HTA(STR(TCB(506)))');
  } else {
    lines.push(
      `r$=TSK(*OPEN:${Math.trunc(request.pid!)})`,
      'IF r$<>"OK" THEN {',
      'PRINT (o)"NOTOPEN"+$09$+HTA(r$)',
      '} ELSE {',
      'conn=1',
      'w$=TSK(*WHERE)',
      'PRINT (o)"WHERE"+$09$+HTA(w$)'
    );
    if (request.op === 'stack') lines.push('PRINT (o)"STACK"+$09$+HTA(TSK(*CALL LIST))');
    if (request.op === 'files') lines.push('PRINT (o)"FILES"+$09$+HTA(TSK(*FILE LIST))');
    if (request.op === 'print') {
      // An answer $FF$ + one byte is an error in the process (as with List: $FF$ $34$ = Error #52)
      lines.push(
        `v$=TSK(*RETURN:"STR(${request.variable!.trim()})")`,
        'IF LEN(v$)=2 AND v$(1,1)=$FF$ THEN {',
        'PRINT (o)"VALERR"+$09$+HTA(STR(DEC($00$+v$(2,1))))+$09$+HTA(MSG(DEC($00$+v$(2,1))))',
        '} ELSE {',
        'PRINT (o)"VALUE"+$09$+HTA(v$)',
        '}'
      );
    }
    if (request.op === 'list') {
      // As DBG's List: PGM(n) is the first statement at or after n; a protected program shows no source
      lines.push(
        'IF MID(w$,7,1)="-" THEN {',
        'PRINT (o)"PROTECTED"',
        '} ELSE {',
        'cur=0',
        'cur=NUM(MID(w$,2,5),ERR=*NEXT)',
        `f=${Math.trunc(request.from || 0)},t=${Math.trunc(request.to || 0)}`,
        'IF f=0 \\',
        'THEN f=MAX(1,cur-5),t=cur+5',
        'IF t<f \\',
        'THEN t=f',
        'n=f',
        'WHILE n<=t',
        // The answer is a quoted string: take off the outer quotes only (STP would also eat a "" at the end)
        'x$=TSK(*RETURN:"lst(pgm("+STR(n)+"))",ERR=*BREAK)',
        'IF LEN(x$)>1 AND x$(1,1)=QUO AND x$(LEN(x$),1)=QUO \\',
        'THEN x$=SUB(x$(2,LEN(x$)-2),QUO+QUO,QUO)',
        'p=POS(" "=x$)',
        'IF p=0 \\',
        'THEN BREAK',
        'ln=NUM(x$(1,p-1),ERR=*BREAK)',
        'IF ln>t \\',
        'THEN BREAK',
        'PRINT (o)"LINE"+$09$+HTA(x$)',
        'n=ln+1',
        'WEND',
        '}'
      );
    }
    lines.push('r$=TSK(*CLOSE)', 'conn=0', '}');
  }
  lines.push(
    'PRINT (o)"DONE"',
    'CLOSE (o)',
    'QUIT',
    'DBG_FAIL:',
    'PRINT (o,ERR=*NEXT)"ERR"+$09$+STR(ERR)+$09$+HTA(MSG(ERR))+$09$+STR(TCB(5))',
    // As DBG does after a failure: close the connection, a few times to be sure
    'IF conn THEN {',
    'x$=TSK(*CLOSE,ERR=*NEXT)',
    'x$=TSK(*CLOSE,ERR=*NEXT)',
    'x$=TSK(*CLOSE,ERR=*NEXT)',
    '}',
    'CLOSE (o,ERR=*NEXT)',
    'QUIT',
    ''
  );
  return lines.join('\n');
}

const unhex = (hex: string) => Buffer.from(hex || '', 'hex').toString('latin1');

/**
 * Run the helper for one request
 */
export async function runDbg(request: DbgRequest): Promise<DbgResult> {
  const work = await mkdtemp(join(tmpdir(), 'pxplus-dbg-'));
  try {
    const out = join(work, 'output.txt');
    const program = join(work, 'dbg.txt');
    await writeFile(out, '');
    await writeFile(program, dbgProgram(request, out), 'latin1');
    await new Promise<void>((resolve, reject) => {
      const args = [...(process.platform === 'win32' ? ['-hd'] : []), program];
      execFile(config.pxplusExecutablePath, args, { timeout: DBG_TIMEOUT * 1000, cwd: work, killSignal: 'SIGKILL' }, (error) => {
        if (error && (error as any).killed) reject(new Error(`The helper did not finish within ${DBG_TIMEOUT} seconds (the process does not answer?)`));
        else resolve();
      });
    });
    const text = (await readFile(out)).toString('latin1');
    const result: DbgResult = { lines: [] };
    for (const raw of text.split(/\r?\n/)) {
      if (!raw.trim()) continue;
      const [kind, ...rest] = raw.split('\t');
      if (kind === 'ERR') {
        result.error = { number: Number(rest[0]), message: unhex(rest[1]), line: Number(rest[2]) };
      } else {
        result.lines.push([kind, ...rest.map(unhex)]);
      }
    }
    if (!result.error && !result.lines.some(l => l[0] === 'DONE')) {
      result.error = { number: 0, message: 'The helper ended without an answer', line: 0 };
    }
    return result;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
