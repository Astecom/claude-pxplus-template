import { ChildProcess, execFile } from 'child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join, sep } from 'path';
import { config } from './config.js';

/**
 * Debugging a program the server starts itself (Windows).
 *
 * Measured on Windows (PxPlus 2026) before this was built:
 * - a TSK request served while the target RUNS can destroy the value of a multi-line function that is being returned
 *   (Error #26, or a wrong value): a target that only called a DEF FN in a loop was hit in 5 of 5 runs after 1 to 6
 *   *OPEN / *WHERE / *CLOSE visits, and in 0 of 3 runs without a debugger;
 * - a halt right after a function's RETURN does the same; *PROCEED:"3" on that RETURN halts after the calling
 *   statement with the value intact;
 * - *CLOSE on a halted target lets it run on; a helper that is killed leaves it frozen.
 *
 * So: the server starts the program behind a short lead that waits for a file, a helper of its own connects while the
 * lead waits (no function is returning there), halts it and steps into the program. From then on every request goes
 * to a HALTED target only. go = *CLOSE (it runs to its end, nothing is asked of it any more), end = *QUIT.
 * No *EXECUTE anywhere: the lead is released by a file, not by a statement executed in it.
 *
 * The helper stays alive between tool calls and reads its orders from files in the session folder; it ends itself
 * (ending the target) after `idle` seconds without an order. The server only stops a process when the target is gone
 * (the helper) or when it started it itself (the target).
 */

export const DBG_IDLE_SECONDS = 600;
export const MAX_STEPS = 50;
/** How long a single answer may take: a step into a long statement, out of a long GOSUB */
const ANSWER_SECONDS = 90;

const LEAD = 'lead.txt';
const HELPER = 'helper.txt';

/** The program that runs the user's program: waits for go.txt, CALLs the program, reports how it ended */
export function leadCode(): string {
  return [
    "SET_PARAM 'XT'=0",
    'SETERR PXPLUS_DBG_ERR',
    'PXPLUS_DBG_CH=HFN',
    'OPEN (PXPLUS_DBG_CH,ISZ=-1)ENV("PXPLUS_DBG_DIR")+"pid.txt"',
    'PRINT (PXPLUS_DBG_CH)STR(TCB(506))',
    'CLOSE (PXPLUS_DBG_CH)',
    'PXPLUS_DBG_GO$=""',
    'WHILE PXPLUS_DBG_GO$=""',
    'WAIT .1',
    'OPEN (PXPLUS_DBG_CH,ERR=*NEXT)ENV("PXPLUS_DBG_DIR")+"go.txt"',
    'READ (PXPLUS_DBG_CH,ERR=*NEXT)PXPLUS_DBG_GO$',
    'CLOSE (PXPLUS_DBG_CH,ERR=*NEXT)',
    'WEND',
    'CALL ENV("PXPLUS_DBG_PROGRAM")',
    'OPEN (PXPLUS_DBG_CH,ISZ=-1)ENV("PXPLUS_DBG_DIR")+"result.txt"',
    'PRINT (PXPLUS_DBG_CH)"OK"',
    'CLOSE (PXPLUS_DBG_CH)',
    'QUIT',
    'PXPLUS_DBG_ERR:',
    'PXPLUS_DBG_E$="ERR"+$09$+STR(ERR)+$09$+STR(TCB(30))+$09$+MSG(ERR)',
    'CLOSE (PXPLUS_DBG_CH,ERR=*NEXT)',
    'OPEN (PXPLUS_DBG_CH,ISZ=-1,ERR=*NEXT)ENV("PXPLUS_DBG_DIR")+"result.txt"',
    'PRINT (PXPLUS_DBG_CH,ERR=*NEXT)PXPLUS_DBG_E$',
    'CLOSE (PXPLUS_DBG_CH,ERR=*NEXT)',
    'QUIT',
    ''
  ].join('\n');
}

