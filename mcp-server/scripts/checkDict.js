#!/usr/bin/env node

/**
 * Check the data dictionary tools on a new dictionary in a temporary folder
 *
 * Run after npm run build, with PxPlus configured (.env or PXPLUS_EXECUTABLE_PATH): npm run check-dict
 * It creates a dictionary, a table with columns and an index, the file, writes records (with PxPlus), changes the
 * definition, brings the file in line and removes it all again. Nothing outside the temporary folder is touched.
 */

import { execFileSync } from 'child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, readFileSync, statSync, readdirSync } from 'fs';
import { createHash } from 'crypto';
import { tmpdir } from 'os';
import { join } from 'path';
import { config } from '../dist/utils/config.js';
import { dictReadTool, dictCheckTool, dictEmbeddedTool, dictApplyTool, readRecordsTool } from '../dist/tools/dictTools.js';

if (!config.pxplusExecutablePath) {
  console.log('PxPlus is not configured (PXPLUS_EXECUTABLE_PATH); dictionary checks skipped');
  process.exit(0);
}

let failed = 0;
const check = (ok, text) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`);
};

const dir = mkdtempSync(join(tmpdir(), 'pxplus-dict-check-'));
const io = join(dir, 'prog');
// Most steps run as an automatic process allowed in the temporary folder; some ask a (pretend) person
process.env.PXPLUS_DICT_AUTO = dir;
process.env.PXPLUS_DICT_LOG = join(dir, 'changes.log');
const apply = (operations, extra = {}, context) => dictApplyTool.handler({ dir, operations, ...extra }, context);
const person = (action, agree) => ({ elicit: async message => { person.asked = message; return { action, content: agree === undefined ? undefined : { agree } }; } });
const pxplus = code => {
  const file = join(dir, 'write.pxprg');
  writeFileSync(file, code.join('\n') + '\n');
  execFileSync(config.pxplusExecutablePath, [file], { stdio: ['ignore', 'ignore', 'ignore'] });
};

try {
  const dry = await apply([{ op: 'create_dictionary' }], { dryRun: true });
  check(dry.success && !existsSync(join(dir, 'providex.ddf')), 'dryRun changes nothing');

  const made = await apply([
    { op: 'create_dictionary' },
    {
      op: 'add_table', table: 'Klant', group: 'Check', description: 'Klanten', physicalFile: join(dir, 'klant'),
      columns: [
        { name: 'Nummer', type: 'S', length: 8, description: 'Klantnummer' },
        { name: 'Naam', type: 'S', length: 30 },
        { name: 'Saldo', type: 'N', length: 10, scale: 2 }
      ],
      indexes: [{ name: 'OpNummer', unique: true, segments: [{ column: 'Nummer' }] }],
      createFile: true
    }
  ]);
  check(made.success && existsSync(join(dir, 'klant')), `create dictionary, table, columns, index and file (${made.error || made.data.steps.length + ' steps'})`);

  pxplus([`OPEN (1,IOL=*)"${join(dir, 'klant')}"`, 'FOR i=1 TO 3', 'nummer$="K"+STR(i),naam$="Klant "+STR(i),saldo=i*10', 'WRITE (1)', 'NEXT', 'CLOSE (1)', 'END']);

  const tables = (await dictReadTool.handler({ dir })).data?.tables || [];
  check(tables.length === 1 && tables[0].name === 'Klant' && tables[0].records === 3, 'dict_read lists the table with its 3 records');

  const unknown = await apply([{ op: 'add_column', table: 'Klant', column: { name: 'X', type: 'S', length: 1, colour: 'red' } }]);
  check(!unknown.success && /Unknown column property "colour"/.test(unknown.error), 'an unknown property is refused');
  const typo = await apply([{ op: 'adjust_file', table: 'Klant', allowDataloss: true }], { dryRun: true });
  check(!typo.success && /Unknown key "allowDataloss" in adjust_file/.test(typo.error), 'a dry run refuses an unknown key of an operation');
  const segKey = await apply([{ op: 'add_index', table: 'Klant', index: { name: 'OpAuto', segments: [{ column: 'Nummer', autoIncrement: true }] } }], { dryRun: true });
  check(!segKey.success && /Unknown key "autoIncrement" in an index segment/.test(segKey.error), 'a dry run refuses an unknown key of an index segment');
  const noIo = await apply([{ op: 'update_table', table: 'Klant', set: { ioProgram: '' } }], { dryRun: true });
  check(!noIo.success && /Removing an embedded IO program/.test(noIo.error), 'ioProgram "" is refused with the reason, not silently ignored');
  const clear = await apply([{ op: 'update_column', table: 'Klant', column: 'Naam', set: { description: '' } }], { dryRun: true });
  check(!clear.success && /would not clear it/.test(clear.error), 'an empty value in an update is refused, not silently ignored');

  // A dry run makes its dictionary steps on a copy: it finds what the change would, and the real dictionary stays as it is
  const dictBytes = () => ['providex.ddf', 'providex.dde'].map(name => {
    const file = join(dir, name);
    return existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') + statSync(file).mtimeMs : '-';
  }).join(' ') + ' | ' + readdirSync(dir).sort().join(',');
  const bytesBefore = dictBytes();
  const renameThenUse = await apply([
    { op: 'rename_column', table: 'Klant', column: 'Naam', newName: 'Naam9' },
    { op: 'update_column', table: 'Klant', column: 'Naam9', set: { length: 35 } },
    { op: 'rename_table', table: 'Klant', newName: 'Klant9' },
    { op: 'add_column', table: 'Klant9', column: { name: 'X9', type: 'S', length: 2 } }
  ], { dryRun: true });
  check(renameThenUse.success, `a dry run can use a name an earlier step of the same plan gave (${renameThenUse.error || 'ok'})`);
  const fnName = await apply([{ op: 'add_column', table: 'Klant', column: { name: 'FNPROBE', type: 'S', length: 2 } }], { dryRun: true });
  check(!fnName.success && /cannot start with FN/.test(fnName.error), `a dry run refuses what the change would refuse, with the reason (FN name: ${fnName.error || 'accepted'})`);
  const loseInPlan = await apply([{ op: 'drop_column', table: 'Klant', column: 'Saldo' }, { op: 'adjust_file', table: 'Klant' }], { dryRun: true });
  check(!loseInPlan.success && /lose the data of SALDO/.test(loseInPlan.error), `a dry run already sees that adjust_file would lose data (${loseInPlan.error || 'accepted'})`);
  await dictReadTool.handler({ dir });
  await dictReadTool.handler({ dir, table: 'Klant' });
  await dictCheckTool.handler({ dir });
  check(dictBytes() === bytesBefore, 'dry runs and reads leave providex.ddf and providex.dde untouched (bytes and time) and add or remove no file in the folder');
  const stillKlant = (await dictReadTool.handler({ dir, table: 'Klant' })).data?.columns?.map(c => c.name).join(',');
  check(stillKlant === 'Nummer,Naam,Saldo', `after the dry runs the table is as it was (${stillKlant})`);

  // A person decides when the folder is not allowed
  delete process.env.PXPLUS_DICT_AUTO;
  const plaatsOps = [
    { op: 'add_column', table: 'Klant', column: { name: 'Plaats', type: 'S', length: 20 } },
    { op: 'adjust_file', table: 'Klant' }
  ];
  const plan = await apply(plaatsOps, { dryRun: true });
  check(plan.success && plan.data.steps.length === 2 && plan.data.files.some(f => f.endsWith('klant')), `dryRun gives the plan and the files it changes (${JSON.stringify(plan.data?.files)})`);
  const nobody = await apply(plaatsOps);
  check(!nobody.success && /Nobody could agree/.test(nobody.error), 'without a person and outside PXPLUS_DICT_AUTO nothing changes');
  const cancelled = await apply(plaatsOps, {}, person('cancel'));
  check(!cancelled.success && /Nobody could agree/.test(cancelled.error) && /3 record/.test(person.asked), 'a cancelled question (headless client) changes nothing; the question names the records');
  const declined = await apply(plaatsOps, {}, person('accept', false));
  check(!declined.success && /did not agree/.test(declined.error), 'a person who does not agree: nothing changes');
  const noForm = await apply(plaatsOps, {}, { elicit: async () => { throw new Error('form busy'); } });
  check(!noForm.success && /agreement form could not be shown \(form busy\)/.test(noForm.error), 'a form that cannot be shown is said in plain words');
  const stillThree = (await dictReadTool.handler({ dir, table: 'Klant' })).data?.columns?.length;
  check(stillThree === 3, `after the refusals the table still has 3 columns (${stillThree})`);
  const agreed = await apply(plaatsOps, {}, person('accept', true));
  check(agreed.success && agreed.data.agreedBy === 'person', `a person who agrees: the change is made (${agreed.error || agreed.data.agreedBy})`);
  process.env.PXPLUS_DICT_AUTO = dir;

  // An allowed folder, but a file outside it: a person must agree
  const outside = join(tmpdir(), 'pxplus-dict-outside-' + process.pid);
  const elsewhere = await apply([{ op: 'add_table', table: 'Buiten', physicalFile: outside, columns: [{ name: 'A', type: 'S', length: 2 }], indexes: [{ name: 'OpA', unique: true, segments: [{ column: 'A' }] }], createFile: true }]);
  check(!elsewhere.success && /Nobody could agree/.test(elsewhere.error) && !existsSync(outside), 'a file outside PXPLUS_DICT_AUTO is not made without a person');
  const mismatch = await apply([
    { op: 'add_column', table: 'Klant', column: { name: 'Tijdelijk', type: 'S', length: 2 } },
    { op: 'load_definition', table: 'Klant' }
  ], { dryRun: true });
  check(!mismatch.success && /number of fields must stay the same/.test(mismatch.error), 'load_definition refuses when the fields differ');

  // Rename: adjust_file would lose the data of the old name, load_definition keeps it
  const renamed = await apply([
    { op: 'rename_column', table: 'Klant', column: 'Naam', newName: 'Naam2' },
    { op: 'adjust_file', table: 'Klant' }
  ]);
  check(!renamed.success && /lose the data of NAAM\$/.test(renamed.error), `adjust_file refuses to lose the data of a renamed column (${renamed.error})`);
  const notHalf = (await dictReadTool.handler({ dir, table: 'Klant' })).data?.columns?.map(c => c.name).join(',');
  check(notHalf === 'Nummer,Naam,Saldo,Plaats', `the plan refused it before anything changed: no half-done rename (${notHalf})`);
  const loaded = await apply([
    { op: 'rename_column', table: 'Klant', column: 'Naam', newName: 'Naam2' },
    { op: 'load_definition', table: 'Klant' }
  ]);
  check(loaded.success, `load_definition writes the rename into the file (${loaded.error || loaded.data.steps[0]})`);

  const changed = await apply([
    { op: 'update_column', table: 'Klant', column: 'Naam2', set: { length: 40, description: 'Naam van de klant' } },
    { op: 'add_index', table: 'Klant', index: { name: 'OpNaam', segments: [{ column: 'Naam2' }, { column: 'Nummer', descending: true }] } },
    { op: 'adjust_file', table: 'Klant' }
  ]);
  check(changed.success, `update column, add index and adjust_file (${changed.error || 'done'})`);
  const dropped = await apply([
    { op: 'drop_column', table: 'Klant', column: 'Saldo' },
    { op: 'adjust_file', table: 'Klant' }
  ]);
  check(!dropped.success && /lose the data of SALDO/.test(dropped.error), 'dropping a column with data needs allowDataLoss');
  const saldoStays = (await dictReadTool.handler({ dir, table: 'Klant' })).data?.columns?.some(c => c.name === 'Saldo');
  check(saldoStays, 'the refused drop is not half done: Saldo is still in the dictionary');
  const allowed = await apply([{ op: 'drop_column', table: 'Klant', column: 'Saldo' }, { op: 'adjust_file', table: 'Klant', allowDataLoss: true }]);
  check(allowed.success && allowed.data.steps.some(s => /without the data of SALDO/.test(s)), `with allowDataLoss it goes on and says so (${allowed.error || allowed.data.steps.join('; ')})`);

  const def = (await dictReadTool.handler({ dir, table: 'Klant' })).data || {};
  check(def.columns?.map(c => c.name).join(',') === 'Nummer,Naam2,Plaats' && def.file?.sameAsDictionary === true,
    `the file matches the dictionary after adjust_file (${def.iolist})`);
  check(def.indexes?.find(i => i.name === 'OpNaam')?.segments?.[1]?.descending === true, 'the new index has a descending segment');

  const read = (await readRecordsTool.handler({ dir, table: 'Klant', key: 'K2', max: 1 })).data || {};
  check(read.count === 1 && read.records[0].values['NAAM2$'] === 'Klant 2' && read.nextKey === 'K3',
    `read_records keeps the data through adjust_file and continues with nextKey (${JSON.stringify(read.records?.[0])}, next ${read.nextKey})`);

  const embedded = (await dictEmbeddedTool.handler({ file: join(dir, 'klant') })).data || {};
  check(embedded.iolist === def.iolist, 'dict_embedded reads the definition in the file itself');

  // A file with an embedded IO program opens only when the program is found
  mkdirSync(io);
  writeFileSync(join(io, 'testio'), '! embedded IO for the check\nEXIT\n');
  const withIo = await apply([
    { op: 'add_table', table: 'Log', physicalFile: join(dir, 'log'), ioProgram: 'testio', columns: [{ name: 'Nr', type: 'S', length: 4 }], indexes: [{ name: 'OpNr', unique: true, segments: [{ column: 'Nr' }] }], createFile: true }
  ], { prefixProgram: io + '/' });
  check(withIo.success, `a table with an embedded IO program, created with prefixProgram (${withIo.error || 'done'})`);
  const noPrefix = (await dictReadTool.handler({ dir })).data?.tables?.find(t => t.name === 'Log');
  check(/#121/.test(noPrefix?.openError || ''), `without prefixProgram its file gives the error back (${noPrefix?.openError})`);
  const withPrefix = (await dictReadTool.handler({ dir, prefixProgram: io + '/' })).data?.tables?.find(t => t.name === 'Log');
  check(withPrefix?.records === 0 && !withPrefix.openError, 'with prefixProgram it opens');

  // A physical file given as an expression: evaluated with the globals setup sets
  const pool = join(dir, 'pool');
  mkdirSync(pool);
  const setup = join(dir, 'setup.pxprg');
  writeFileSync(setup, `%POOL$="${pool}${process.platform === 'win32' ? '\\' : '/'}"\nEXIT\n`);
  const exprTable = { op: 'add_table', table: 'Pool', physicalFile: '=%POOL$+"pooldata"', columns: [{ name: 'Code', type: 'S', length: 4 }], indexes: [{ name: 'OpCode', unique: true, segments: [{ column: 'Code' }] }], createFile: true };
  const exprMade = await apply([exprTable], { setup });
  check(exprMade.success && existsSync(join(pool, 'pooldata')), `an expression path with setup: the file is made where it points (${exprMade.error || 'done'})`);
  // Without setup %POOL$ is "": the expression still has a value, the file it names is not there
  const exprNoSetup = (await dictReadTool.handler({ dir })).data?.tables?.find(t => t.name === 'Pool');
  check(exprNoSetup?.physicalFile === '=%POOL$+"pooldata"' && !exprNoSetup.fileExists && exprNoSetup.fullPath === 'pooldata',
    `without setup: the expression and where it then points are shown (${exprNoSetup?.fullPath})`);
  const exprWithSetup = (await dictReadTool.handler({ dir, setup })).data?.tables?.find(t => t.name === 'Pool');
  check(exprWithSetup?.fileExists && exprWithSetup.records === 0 && /pooldata$/.test(exprWithSetup.fullPath || ''),
    `with setup: the file is found where the expression points (${exprWithSetup?.fullPath})`);
  const exprAgain = await apply([{ op: 'create_file', table: 'Pool' }], { setup, dryRun: true });
  check(!exprAgain.success && /pooldata already exists/.test(exprAgain.error), `create_file names the evaluated path when it exists (${exprAgain.error})`);
  // An expression that fails without setup (a substring of an empty global)
  const exprBad = await apply([{ op: 'add_table', table: 'Pool2', physicalFile: '=%POOL$(1,LEN(%POOL$)-1)+"/pool2"', columns: [{ name: 'Code', type: 'S', length: 4 }], indexes: [{ name: 'OpCode', unique: true, segments: [{ column: 'Code' }] }] }], { setup });
  const badRead = (await dictReadTool.handler({ dir })).data?.tables?.find(t => t.name === 'Pool2');
  check(exprBad.success && !badRead?.fileExists && /cannot be evaluated/.test(badRead?.openError || ''),
    `an expression that fails is reported with the reason (${exprBad.error || badRead?.openError})`);
  const exprUnset = await apply([{ op: 'create_file', table: 'Pool2' }], { dryRun: true });
  check(!exprUnset.success && /cannot be evaluated/.test(exprUnset.error) && !/already exists/.test(exprUnset.error),
    `create_file on such an expression says why, not "already exists" (${exprUnset.error})`);
  const removedPool2 = await apply([{ op: 'drop_table', table: 'Pool2' }]);
  check(removedPool2.success, 'drop_table Pool2');

  // The health check: a column only in the dictionary, a file that does not open
  await apply([{ op: 'add_column', table: 'Klant', column: { name: 'Extra', type: 'S', length: 3 } }]);
  // With setup the Pool table (an expression path) is found and healthy
  const health = (await dictCheckTool.handler({ dir, setup })).data || {};
  const klantCheck = health.results?.find(t => t.name === 'Klant');
  const logCheck = health.results?.find(t => t.name === 'Log');
  check(klantCheck?.findings.some(f => /not in the file: EXTRA\$/.test(f)) && logCheck?.findings.some(f => /#121/.test(f)) && health.withFindings === 2,
    `dict_check finds a column not yet in the file and a file that does not open (${JSON.stringify(health.results?.map(t => [t.name, t.findings]))})`);
  const healthy = (await dictCheckTool.handler({ dir, prefixProgram: io + '/' })).data?.results?.find(t => t.name === 'Log');
  check(healthy && healthy.findings.length === 0 && healthy.records === 0, `with prefixProgram the Log table is healthy (${JSON.stringify(healthy?.findings)})`);

  const removed = await apply([
    { op: 'delete_file', table: 'Klant' },
    { op: 'drop_table', table: 'Klant' },
    { op: 'rename_table', table: 'Log', newName: 'Logboek' }
  ], { prefixProgram: io + '/' });
  const after = (await dictReadTool.handler({ dir })).data?.tables || [];
  check(removed.success && !existsSync(join(dir, 'klant')) && after.map(t => t.name).join() === 'Logboek,Pool',
    `delete_file, drop_table and rename_table (${removed.error || after.map(t => t.name).join()})`);

  const primary = await apply([{ op: 'add_table', table: 'Fout', physicalFile: join(dir, 'fout'), columns: [{ name: 'A', type: 'S', length: 2 }], indexes: [{ name: 'OpA', segments: [{ column: 'A' }] }] }]);
  check(!primary.success && /primary key\) must be unique/.test(primary.error), `a non-unique first index is explained (${primary.error})`);

  const addThenUpdate = await apply([
    { op: 'add_table', table: 'Nieuw', physicalFile: join(dir, 'nieuw'), columns: [{ name: 'A', type: 'S', length: 2 }], indexes: [{ name: 'OpA', unique: true, segments: [{ column: 'A' }] }] },
    { op: 'update_table', table: 'Nieuw', set: { description: 'Later gezet' } }
  ]);
  const nieuw = (await dictReadTool.handler({ dir })).data?.tables?.find(t => t.name === 'Nieuw');
  check(addThenUpdate.success && nieuw?.description === 'Later gezet',
    `update_table right after add_table in one change is really made (${addThenUpdate.error || nieuw?.description})`);

  const wrong = await apply([{ op: 'drop_column', table: 'Logboek', column: 'Bestaatniet' }]);
  check(!wrong.success && /no column Bestaatniet/.test(wrong.error), 'an unknown column is reported');
  const log = existsSync(join(dir, 'changes.log')) ? readFileSync(join(dir, 'changes.log'), 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
  check(log.length > 3 && log.some(e => e.agreedBy === 'person') && log.some(e => /^PXPLUS_DICT_AUTO /.test(e.agreedBy)),
    `PXPLUS_DICT_LOG has every change and who agreed (${log.length} lines)`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll dictionary checks passed');
process.exit(failed ? 1 : 0);
