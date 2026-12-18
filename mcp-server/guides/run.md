# Running and tracing

[All guides](README.md)

`pxplus_run` runs a PxPlus program and gives back what it printed, or the error number, line and message it stopped on. With a trace (`SETTRACE`) it also says where the program was when it stopped and which statements ran. `pxplus_trace_read` summarises a trace file you already have.

`pxplus_run` is meant for bots and pipelines that cannot start PxPlus themselves. In Claude Code, Claude usually runs PxPlus directly, as the project instructions describe.

## Turn it on

`pxplus_run` is off by default and works **on macOS only**: it locks the program in the macOS sandbox. Turn it on with the start flag `--enable-pxplus-run` or `"run": { "enabled": true }` in the installation file ([settings](settings.md)). `run.maxSeconds` limits how long a run may take (at most 120 seconds).

`pxplus_trace_read` only reads a file, works everywhere and is always on.

## What to ask

- *"Run `tests/dates.txt` with arguments 2026 12 and tell me what it prints."*
- *"Run `src/ordverw.txt` with a trace and tell me where it stops."*
- *"Run it again with a trace of only the programs in `src/`, with the IF conditions, and keep the trace as `trace/ordverw.trc`."*
- *"Summarise `trace/ordverw.trc`: where does it end, and which lines contain KLANT?"*

## What a run may do

The sandbox lets the program:

- read the PxPlus installation and the project folder;
- write only in the project folder (and its own temporary folder);

and keeps it from:

- reading the rest of your home folder, other disks or shared folders;
- using the network;
- starting other programs (`INVOKE`, shell);
- reading the keyboard: `INPUT` gets an end of file instead of waiting.

The program is CALLed, so `END` returns normally. A run that takes longer than its time limit is stopped.

## The trace

With a trace the answer has:

- `lastStatement`: the last statement of the program and of what it CALLed: where it was when it stopped. This works too when it QUITs or hits the time limit.
- `perProgram`: how many statements ran per program.
- `tail`: the last lines of the trace.
- `incomplete`: set when the program ended the trace itself (`ENDTRACE`, `BEGIN *`, its own `SETTRACE`).

Options you can ask for: the PxPlus library too (NOMADS, `*obj`; left out by default), the IF conditions and their results, a time on each line, the call depth, only the lines of some programs, and keeping the trace as a file in the project folder (an existing file is never overwritten).

## Good to know

- A trace shows **statements, not values**. For values, see [debugging](dbg.md) (Windows).
- A trace grows by megabytes a second. Above 20 MB (you can raise it to 200 MB) the run is stopped and the answer says so: trace a shorter run or a smaller part.
- Lines of a password-protected program are counted, but show no text.
