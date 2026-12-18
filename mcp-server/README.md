# PxPlus MCP Server

A Model Context Protocol (MCP) server for PxPlus development with Claude Code CLI.

## Installation

1. **Install dependencies:**
```bash
cd mcp-server
npm install
```

2. **Build the server:**
```bash
npm run build
```

## Usage with Claude Code CLI

Add the MCP server to Claude Code using the `claude mcp add` command:

### Windows

```bash
claude mcp add --transport stdio pxplus -- node "C:\Users\YourUsername\path\to\mcp-server\dist\index.js"
```

### Linux/WSL/macOS

```bash
claude mcp add --transport stdio pxplus -- node /absolute/path/to/mcp-server/dist/index.js
```

**Important:** Replace the path with the absolute path to your `dist/index.js` file.

## Verify Installation

List configured MCP servers:

```bash
claude mcp list
```

You should see `pxplus` in the list.

## Reading the documentation

- `pxplus_search_docs` finds pages by keywords or by name and gives snippets (or a cut-off part of the page).
- `pxplus_get_doc` reads one page in full: by path (`directives/multi_line.md`), link (`../control_object_properties/multiline_properties.md`), file name (`multi_line`) or name (`MULTI_LINE`). Optionally one section (`"section": "OPT= Settings"`); a long page comes in parts (`nextOffset`). It lists the page's sections and the pages it links to.
- `pxplus_list_docs` lists the pages in a folder (`control_object_properties/`) or with a word in their path or title; without a filter, the folders.
- `pxplus_control_properties` lists the properties of one control (`MULTI_LINE`, `GRID`, ...) as a table with the version notes; with `"version": "22.00"` it says per property whether that version has it (yes, no, partly, unknown).
- `pxplus_error` gives the message and possible reasons of an error number (`20` = Syntax error).

`pxplus_get_doc` and `pxplus_control_properties` read the version notes of the documentation ("added in PxPlus 2020"). Since PxPlus 2016 a year and a version number go together: 2025 = 22.00, 2026 = 23.00.

## Updating the documentation