/**
 * The helper. Orders: cmd<n>.txt with one line "OP<TAB>arg1<TAB>arg2"; answer: ans<n>.txt (written as .tmp, then
 * renamed), lines "KIND<TAB>hex value...", ending with DONE. Every TSK answer is made uniform in NORM: e = -1 for an
 * answer, else the error number (an error raised, or an answer $FF$ + error byte; 0 = busy).
 */
export function helperCode(): string {
  return [
    'SETERR H_FAIL',
    'dir$=ENV("PXPLUS_DBG_DIR")',
    'pid=NUM(ENV("PXPLUS_DBG_PID"))',
    'lead$=UCS(ENV("PXPLUS_DBG_LEAD"))',
    'idle=NUM(ENV("PXPLUS_DBG_IDLE"))',
    'n=1,conn=0,done=0,a=0,e=-1,gone=0',
    'last=TMR(3)',
    'WHILE done=0',
    'f$=""',
    'c=HFN',
    'OPEN (c,ERR=*NEXT)dir$+"cmd"+STR(n)+".txt"',
    'READ (c,ERR=*NEXT)f$',
    'CLOSE (c,ERR=*NEXT)',
    'IF f$="" THEN {',
    'IF TMR(3)-last>idle THEN GOSUB IDLE_END',
    'GOSUB CHECK_GONE',
    'IF gone THEN done=1',
    'WAIT .05',
    '} ELSE {',
    'ERASE dir$+"cmd"+STR(n)+".txt",ERR=*NEXT',
    'last=TMR(3)',
    'op$=f$,arg1$="",arg2$=""',
    'p=POS($09$=f$)',
    'IF p THEN op$=f$(1,p-1),arg1$=f$(p+1)',
    'p=POS($09$=arg1$)',
    'IF p THEN arg2$=arg1$(p+1),arg1$=arg1$(1,p-1)',
    'a=HFN',
    'OPEN (a,ISZ=-1)dir$+"ans"+STR(n)+".tmp"',
    'SWITCH op$',
    'CASE "ATTACH"',
    'GOSUB DO_ATTACH',
    'BREAK',
    'CASE "ENTER"',
    'GOSUB DO_ENTER',
    'BREAK',
    'CASE "WHERE"',
    'GOSUB SHOW_WHERE',
    'BREAK',
    'CASE "STACK"',
    'GOSUB SHOW_WHERE',
    'GOSUB GET_STACK',
    'PRINT (a)"STACK"+$09$+HTA(cl$)',
    'BREAK',
    'CASE "FILES"',
    'GOSUB SHOW_WHERE',
    'r$="?"',
    'r$=TSK(*FILE LIST,ERR=*NEXT)',
    'GOSUB NORM',
    'IF e<0 THEN PRINT (a)"FILES"+$09$+HTA(r$) ELSE GOSUB SHOW_ERR',
    'BREAK',
    'CASE "PRINT"',
    'GOSUB DO_PRINT',
    'BREAK',
    'CASE "LIST"',
    'GOSUB DO_LIST',
    'BREAK',
    'CASE "STEP"',
    'GOSUB DO_STEP',
    'BREAK',
    'CASE "OUT"',
    'GOSUB DO_OUT',
    'BREAK',
    'CASE "GO"',
    'GOSUB DO_GO',
    'BREAK',
    'CASE "END"',
    'GOSUB DO_END',
    'BREAK',
    'DEFAULT',
    'PRINT (a)"REFUSED"+$09$+HTA("unknown order "+op$)',
    'END SWITCH',
    'PRINT (a)"DONE"',
    'CLOSE (a)',
    'a=0',
    'RENAME dir$+"ans"+STR(n)+".tmp" TO dir$+"ans"+STR(n)+".txt",ERR=*NEXT',
    'n++',
    '}',
    'WEND',
    'QUIT',
    // e: -1 = an answer, else the error number; an error that was raised becomes the same $FF$ form
    'NORM:',
    'IF r$="?" THEN r$=$FF$+CHR(MIN(ERR,255))',
    'e=-1',
    'IF LEN(r$)=2 AND r$(1,1)=$FF$ THEN e=ASC(r$(2,1))',
    'RETURN',
    'SHOW_ERR:',
    'PRINT (a)"TSKERR"+$09$+HTA(STR(e))+$09$+HTA(MSG(e))',
    'RETURN',
    // The server writes ended.txt as soon as the target process is gone: a TSK call to it could then wait for ever
    'CHECK_GONE:',
    'x$=""',
    'c=HFN',
    'OPEN (c,ERR=*NEXT)dir$+"ended.txt"',
    'READ (c,ERR=*NEXT)x$',
    'CLOSE (c,ERR=*NEXT)',
    'IF x$<>"" THEN gone=1',
    'RETURN',
    // w$ = the *WHERE answer; halted = 1 when it stands still (S); inlead = 1 when it is in the lead program
    'GET_WHERE:',
    'w$="",halted=0,inlead=0,st=0',
    'GOSUB CHECK_GONE',
    'IF gone THEN e=86',
    'IF gone THEN RETURN',
    'r$="?"',
    'r$=TSK(*WHERE,ERR=*NEXT)',
    'GOSUB NORM',
    'IF e>=0 THEN RETURN',
    'w$=r$',
    'halted=TBL(MID(w$,1,1)="S",0,1)',
    'inlead=TBL(POS(lead$=UCS(w$))>0,0,1)',
    'st=NUM(MID(w$,2,5),ERR=*NEXT)',
    'RETURN',
    'SHOW_WHERE:',
    'GOSUB GET_WHERE',
    'IF e>=0 THEN GOSUB SHOW_ERR ELSE PRINT (a)"WHERE"+$09$+HTA(w$)',
    'RETURN',
    // Wait until the target stands still again, at most wlimit seconds (a busy answer takes ~5.5 s by itself)
    'WAIT_HALT:',
    't0=TMR(3)',
    'GOSUB GET_WHERE',
    'WHILE TMR(3)-t0<wlimit AND (e=0 OR (e<0 AND halted=0))',
    'WAIT .2',
    'GOSUB GET_WHERE',
    'WEND',
    'RETURN',
    // cl$ = *CALL LIST; indef = 1 when the innermost program level has a DEF (a function is running);
    // noframe = 1 when it has no GOSUB/FOR/WHILE/DEF at all (the top of a program); levels = programs on the stack
    'GET_STACK:',
    'cl$="",indef=0,noframe=0,levels=0',
    'r$="?"',
    'r$=TSK(*CALL LIST,ERR=*NEXT)',
    'GOSUB NORM',
    'IF e>=0 THEN RETURN',
    'cl$=r$',
    'x$=cl$+$0A$,first=1,frames=0',
    'WHILE x$<>""',
    'p=POS($0A$=x$)',
    'y$=x$(1,p-1),x$=x$(p+1)',
    'IF y$<>"" AND y$(1,1)="+" THEN levels++',
    'IF y$<>"" AND y$(1,1)="+" AND levels>1 THEN first=0',
    'IF y$<>"" AND y$(1,1)<>"+" AND first THEN frames++',
    'IF y$<>"" AND y$(1,1)<>"+" AND first AND POS("DEF"=UCS(y$))>0 THEN indef=1',
    'WEND',
    'noframe=TBL(frames=0,0,1)',
    'RETURN',
    // stmt$ = the source of statement st, "" when the program is protected
    'GET_STMT:',
    'stmt$=""',
    'IF MID(w$,7,1)="-" THEN RETURN',
    'r$="?"',
    'r$=TSK(*RETURN:"lst(pgm("+STR(st)+"))",ERR=*NEXT)',
    'GOSUB NORM',
    'IF e<0 THEN stmt$=r$',
    'e=-1',
    'RETURN',
    'DO_ATTACH:',
    'r$="?"',
    'r$=TSK(*OPEN:pid,ERR=*NEXT)',
    'GOSUB NORM',
    'IF e>=0 OR r$<>"OK" THEN {',
    'PRINT (a)"NOTOPEN"+$09$+HTA(r$)',
    'done=1',
    'RETURN',
    '}',
    'conn=1',
    'r$="?"',
    'r$=TSK(*STOP,ERR=*NEXT)',
    'GOSUB NORM',
    'wlimit=20',
    'GOSUB WAIT_HALT',
    'IF e>=0 THEN GOSUB SHOW_ERR ELSE PRINT (a)"WHERE"+$09$+HTA(w$)',
    'RETURN',
    // The lead has been released (go.txt): step until the program's first statement
    'DO_ENTER:',
    'k=0',
    'GOSUB GET_WHERE',
    'WHILE k<40 AND e<0 AND inlead',
    'r$="?"',
    'r$=TSK(*PROCEED:"",ERR=*NEXT)',
    'GOSUB NORM',
    'wlimit=20',
    'GOSUB WAIT_HALT',
    'k++',
    'WEND',
    'IF e>=0 THEN GOSUB SHOW_ERR ELSE PRINT (a)"WHERE"+$09$+HTA(w$)',
    'RETURN',
    'DO_PRINT:',
    'GOSUB SHOW_WHERE',
    'IF e>=0 THEN RETURN',
    'r$="?"',
    'r$=TSK(*RETURN:"STR("+arg1$+")",ERR=*NEXT)',
    'GOSUB NORM',
    'IF e<0 THEN PRINT (a)"VALUE"+$09$+HTA(r$) ELSE PRINT (a)"VALERR"+$09$+HTA(STR(e))+$09$+HTA(MSG(e))',
    'RETURN',
    // As DBG's List: PGM(n) is the first statement at or after n; a protected program shows no source
    'DO_LIST:',
    'GOSUB SHOW_WHERE',
    'IF e>=0 THEN RETURN',
    'IF MID(w$,7,1)="-" THEN {',
    'PRINT (a)"PROTECTED"',
    'RETURN',
    '}',
    'f=NUM(arg1$,ERR=*NEXT)',
    't=NUM(arg2$,ERR=*NEXT)',
    'IF f=0 \\',
    'THEN f=MAX(1,st-5),t=st+5',
    'IF t<f \\',
    'THEN t=f',
    'k=f',
    'WHILE k<=t',
    'x$=TSK(*RETURN:"lst(pgm("+STR(k)+"))",ERR=*BREAK)',
    'IF LEN(x$)>1 AND x$(1,1)=QUO AND x$(LEN(x$),1)=QUO \\',
    'THEN x$=SUB(x$(2,LEN(x$)-2),QUO+QUO,QUO)',
    'p=POS(" "=x$)',
    'IF p=0 \\',
    'THEN BREAK',
    'ln=NUM(x$(1,p-1),ERR=*BREAK)',
    'IF ln>t \\',
    'THEN BREAK',
    'PRINT (a)"LINE"+$09$+HTA(x$)',
    'k=ln+1',
    'WEND',
    'RETURN',
    // One step. On a RETURN or EXIT where a value may be returned (inside a DEF, or at the top of a called
    // program or method) *PROCEED:"3" instead of an empty one: a halt right after the RETURN loses the value.
    'ONE_STEP:',
    'GOSUB GET_WHERE',
    'IF e>=0 OR inlead THEN RETURN',
    'GOSUB GET_STACK',
    'IF e>=0 THEN RETURN',
    'GOSUB GET_STMT',
    'u$=UCS(stmt$)',
    'p$=""',
    'IF (indef OR (noframe AND levels>2)) AND (stmt$="" OR POS("RETURN"=u$)>0 OR POS("EXIT"=u$)>0) THEN p$="3"',
    'IF p$<>"" THEN safe++',
    'r$="?"',
    'r$=TSK(*PROCEED:p$,ERR=*NEXT)',
    'GOSUB NORM',
    'IF e>0 THEN RETURN',
    'wlimit=NUM(arg2$,ERR=*NEXT)',
    'GOSUB WAIT_HALT',
    'RETURN',
    'DO_STEP:',
    'count=1,i=0,safe=0',
    'count=MAX(1,NUM(arg1$,ERR=*NEXT))',
    'GOSUB GET_WHERE',
    'WHILE i<count AND e<0 AND halted AND inlead=0',
    'GOSUB ONE_STEP',
    'i++',
    'WEND',
    'PRINT (a)"STEPS"+$09$+HTA(STR(i))+$09$+HTA(STR(safe))',
    'GOSUB GET_WHERE',
    'IF e>=0 THEN GOSUB SHOW_ERR ELSE PRINT (a)"WHERE"+$09$+HTA(w$)',
    'IF e<0 AND inlead THEN PRINT (a)"FINISHED"',
    'IF e<0 AND halted=0 THEN PRINT (a)"RUNNING"',
    'RETURN',
    // Out of the GOSUB it is in (*PROCEED:"<"; from a FOR/WHILE inside it too, measured), not out of a function or the top of a called program:
    // the halt after it would fall right after a value was returned
    'DO_OUT:',
    'GOSUB GET_WHERE',
    'IF e>=0 OR halted=0 OR inlead THEN {',
    'IF e>=0 THEN GOSUB SHOW_ERR ELSE PRINT (a)"WHERE"+$09$+HTA(w$)',
    'RETURN',
    '}',
    'GOSUB GET_STACK',
    'IF e<0 AND (indef OR (noframe AND levels>2)) THEN {',
    'PRINT (a)"REFUSED"+$09$+HTA("not inside a function or at the top of a called program or method (the value it returns would be lost); step to its RETURN instead")',
    'PRINT (a)"WHERE"+$09$+HTA(w$)',
    'RETURN',
    '}',
    'r$="?"',
    'r$=TSK(*PROCEED:"<",ERR=*NEXT)',
    'GOSUB NORM',
    'wlimit=NUM(arg2$,ERR=*NEXT)',
    'IF e<=0 THEN GOSUB WAIT_HALT',
    'IF e>=0 THEN GOSUB SHOW_ERR ELSE PRINT (a)"WHERE"+$09$+HTA(w$)',
    'IF e<0 AND inlead THEN PRINT (a)"FINISHED"',
    'IF e<0 AND halted=0 THEN PRINT (a)"RUNNING"',
    'RETURN',
    // Closing the connection lets a halted target run on; nothing is asked of it after that
    'DO_GO:',
    'r$="?"',
    'r$=TSK(*CLOSE,ERR=*NEXT)',
    'GOSUB NORM',
    'conn=0,done=1',
    'PRINT (a)"RELEASED"+$09$+HTA(r$)',
    'RETURN',
    'DO_END:',
    'r$="?"',
    'r$=TSK(*QUIT,ERR=*NEXT)',
    'GOSUB NORM',
    'PRINT (a)"QUIT"+$09$+HTA(STR(e))',
    'r$=TSK(*CLOSE,ERR=*NEXT)',
    'conn=0,done=1',
    'RETURN',
    'IDLE_END:',
    'IF conn THEN r$=TSK(*QUIT,ERR=*NEXT)',
    'IF conn THEN r$=TSK(*CLOSE,ERR=*NEXT)',
    'conn=0,done=1',
    'RETURN',
    'H_FAIL:',
    'IF a THEN PRINT (a,ERR=*NEXT)"ERR"+$09$+HTA(STR(ERR))+$09$+HTA(MSG(ERR))+$09$+HTA(STR(TCB(5)))',
    'IF a THEN PRINT (a,ERR=*NEXT)"DONE"',
    'IF a THEN CLOSE (a,ERR=*NEXT)',
    'IF a THEN RENAME dir$+"ans"+STR(n)+".tmp" TO dir$+"ans"+STR(n)+".txt",ERR=*NEXT',
    // As DBG does after a failure: close the connection (a halted target runs on), a few times to be sure
    'IF conn THEN x$=TSK(*CLOSE,ERR=*NEXT)',
    'IF conn THEN x$=TSK(*CLOSE,ERR=*NEXT)',
    'IF conn THEN x$=TSK(*CLOSE,ERR=*NEXT)',
    'QUIT',
    ''
  ].join('\n');
}

