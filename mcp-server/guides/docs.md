# The PxPlus manual

[All guides](README.md)

The server carries the PxPlus manual (from https://manual.pvxplus.com), up to PxPlus 2026 (23.00), including 2025 Update 1 (22.10). Claude looks things up there instead of guessing. No PxPlus installation is needed, and it is always on.

## What to ask

- *"How does the `TBL()` function work? Show me the format and an example."*
- *"Which properties does a GRID have for cell colours?"*
- *"Does PxPlus 2025 have `CornerRadius$` on a button?"*
- *"What does Error #121 mean?"*
- *"Read the whole page about MULTI_LINE, the part OPT= Settings."*

## What happens underneath

| Tool | What it does |
|---|---|
| `pxplus_search_docs` | finds pages by words or by name (`DTE`, `SETERR`, `'XT' parameter`); a name comes first |
| `pxplus_get_doc` | reads one page in full, or one section of it; a long page comes in parts |
| `pxplus_list_docs` | lists the pages in a folder (`directives/`, `control_object_properties/`) or with a word in their title |
| `pxplus_control_properties` | the properties of one control as a table, with the version each came in; with a version it says per property: yes, no, partly or unknown |
| `pxplus_error` | the message of an error number and its possible causes |

## Good to know

- Versions: since PxPlus 2016 a year and a version number go together (2025 = 22.00, 2026 = 23.00). You can say either.
- *"Unknown"* for a property means the manual does not say when it came; it does not mean it is missing.
- The manual is the one of the newest version. An older installation may lack things it describes: ask with your version.
