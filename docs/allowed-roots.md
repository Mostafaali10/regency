# Allowed folders on Windows

The agent uses three roots for the Windows account running Regency, including their subfolders.

| Folder | How the agent locates it |
| --- | --- |
| Desktop | Windows special folder `Desktop` |
| Documents | Windows special folder `MyDocuments` |
| Downloads | `Downloads` under the Windows `UserProfile` folder |

Desktop and Documents follow Windows folder redirection. Downloads uses the literal subfolder name. Empty paths are skipped and duplicate paths count once.

- `fs_read` reads files inside these roots.
- `fs_write` creates, overwrites or appends files inside the same roots. The agent checks the destination and its parent.
- `run_command` requires an existing working directory inside these roots. **This limits only the working directory.** The executable and the files the program accesses can be elsewhere, subject to the Windows account's permissions.

[Program.cs](../apps/agent/src/Regency.Agent/Program.cs) builds the `roots` array. [FsTools.cs](../apps/agent/src/Regency.Agent.Core/Tools/FsTools.cs) checks resolved paths and rejects reparse points. [ExecTools.cs](../apps/agent/src/Regency.Agent.Core/Tools/ExecTools.cs) checks the working directory.

To change the list, edit `roots` in the agent source, rebuild the Windows agent, install the updated build on the PC and restart it. Choose specific folders. Dashboard grants control which tools a client may use and cannot add folders.
