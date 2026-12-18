# Settings: what the server may do

[All guides](README.md)

The server is used by many people at many sites. It starts with only safe things turned on: the manual, program code tools, and **reading** data dictionaries and records. Whoever installs it decides what more it may do on that machine, and is responsible for that.

## The two files

| File | Where | What it may do |
|---|---|---|
| **Installation file** | Windows: `%APPDATA%\pxplus-mcp\pxplus-mcp.json`; macOS/Linux: `~/.config/pxplus-mcp/pxplus-mcp.json`; or the file named in the environment variable `PXPLUS_MCP_CONFIG` | turn things on and off; for whoever runs the server |
| **Project file** | `.pxplus-mcp.json` in the project folder | only **close**: turn off, lower, narrow; it can never turn something on |

A project can therefore make the server stricter, for everyone who works in it, but never looser. The installation file sits outside the server's folder, so reinstalling keeps it. Neither file is required.

After a change: `/mcp` in Claude Code and reconnect `pxplus`.

## Examples

**A developer's machine, Windows**: change dictionaries (asking each time) and debug:

```json
{
  "dict": { "apply": true },
  "dbg": { "enabled": true, "start": true }
}
```

**A project with production data**: in the project's `.pxplus-mcp.json`, no changes to dictionaries and no debugging, whatever the installation allows:

```json
{
  "dict": { "apply": false },
  "dbg": { "enabled": false }
}
```

**A pipeline or bot** (`claude -p`): changes only in one work folder, logged:

```json
{
  "dict": { "apply": true, "autoFolders": ["~/work/pipeline"], "log": "~/pxplus-dict-changes.log" },
  "profile": "unattended"
}
```

**Hide a tool** you do not want offered:

```json
{
  "disable": ["pxplus_compile"]
}
```

## What can be set

| Setting | Default | What it does |
|---|---|---|
| `pxplusExecutable` | from `.env` | the PxPlus executable (installation file only) |
| `dict.read` | on | reading dictionaries and records |
| `dict.apply` | off* | changing dictionaries and data files; asks you every time |
| `dict.autoFolders` | none | folders where changes may go through without a person |
| `dict.log` | none | a file with one line per change (installation file only) |
| `run.enabled` | off | `pxplus_run` (macOS) |
| `run.maxSeconds` | 120 | longest run, 1 to 120 |
| `dbg.enabled` | off | `pxplus_dbg` (Windows) |
| `dbg.start` | off | debugging a program the server starts |
| `dbg.attach` | off | looking at a program that is already running (risky) |
| `disable` | none | names of tools not to offer |

\* The installer registers the server with `--enable-dict-apply`, which turns `dict.apply` on. The other start flags are `--enable-pxplus-run` and `--enable-pxplus-dbg`. A value in the installation file wins over a flag.

## Profiles

`interactive` (a person works with Claude; the default) or `unattended` (a pipeline, a bot, `claude -p`). Choose it with `--profile unattended` when the server starts, or `"profile"` in the installation file. A `profiles` block can close more for one profile:

```json
{
  "dict": { "apply": true },
  "profiles": { "unattended": { "dict": { "apply": false } } }
}
```

## When a file has a mistake

The server always starts. A file that is not valid JSON, an unknown setting or a wrong value is reported, and the safe side is taken:

- the settings of that section in that file are not used;
- changing, running and debugging stay off while their section has an error.

Ask Claude *"What may the PxPlus server do here, and why?"* to see the problems and which file and setting decides each thing.
