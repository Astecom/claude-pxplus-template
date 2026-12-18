# Installing and checking

[All guides](README.md)

## Install

Run the installer from the folder of the project you want to use it in. It needs Node.js 18 or later, npm, curl and the Claude CLI.

macOS, Linux, WSL:

```bash
bash -c "$(curl -sSL https://raw.githubusercontent.com/Astecom/claude-pxplus-template/master/install.sh)"
```

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/Astecom/claude-pxplus-template/master/install.ps1 | iex
```

The installer:

- puts the server in `~/.pxplus-claude/mcp-server` (shared by all your projects);
- adds PxPlus guidance to the project's `CLAUDE.md` and `instructions-and-rules.md` (existing text is kept);
- registers the server with Claude Code under the name `pxplus`;
- asks for the path of your PxPlus executable.

Run the same command again to update.

## Tell it where PxPlus is

The manual works without PxPlus. Checking syntax, compiling, data dictionaries, running and debugging need the PxPlus executable. Give its path when the installer asks, or later in one of these places:

- `~/.pxplus-claude/mcp-server/.env`: a line `PXPLUS_EXECUTABLE_PATH=/path/to/pxplus` (Windows: `PXPLUS_EXECUTABLE_PATH=C:\PVX Plus Technologies\PxPlus-64 2026\pxplus.exe`);
- or `pxplusExecutable` in the installation file ([settings](settings.md)).

## Check that it works

1. Start Claude Code in the project folder and type `/mcp`: `pxplus` should be listed as connected.
2. Ask Claude: *"What may the PxPlus server do here?"* The answer (from `pxplus_config`) lists the tools it offers, the PxPlus executable it uses, and any problem in the settings.
3. Ask something small: *"Look up SETERR in the PxPlus manual"*, or *"Check the syntax of `src/test.pxprg`"*.

## After changing a setting

The settings files are read when the server starts. After a change: `/mcp` in Claude Code and reconnect `pxplus` (or restart Claude Code).

## Something does not work

| What you see | What to do |
|---|---|
| `pxplus` is not in `/mcp` | run the installer again from the project folder |
| *"PxPlus is not configured"* | set `PXPLUS_EXECUTABLE_PATH` (above) and reconnect |
| a tool is missing | ask *"What may the PxPlus server do here?"*: it says which setting keeps it off |
| a tool refuses something | the answer says why; often a setting, sometimes a safety rule of that tool (see its guide) |
