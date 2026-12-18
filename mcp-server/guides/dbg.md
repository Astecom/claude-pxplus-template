# Debugging

[All guides](README.md)

`pxplus_dbg` lets Claude debug a PxPlus program for you:

- start it;
- walk through it statement by statement;
- look at variables, the stack and the open files;
- let it run to its end.

It uses the same `TSK(*...)` calls as the DBG console command, without a window: every answer is text. **Windows only.**

## Turn it on

In the installation file, `%APPDATA%\pxplus-mcp\pxplus-mcp.json` (create it if it does not exist):

```json
{
  "dbg": { "enabled": true, "start": true }
}
```

- `enabled` offers the tool. With only this, Claude can list the PxPlus processes.
- `start` lets it start a program and debug it.
- `attach` (not in the example) lets it look at a program that is already running. Read [why that is risky](#a-program-that-is-already-running) before you turn it on.

Then reconnect the server (`/mcp` in Claude Code) and ask *"What may the PxPlus server do here?"* to see that it was picked up.

## What to ask

From the project folder the program is in:

- *"Debug `src/ordverw.pxprg` with argument 1000: stop at the start, step to the first READ and show me `KLANT$` and the stack."*
- *"Step through the GOSUB CALC_TOTAL and tell me where `TOTAAL` goes wrong."*
- *"Show the 10 statements around where it is now."*
- *"Let it run to the end and tell me how it ended."*
- *"Stop it."*

## What happens underneath

One session, with the answers shortened:

| Claude calls | The answer |
|---|---|
| `{ "op": "start", "program": "src/ordverw.pxprg", "arguments": ["1000"] }` | `session: "dbg1"`, halted at statement 1 of `ordverw.pxprg` |
| `{ "op": "step", "session": "dbg1", "count": 5 }` | `steps: 5`, now at statement 12 |
| `{ "op": "print", "session": "dbg1", "variable": "KLANT$" }` | `value: "Jansen BV"` |
| `{ "op": "list", "session": "dbg1" }` | statements 7 to 17 |
| `{ "op": "stack", "session": "dbg1" }` | the programs, GOSUBs, loops and functions it is in |
| `{ "op": "out", "session": "dbg1" }` | back after the GOSUB, at statement 31 |
| `{ "op": "go", "session": "dbg1" }` | `ended: "the program ended normally"`, or the error number, line and message |

| op | What it does |
|---|---|
| `start` | start the program halted before its first statement |
| `step` | 1 to 50 statements |
| `out` | run on until the GOSUB it is in has returned (also from a FOR or WHILE inside it) |
| `where`, `stack`, `files`, `list`, `print` | where it is, the stack, the open files, the statements around it, one variable |
| `go` | let it run to its end (at most 30 seconds by default) and say how it ended |
| `end` | stop it now |

## Good to know

- **The program** must be in the project folder. It runs as you, outside any sandbox and without a window: a program that waits for the keyboard or a screen will not get it.
- **One program at a time.** A session nobody uses for 10 minutes stops by itself, and so does the program.
- **`print`** takes one plain variable: `X$`, `%G$`, `REC.FIELD$` or `A[3]`. It reads the program it is in at that moment, and a CALLed program has its own variables. Functions and expressions are refused, because they would run code inside the program. A variable that does not exist reads as 0 or "".
- **No breakpoints.** You get somewhere with `step` and `out`.
- **Functions are safe to step through.** A step on the `RETURN` of a function goes on to the end of the statement that called it, so the value it returns is kept; the answer says so. `out` is refused inside a function, for the same reason.
- **Protected programs.** A password-protected program shows no source with `list`.

## Why it starts the program itself

Measured on Windows with PxPlus 2026: asking something of a program *while it runs* can destroy the value a function is returning at that moment.

- The test program called a function in a loop. It got Error #26 in 5 of 5 runs, after only 1 to 6 looks.
- Without looking: 0 errors in 32 million calls.
- In a real program the result can also be a silently wrong value.

So `pxplus_dbg` starts the program itself, halted, and only asks something while the program stands still.

## A program that is already running

With the setting `"attach": true`, `where`, `stack`, `files`, `list` and `print` also work on a running process. Claude finds it with *"Which PxPlus processes are running?"*. Each such call must also carry `acceptRisk: true`, and every answer repeats the warning above.

Such a process is never halted, stepped or stopped. **Use it only on a process whose results do not matter**, never on one that is processing real data.