const unhex = (hex: string) => Buffer.from(hex || '', 'hex').toString('latin1');
const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));

export type AnswerLine = string[];

interface Session {
  id: string;
  dir: string;
  program: string;
  pid: number;
  target: ChildProcess;
  helper?: ChildProcess;
  targetEnded: boolean;
  helperEnded: boolean;
  seq: number;
  /** go or end was given: the helper is gone, only the end of the target is awaited */
  released: boolean;
}

const sessions = new Map<string, Session>();
let counter = 0;

export const sessionCount = () => [...sessions.values()].filter(s => !s.targetEnded).length;

function spawnPxPlus(file: string, dir: string, env: Record<string, string>, args: string[] = []): ChildProcess {
  const child = execFile(config.pxplusExecutablePath, ['-hd', file, ...(args.length ? ['-arg', ...args] : [])],
    { cwd: process.cwd(), env: { ...process.env, ...env }, windowsHide: true }, () => { /* ended */ });
  child.stdin?.end();
  return child;
}

/** How the program ended, from the lead's result.txt */
function resultOf(session: Session): { ended: 'ok' | 'error' | 'unknown'; error?: { number: number; line: number; message: string } } {
  let text = '';
  try { text = readFileSync(join(session.dir, 'result.txt'), 'latin1').trim(); } catch { /* none */ }
  if (text === 'OK') return { ended: 'ok' };
  if (text.startsWith('ERR')) {
    const [, number, line, ...message] = text.split('\t');
    return { ended: 'error', error: { number: Number(number), line: Number(line), message: message.join('\t').trim() } };
  }
  return { ended: 'unknown' };
}