`docs/` comes from the online manual (https://manual.pvxplus.com/PXPLUS/). For a new PxPlus version, fetch its release notes and the pages they link to, then rebuild the index:

```bash
python3 -m venv /tmp/docs-venv && /tmp/docs-venv/bin/pip install html2text
/tmp/docs-venv/bin/python scripts/fetchDocs.py pxplus/vers2300.htm https://home.pvxplus.com/release-info.htm
npm run build-docs-index && npm run check-docs-search
```

The release info page (what is new per release, including the updates such as 22.10) links to more manual pages than the release notes; the script reads it for those links only.

The docs go up to PxPlus 2026 (23.00), including 2025 Update 1 (22.10). Example credentials in the manual (such as a Twilio account SID and auth token) are replaced by placeholders, because GitHub's push protection refuses them.

## Data dictionary and data files

Through the PxPlus `*dict` objects, as Data Dictionary Maintenance does (the PxPlus side is `pxplus/dict.pxprg`, which writes its answer into a file, so a windowed PxPlus works too). Requires `PXPLUS_EXECUTABLE_PATH`.

- `pxplus_dict_read`: the tables of a `providex.ddf` folder (group, physical file, embedded IO program, records), or one table: columns, indexes, IOList, the keys per segment (field, offset, length, options such as `D` or `+`) with separator and record size for both the dictionary and the file, and whether the file matches the dictionary.
- `pxplus_dict_check`: every table at once: file missing, does not open (an embedded IO program not found: Error #121), fields, keys, separator or record size that differ from the dictionary, no primary key. Read-only. Keys, separator and record size are compared the way AdjustTable does it (`*dict/dd_updt`): the key the dictionary gives the file (`*dict/keys`) against the key of the file (`**key.inf`).
- `pxplus_dict_embedded`: the definition inside a data file itself.
- `pxplus_read_records`: records of a table or a file, read-only (`OPEN INPUT`), from a key, on a key number, in parts (`nextKey`).
- `pxplus_dict_apply` (off by default, see below): a list of operations: create a dictionary, add/update/rename/drop tables, columns and indexes, and create, convert (`adjust_file`), re-describe (`load_definition`) or delete the physical file. `dryRun` checks without changing anything.

Safety, because these are data files:

- `pxplus_dict_apply` first checks the whole plan (as `dryRun` does) and then asks the person in Claude Code to agree, in a form (MCP elicitation) that lists every step and the records involved. Only after "yes" does anything change. The model cannot agree for the person;
- without a person (an automatic process, `claude -p`: the client cancels the question) it changes only dictionaries in the folders that whoever starts the server allowed in `PXPLUS_DICT_AUTO` (separated like `PATH`: `:` on macOS/Linux, `;` on Windows), and only when every physical file it changes is in that folder too. A relative physical file with `prefix`, `prefixProgram` or `setup` counts as outside, because PREFIX decides where it is;
- `PXPLUS_DICT_LOG`: a file that gets one line per change: what, where and who agreed (the person, or the allowed folder);
- `adjust_file` takes the fields over by name, so a dropped or renamed column loses its data; with records it refuses unless `allowDataLoss: true`. A rename goes with `load_definition`, which keeps the records as they are;
- a file with an embedded IO program (for example a change logger) only opens when that program is found: give `prefixProgram` (or `prefix`, or a `setup` program that is CALLed first). Without it the tools give the error back (Error #121). With `prefix`, relative file names are found and created through it, as in the application.

`pxplus_dict_apply` is offered only when the server starts with `--enable-dict-apply`; the installers register the server with it:

```bash
claude mcp add --transport stdio pxplus -- node /absolute/path/to/mcp-server/dist/index.js --enable-dict-apply
```

`npm run check-dict` runs the whole cycle in a temporary folder.

## Reading a tokenized program

`pxplus_lst` shows a compiled (binary) program or class as text, with `pxplus -lst`, optionally from a line on (`fromLine`, `maxLines`). Requires `PXPLUS_EXECUTABLE_PATH`.

## pxplus_run (off by default)

`pxplus_run` runs a PxPlus program locked in the macOS sandbox and reports its output, or the error number, line and message. It is meant for bots that can't start PxPlus themselves (a BotOffice local app), so the server offers it only when started with `--enable-pxplus-run`:

```bash
node /absolute/path/to/mcp-server/dist/index.js --enable-pxplus-run
```

macOS only; Claude Code runs PxPlus itself, as the instructions describe. `run.enabled` in the installation file does the same as the flag (see below).

### Tracing a run

With `trace` (`{}` for the defaults) the run is traced with `SETTRACE`, and the answer gets a `trace` with:

- `lastStatement`: the last statement of the program and of what it CALLed, which shows where it stopped. This also works when the program QUITs or runs into the time limit, because the trace file is written line by line.
- `perProgram`: the number of statements traced per program.
- `tail`: the last lines of the trace.
- `lines` and `bytes`.
- `incomplete`: set when the program ended the trace itself (`ENDTRACE`, `BEGIN *`, a `SETTRACE` of its own, or a `CLOSE` of the channel). `lastStatement` is then where the trace ends, not where the program stopped.

How the trace is made:

- The runner opens the trace file on a global channel, so a `BEGIN` in the program does not end it.
- `'TT'` 2 is always on: every line carries its program path, and one line is one statement.
- The options:
  - `time`: `'TT'` 1;
  - `depth`: `'TT'` 8;
  - `ifConditions`: `'IT'`;
  - `systemLibrary`: without it, `'+-'` leaves the PxPlus library out.
- Lines of a password-protected program are counted, but they show no statement text.
- A trace shows statements, not values.
- The trace lives in the run's temporary folder and is removed afterwards. `keepTrace` keeps it as a new file in the project folder; an existing file is never overwritten.
- A trace grows by megabytes a second. When it passes `maxTraceMegabytes` (default 20, at most 200), the run is stopped and the answer says so. It may overshoot the limit by a few MB.

`pxplus_trace_read` summarises a trace file in the project folder: the one from `keepTrace`, or one a program or test made itself. It gives the same summary, plus `search`. It only reads, works on every system and is always offered; `disable` can turn it off.

## pxplus_dbg (off by default, Windows)

`pxplus_dbg` lets Claude debug a PxPlus program for you: start it, walk through it statement by statement, look at variables, the stack and the open files, and let it run to its end. It uses the same `TSK(*...)` calls as the DBG console command (`*cmd/system/dbg`), but without a window: every answer is text.

### Getting started

1. **Turn it on** in the installation file, `%APPDATA%\pxplus-mcp\pxplus-mcp.json` (create it if it does not exist):

   ```json
   {
     "dbg": { "enabled": true, "start": true }
   }
   ```

   `enabled` offers the tool, `start` lets it start a program. Add `"attach": true` only if you also want it to look at programs that are already running (read [why that is risky](#a-process-the-server-did-not-start-setting-dbgattach) first).
2. **Restart the server**: in Claude Code, `/mcp` and reconnect `pxplus`. `pxplus_config` shows whether the settings were picked up.
3. **Ask Claude in your own words**, from the project folder the program is in. For example:
   - *"Debug `src/ordverw.pxprg` with argument 1000: stop at the start, step to the first READ and show me `KLANT$` and the stack."*
   - *"Step through the GOSUB CALC_TOTAL and tell me where `TOTAAL` goes wrong."*
   - *"Show the 10 statements around where it is now, then let it run to the end and tell me how it ended."*

What happens underneath, in one session (the answers are shortened):

| Claude calls | The answer |
|---|---|
| `{ "op": "start", "program": "src/ordverw.pxprg", "arguments": ["1000"] }` | `session: "dbg1"`, halted at statement 1 of `ordverw.pxprg` |
| `{ "op": "step", "session": "dbg1", "count": 5 }` | `steps: 5`, now at statement 12 |
| `{ "op": "print", "session": "dbg1", "variable": "KLANT$" }` | `value: "Jansen BV"` |
| `{ "op": "list", "session": "dbg1" }` | statements 7 to 17 |
| `{ "op": "out", "session": "dbg1" }` | back after the GOSUB, at statement 31 |
| `{ "op": "go", "session": "dbg1" }` | `ended: "the program ended normally"` (or the error number, line and message) |

Good to know:

- The program must be in the project folder (the folder Claude Code runs in). It runs as you, outside any sandbox, without a window: a program that waits for keyboard input or a screen will not get it.
- One program at a time. `end` stops it; a session nobody uses for 10 minutes stops by itself.
- `print` takes one plain variable (`X$`, `%G$`, `REC.FIELD$`, `A[3]`), of the program it is in at that moment: a CALLed program has its own variables.
- There are no breakpoints: you get somewhere with `step` (up to 50 statements at a time) and `out`.
- Windows only.

**Why it works this way (measured on Windows, PxPlus 2026).** A TSK request that a process serves while it *runs* can destroy the value of a multi-line function that is being returned: the program then gets Error #26, or carries on with a wrong value. A program that did nothing but call a `DEF FN` in a loop was hit in 5 of 5 runs after only 1 to 6 looks (connect, `where`, disconnect), and in 0 of 3 runs (32 million calls) without looking. A halt right after a function's `RETURN` does the same. So `pxplus_dbg` debugs a program **it starts itself**, and only ever asks something of it while it stands still.

### A program the server starts (setting `dbg.start`)

`start` runs a program from the project folder behind a short lead program and returns a `session`, halted before the program's first statement. A helper that stays alive between calls connects while the lead waits (no function is returning there), halts it, and steps into the program. Nothing is ever executed in the program (`*EXECUTE` is not used): the lead is released by a file.

| op | What it does | TSK call |
|---|---|---|
| `start` (program, arguments) | start it halted; returns `session` | `*OPEN`, `*STOP`, `*PROCEED` |
| `where` | statement and program | `*WHERE` |
| `stack` | the CALL/GOSUB/FOR/WHILE/DEF stack | `*CALL LIST` |
| `files` | the open files | `*FILE LIST` |
| `list` (from, to) | statements around the current one; a protected program shows none | `*RETURN:"LST(PGM(n))"` |
| `print` (variable) | one plain variable of the program it is in now | `*RETURN:"STR(var)"` |
| `step` (count) | 1 to 50 statements, one at a time | `*PROCEED` |
| `out` | run on until the GOSUB it is in has returned (also from a FOR/WHILE inside it) | `*PROCEED:"<"` |
| `go` (timeoutSeconds) | let it run to its end and report how it ended | `*CLOSE` |
| `end` | stop it | `*QUIT` |

- **A step on a `RETURN` keeps the value.** Inside a `DEF`, or at the top of a called program or method, a step on a statement with `RETURN` or `EXIT` goes on to the end of the calling statement (`*PROCEED:"3"`); the answer says so. Measured: number and string functions come back right; a single empty step there gives Error #26.
- **`out` is refused** inside a function and at the top of a called program or method, for the same reason. Over a GOSUB that called a function 20000 times it gave the right total.
- **One program at a time.** A session ends itself after 600 seconds without a request; the program is then stopped. When the server stops, it stops the programs it started.
- **`go`** waits at most `timeoutSeconds` (default 30, at most `run.maxSeconds`); a program still running after that is stopped.
- The program runs **outside any sandbox**, with the rights of whoever runs the server.

### A process the server did not start (setting `dbg.attach`)

`where`, `stack`, `files`, `list` and `print` also take a `pid` (from `tasks`) instead of a session, but only with the setting `dbg.attach` **and** `acceptRisk: true` in the call, and every answer carries the warning above. Each call starts a small helper that connects, looks and disconnects. Such a process is never halted, stepped or stopped. Use it only on a process whose results do not matter.

`tasks` lists the PxPlus processes (pid, user, command) and touches none of them.

### Other rules and answers

- **Only plain variables in `print`**: `X$`, `%G$`, `REC.FIELD$` or `A[3]`. A function, an `FN`, an object property or an expression is refused, because evaluating it would run code inside the program.
- **Error #12** when connecting: there is no such PxPlus process. **Error #86**: it ended. **Error #0**: it is busy (a long `WAIT`, an `INVOKE WAIT` or a spawn).

It works on Windows only. On macOS, `TSK(*PROCESS LIST)` is empty and `TSK(*OPEN)` gives Error #15 (measured with PxPlus 2023); Linux is not tested.

The tool is off by default: turn it on with the start flag `--enable-pxplus-dbg` or `dbg.enabled` in the installation file; that alone gives `tasks`. `dbg.start` and `dbg.attach` are separate and can only be turned on in the installation file. Whoever turns them on decides that the AI may run programs, or look into running processes, on that machine.

`npm run check-dbg` tests it. On every system: which variables `print` accepts, that the one-off helper sends only read calls, and that the session helper never executes anything. On Windows it starts a program of its own and steps through it (into and over function returns, out of a GOSUB full of function calls, into a CALLed program), checks the values and the end result, stops a second one with `end`, and looks at a running process with `pid` (refused without `acceptRisk`), which must end unchanged.

## What the server may do: settings

The server is used by many people at many sites. It starts with only safe defaults turned on, and **whoever installs and configures it decides what more it may do at their site, and is responsible for that.** Without any settings file it behaves as described above.

### The two files

| File | Where | Who |
|---|---|---|
| Installation file | `~/.config/pxplus-mcp/pxplus-mcp.json` (macOS, Linux; `$XDG_CONFIG_HOME` when set), `%APPDATA%\pxplus-mcp\pxplus-mcp.json` (Windows), or the file named in `PXPLUS_MCP_CONFIG` | whoever runs the server; it may turn things on |
| Project file | `.pxplus-mcp.json` in the folder the server runs in (the project) | the project; it may only **close**: turn off, lower, narrow |

The installation file lives outside `~/.pxplus-claude`, so a new install keeps it. Both files are read when the server starts; after a change, restart it (Claude Code: `/mcp`, reconnect). `pxplus_config` shows what is in force, where each value came from, and every problem found in the files.

### Settings

```json
{
  "pxplusExecutable": "/usr/local/pvx/pxplus",
  "profile": "interactive",
  "dict": {
    "read": true,
    "apply": true,
    "autoFolders": ["~/work/pipeline"],
    "log": "~/pxplus-dict-changes.log"
  },
  "run": {
    "enabled": false,
    "maxSeconds": 60
  },
  "dbg": {
    "enabled": true,
    "start": true,
    "attach": false
  },
  "disable": ["pxplus_compile"],
  "profiles": {
    "unattended": { "dict": { "apply": false } }
  }
}
```

| Setting | Default | Meaning | In the project file |
|---|---|---|---|
| `pxplusExecutable` | `PXPLUS_EXECUTABLE_PATH` | the PxPlus executable | not allowed |
| `dict.read` | `true` | offer `pxplus_dict_read`, `_check`, `_embedded`, `pxplus_read_records` | only `false` |
| `dict.apply` | `--enable-dict-apply` | offer `pxplus_dict_apply` (it still asks the person) | only `false` |
| `dict.autoFolders` | `PXPLUS_DICT_AUTO` | folders where a change needs no person (added to `PXPLUS_DICT_AUTO`); relative to the file's folder | only folders inside these |
| `dict.log` | `PXPLUS_DICT_LOG` | log of every dictionary change | not allowed |
| `run.enabled` | `--enable-pxplus-run` | offer `pxplus_run` | only `false` |
| `run.maxSeconds` | `120` | longest run (1-120) | only lower |
| `dbg.enabled` | `--enable-pxplus-dbg` | offer `pxplus_dbg` (Windows) | only `false` |
| `dbg.start` | `false` | `pxplus_dbg` may start a program and debug it (outside any sandbox) | only `false` |
| `dbg.attach` | `false` | `pxplus_dbg` may look at a process it did not start (with `acceptRisk`; can corrupt it) | only `false` |
| `disable` | `[]` | names of tools not to offer (not `pxplus_config`) | adds to the list |

A value in the installation file wins over the start flag or environment variable it replaces; the flags and variables keep working as before.

### Profiles

`interactive` (a person works with the AI) or `unattended` (a pipeline, a bot, `claude -p`). Choose it with `--profile unattended` when starting the server, or `profile` in the installation file; default `interactive`. A `profiles` block in either file applies on top for that profile and may only close. Independent of the profile, `pxplus_dict_apply` still asks a person for each change outside `dict.autoFolders`.

### Mistakes in a file

The server always starts. A file that is not valid JSON, a setting it does not know or a wrong value is reported (stderr and `pxplus_config`), and the safe side is taken: the settings of that section in that file are not used, and `dict.apply`, `run.enabled`, `dbg.enabled`, `dbg.start` and `dbg.attach` are off while their section has an error. Reading stays possible.

`npm run check-settings` checks these rules (no PxPlus needed; it uses only temporary folders).

## Testing

To test the MCP server, we can use the mcp inspector package

```bash
npx @modelcontextprotocol/inspector dist/index.js
```

## Rebuild After Changes

After making changes to the TypeScript source files, rebuild:

```bash
npm run build
```

Claude Code will automatically use the updated version.
