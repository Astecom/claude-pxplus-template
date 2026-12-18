# Guides

Short, practical guides to the PxPlus MCP server: what each part is for, how to turn it on, and what to ask Claude. For every option and detail, see the [reference](../README.md).

You do not call the tools yourself. You ask Claude in your own words, and Claude picks the tool. The guides show what to ask and what happens underneath, so you know what to expect and why something is refused.

| Guide | What it is for | On by default? |
|---|---|---|
| [Installing and checking](install.md) | install the server, tell it where PxPlus is, check that it works | — |
| [The PxPlus manual](docs.md) | look up functions, directives, control properties and error numbers | yes |
| [Program code](code.md) | check syntax, compile, read a compiled program | yes (needs PxPlus) |
| [Data dictionaries and data files](dict.md) | read and check dictionaries, read records, change dictionaries and files | reading: yes; changing: asks you every time |
| [Running and tracing](run.md) | run a program and see where it stopped (macOS sandbox) | no |
| [Debugging](dbg.md) | start a program halted, step through it, look at variables (Windows) | no |
| [Settings](settings.md) | decide what the server may do on your machine and in a project | — |

## Three things to know first

1. **Reading is on, changing and running are off.** The server starts with only safe things turned on. Whoever installs it decides what more it may do there, and is responsible for that ([settings](settings.md)).
2. **Changes to data ask you.** A change to a dictionary or data file is shown to you first, step by step, and only happens after you say yes. Claude cannot say yes for you.
3. **When something is missing or refused, ask Claude: *"What may the PxPlus server do here, and why?"*** It then calls `pxplus_config`, which shows every setting, where it came from, and any mistake in the settings files.