/** Send one order to the helper and wait for its answer */
async function order(session: Session, op: string, ...args: (string | number)[]): Promise<AnswerLine[]> {
  if (!session.helper || session.helperEnded) throw new Error('The session has no helper any more');
  const n = session.seq++;
  const answer = join(session.dir, `ans${n}.txt`);
  writeFileSync(join(session.dir, `ans${n}.tmp`), '');
  writeFileSync(join(session.dir, `cmd${n}.tmp`), [op, ...args.map(String)].join('\t') + '\n', 'latin1');
  renameSync(join(session.dir, `cmd${n}.tmp`), join(session.dir, `cmd${n}.txt`));
  const until = Date.now() + ANSWER_SECONDS * 1000;
  while (!existsSync(answer)) {
    if (session.helperEnded) throw new Error('The helper ended without an answer');
    if (Date.now() > until) {
      // The helper hangs in a TSK call. Only now are processes stopped: first the target (the server started it),
      // so a helper stopped after it cannot leave it frozen
      await stopTarget(session);
      session.helper.kill();
      throw new Error(`No answer within ${ANSWER_SECONDS} seconds: the program has been stopped`);
    }
    await sleep(50);
  }
  const lines: AnswerLine[] = [];
  for (const raw of readFileSync(answer, 'latin1').split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const [kind, ...rest] = raw.split('\t');
    lines.push([kind, ...rest.map(unhex)]);
  }
  return lines;
}

