# Data dictionaries and data files

[All guides](README.md)

Claude can read a PxPlus data dictionary (`providex.ddf` / `.dde`), check it against its data files, read records, and change dictionaries and files. It works through the PxPlus `*dict` objects, as Data Dictionary Maintenance does, with your own PxPlus installation. Tested on macOS and Windows.

## Turn it on

- **Reading** is on by default (setting `dict.read`).
- **Changing** (`pxplus_dict_apply`) is on when the server is registered with `--enable-dict-apply`, as the installer does, or with `dict.apply` in the installation file ([settings](settings.md)). Even then, **every change asks you first**.

## What to ask

- *"Which tables are in the dictionary in `data/`? How many records has each?"*
- *"Check the dictionary in `data/` against its files."*
- *"Show the columns and keys of table KLANT."*
- *"Show the first 10 records of KLANT from key 1000."*
- *"What definition is embedded in the file `data/ORDHDR`?"*
- *"Add a column EMAIL$ (40 characters) to KLANT and convert the file."*
- *"Rename column TEL$ to TELEFOON$ in KLANT."*

## What happens underneath

| Tool | What it does | Changes something? |
|---|---|---|
| `pxplus_dict_read` | all tables (group, physical file, records), or one table: columns, indexes, IOList, keys per segment, separator and record size, of the dictionary and of the file | no |
| `pxplus_dict_check` | every table at once: file missing, does not open, fields, keys, separator or record size that differ from the dictionary, no primary key | no |
| `pxplus_dict_embedded` | the definition inside a data file itself, without a dictionary | no |
| `pxplus_read_records` | records of a table or file (`OPEN INPUT`), from a key, on a key number, in parts | no |
| `pxplus_dict_apply` | create a dictionary; add, change, rename or drop tables, columns and indexes; create, convert (`adjust_file`), re-describe (`load_definition`) or delete the physical file | yes, after you agree |

Keys, separator and record size are compared the way AdjustTable does it, so a finding of `pxplus_dict_check` is what AdjustTable would change.

## How a change goes

1. Claude makes a plan: a list of operations.
2. The server checks the whole plan first, on a copy, and changes nothing yet (Claude can also ask for only this, with `dryRun`).
3. Claude Code shows you a form with every step and the number of records involved.
4. Only after **yes** does anything change. Claude cannot answer the form for you.

Safety rules:

- `adjust_file` takes the fields over by name, so a dropped or renamed column loses its data. With records in the file it refuses, unless you explicitly allow data loss. A rename goes with `load_definition`, which keeps the records as they are.
- A dropped table loses its definition; the file stays.
- Without a person (a pipeline, `claude -p`), nobody can answer the form, so nothing changes, except dictionaries in folders the installer allowed (`dict.autoFolders`, or `PXPLUS_DICT_AUTO`). `dict.log` / `PXPLUS_DICT_LOG` writes one line per change: what, where, and who agreed.

## Good to know

- **Embedded IO programs.** A file with an embedded IO program (a change logger, for example) only opens when that program is found. Tell Claude where it is (*"the IO programs are in `lib/`"*): it passes `prefixProgram`, `prefix`, or a `setup` program of your project that sets PREFIX. Otherwise you get Error #121.
- **PREFIX.** With `prefix`, relative file names, also of physical files, are found and created through it, as in the application.
- **Character set.** Data is read as latin1 unless you say it is UTF-8.
- Reading uses `OPEN INPUT`: it does not lock or change the file.
