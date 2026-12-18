# Program code

[All guides](README.md)

Tools that work on PxPlus program files with your own PxPlus installation. They need the PxPlus executable ([installing](install.md)); they are always on.

## What to ask

- *"Check the syntax of `src/ordverw.txt`."* (Claude also does this by itself after it changes a program.)
- *"Compile `src/ordverw.txt` to `lib/ordverw`."*
- *"Show me `lib/ordverw.pvc` as source, from line 200."*

## What happens underneath

| Tool | What it does |
|---|---|
| `pxplus_syntax_check` | checks a program file and gives each error with its line, column and message |
| `pxplus_compile` | compiles a source file to a program file |
| `pxplus_lst` | shows a compiled (tokenised, binary) program or class as text, with `pxplus -lst`; optionally from a line on |
| `pxplus_get_executable_path` | the PxPlus executable the server uses, so Claude can run PxPlus itself |

## Good to know

- Compiled PxPlus programs are binary: Claude cannot read them as text. It uses `pxplus_lst` for that.
- A password-protected program cannot be listed.
- `pxplus_compile` writes the output file you name: say where it should go, and do not name a file you still need.
- To run a program, see [running and tracing](run.md) and [debugging](dbg.md).