async function stopTarget(session: Session) {
  if (session.targetEnded) return;
  session.target.kill();
  for (let i = 0; i < 50 && !session.targetEnded; i++) await sleep(100);
}

async function close(session: Session) {
  sessions.delete(session.id);
  for (let i = 0; i < 50 && !(session.helperEnded || !session.helper); i++) await sleep(100);
  await rm(session.dir, { recursive: true, force: true }).catch(() => undefined);
}

export function getSession(id: string): Session | undefined {
  return sessions.get(id);
}

/**
 * Start a program halted before its first statement. Returns the session and the answer lines (WHERE).
 */
export async function startSession(programPath: string, args: string[]): Promise<{ session: Session; lines: AnswerLine[] }> {
  const dir = await mkdtemp(join(tmpdir(), 'pxplus-dbgs-'));
  const id = `dbg${++counter}`;
  writeFileSync(join(dir, LEAD), leadCode());
  writeFileSync(join(dir, HELPER), helperCode());
  for (const name of ['pid.txt', 'result.txt']) writeFileSync(join(dir, name), '');
  const env = {
    PXPLUS_DBG_DIR: dir + sep,
    PXPLUS_DBG_PROGRAM: programPath,
    PXPLUS_DBG_LEAD: join(dir, LEAD),
    PXPLUS_DBG_IDLE: String(DBG_IDLE_SECONDS)
  };
  const target = spawnPxPlus(join(dir, LEAD), dir, env, args);
  const session: Session = { id, dir, program: programPath, pid: 0, target, targetEnded: false, helperEnded: false, seq: 1, released: false };
  target.on('exit', () => {
    session.targetEnded = true;
    // A TSK call to a process that is gone can wait for ever: tell the helper
    try { writeFileSync(join(dir, 'ended.txt'), '1\n'); } catch { /* the folder is gone */ }
  });
  sessions.set(id, session);
  try {
    for (let i = 0; i < 100 && !session.pid && !session.targetEnded; i++) {
      await sleep(100);
      session.pid = parseInt(readFileSync(join(dir, 'pid.txt'), 'latin1'), 10) || 0;
    }
    if (!session.pid) throw new Error('The program did not start (PxPlus gave no process id)');
    const helper = spawnPxPlus(join(dir, HELPER), dir, { ...env, PXPLUS_DBG_PID: String(session.pid) });
    session.helper = helper;
    helper.on('exit', () => {
      session.helperEnded = true;
      // Without its helper the target cannot be asked anything; the server started it, so it ends it (unless go
      // let it run to its end)
      if (!session.released) void stopTarget(session);
    });
    const attached = await order(session, 'ATTACH');
    if (!attached.some(l => l[0] === 'WHERE')) {
      await stopTarget(session);
      throw new Error(`Could not halt the program: ${attached.map(l => l.slice(1).join(' ')).join('; ')}`);
    }
    // Release the lead: it stands still now, the next steps take it to the program's first statement
    writeFileSync(join(dir, 'go.txt'), 'GO\n');
    const lines = await order(session, 'ENTER');
    return { session, lines };
  } catch (error) {
    await stopTarget(session);
    await close(session);
    throw error;
  }
}

export async function sessionOrder(session: Session, op: string, ...args: (string | number)[]): Promise<AnswerLine[]> {
  return order(session, op, ...args);
}

/**
 * go: let the program run to its end (at most `seconds`), end: stop it now. The session is over after both.
 */
export async function finishSession(session: Session, how: 'go' | 'end', seconds: number) {
  let lines: AnswerLine[] = [];
  if (!session.helperEnded && session.helper) {
    session.released = how === 'go';
    lines = await order(session, how === 'go' ? 'GO' : 'END');
  }
  const until = Date.now() + seconds * 1000;
  while (!session.targetEnded && Date.now() < until) await sleep(100);
  const stillRunning = !session.targetEnded;
  if (stillRunning) await stopTarget(session);
  const result = resultOf(session);
  await close(session);
  return { lines, stillRunning, ...result };
}

/** When the server stops: end the programs it started (the helpers end themselves when the target is gone) */
export function stopAllSessions() {
  for (const session of sessions.values()) {
    if (!session.targetEnded) session.target.kill();
  }
}
