# Security policy

English | [한국어](SECURITY.ko.md)

## Supported versions

Security fixes go into the newest release. Before 1.0, only the latest minor version is supported; update with
`ccrc update`.

| Version | Supported |
|---|---|
| 0.7.x | Yes |
| 0.6 and earlier | No |

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub's private vulnerability reporting: open the repository's
**Security** tab and choose **Report a vulnerability**
(<https://github.com/rjs0429/ccrc/security/advisories/new>). Do not open a public issue for them.

Include what you found, the ccrc version (`ccrc version`), and steps to reproduce. Leave out real tailnet names,
addresses, passwords and API keys. ccrc is a one-person project, so an answer may take some time. Fixes are released
as a patch version with a GitHub security advisory.

## Scope

In scope: the broker, the phone web app, the VS Code wrapper, `install.sh`, `ccrc setup`, `ccrc update` and
`ccrc uninstall`. For example: getting past the device allowlist, the login or its passkey confirmation, an answer
to a request whose Host is a name other than this machine's ("Login" in the README's security model), adding a
`fileRoots` folder, or a folder to Claude Code's `additionalDirectories` through the phone's settings screen, from a
remote device without a recent passkey, or adding one the rules refuse, reading or listing
files the file rule does not open ("Files" in the README's security model) or secret files (also where a link of the
home folder's secrets leads), opening the whole home
folder from a device that may not open a terminal now or, remotely, without a recent passkey, an HTML page in the
file viewer reaching the app's cookie, storage or API, reading outside its own folder (or beyond itself when that
folder is or holds the home folder, or is,
lies in or holds Claude Code's folder or one of ccrc's) or opening a window, getting the phone to approve a request or
a command other than the one its card shows, switching a session to `bypassPermissions` remotely, or another local
user reaching the wrapper socket. A page sending out what it can read in its own folder
(through WebRTC, or a web link it fills in that you tap) is a known limit, described under "HTML pages" in the README.
So is `tailscale serve` set up by hand to pass TCP on to the broker (`--tcp`, `--tls-terminated-tcp`): a client that
sends a loopback Host through it gets in as this machine with the password alone, past the device allowlist and the
passkey ("Device allowlist" in the README's security model). `ccrc setup` and the status screen warn of it.
So is a hard link in a folder the file rule opens: it reads as a file of that folder, wherever its other names are.
Making one takes write access to that folder and the same file system.
So is where a secret's link leads when the README does not name that link (one deeper in a secret folder, or a
project's `.env`, say): the file it leads to reads by its own path.
So is a session folder's own Claude Code settings naming a wide folder in `additionalDirectories` (`/`, say): that
conversation's files tab opens all of it, as the session's Claude Code reads it, but for ccrc's runtime and
temporary-session folders, which open only from a temporary session's own folder there. Putting it there takes write
access to the session's folder, or a repository you cloned.
So is a `.git` under a session's folder that names a git folder elsewhere (a `.git` file, or a git folder's
`commondir`), or a repository's folder swapped for a link between the broker's check and git's read: the Git tab reads
that repository's history as it reads the session's own. Making either takes write access to the session's folder,
which its Claude has.
The recent passkey guards only the phone's settings API: with the same login, a Claude session told to run
`ccrc config set` (or to edit `config.json` or Claude Code's settings) changes `fileRoots` or `additionalDirectories`
without one, as it can change any file you can.

The search index is in scope too ("Files and folders" in the README): the copy of conversation text the broker keeps in
its state folder being readable by another local user, holding a temporary session's text, or keeping a conversation's
text, while the broker runs, more than an hour after its transcript went away or the conversation was hidden.

Terminals are in scope too: using one while `terminal` is off, from a device `allowedDevices` or `terminalDevices`
leaves out, from a window other than the one in use, after the login ended, or from a remote device without a recent
passkey; turning `terminal` on through the phone's API; a terminal's input or output reaching the audit log or another
window; another local user reaching the terminal host's socket; and a terminal's pseudo-terminal (its file descriptor)
held by the broker, a session it starts or another terminal's shell. Not in scope: a program running as you, a Claude
session you let run commands or another terminal's shell among them, reaching every terminal through the host's socket
(reading its screen, typing into it), as it can reach your tmux or VS Code terminals; and, as above, such a session
turning `terminal` on. An allowed device with no passkey of its own confirms by registering one after the password, so
there the password opens terminals. The recent passkey is checked when a window connects to the terminals: a connection
once made attaches to any terminal until it closes. A terminal's output is in scope as untrusted: it running script in
the app (as text, a title, a link or the history view), a link of it opening anything but a web address in a new tab
without an opener or a file the file viewer would show, a program reading the phone's clipboard or writing it without
a tap, and a few bytes of it holding up the terminal host or the app for long. So is pasted text: it ending a bracketed
paste early or passing the terminal a control character other than tab and line breaks.

Editing files is in scope too ("Editing files" in the README's security model): the phone writing a file the file rule
does not open, a temporary session's file, or a file in a place it never writes (secrets, `.git`, ccrc's folders and
service unit, Claude Code's folder and settings files, VS Code's settings), also through a link; writing in the whole
home folder from a device that may not open a terminal now or, remotely, without a recent passkey; a save replacing a
file that no longer holds the bytes the save names, or leaving it half written; and a save's text reaching the audit
log. Known limits, described there: a change made between a save's last check and its rename is lost, a folder moved
in the instant between the broker's last look at it and the rename takes the save along, a save
breaks the file's hard links and leaves a file of yours without the old one's extended attributes, ACLs and setuid,
setgid or sticky bits, links into those places are followed back only from the places named there, a short 8.3 name is
recognised only in its `~` form on a mount the kernel reports as vfat, msdos, NTFS or SMB (cifs, smb3), so an alias
without `~` (vfat `nonumtail`) or a Windows share reached another way (gvfs, a VM's shared folder, sshfs) is not taken
for the name it stands for, and the editor does not follow a session's Claude Code read rules.

Managing files is in scope too ("Managing files" in the README's security model): the phone making, renaming,
deleting or bringing back what the editing rule would not let it write, renaming or deleting a folder that holds such
a place or a secret, a folder files open from or one holding it, `.git` or a repository's folder, a mount point or a
folder holding one, a link named `.git`, `.claude` or `.vscode`, making or moving something where such a link leads, a
rename or a restore replacing something outside the window below, a deletion copying a thing or deleting one it could
not move into the trash, emptying the trash reaching into another file system, the trash or a file's history showing
or bringing back what the place's rule does not open for that device now, the file viewer opening the trash or the
history, git running a repository's hooks, fsmonitor, filters or textconv for a committed version or reaching a
remote, and contents reaching the audit log. Known limits, described there: on a file system without hard links, a
file made under a name between the check and a rename or a restore is replaced; a folder moved in the instant between
the last look at it and the step takes the step along; what appears in a folder after it was
looked through moves with it; and a refused folder tells that it holds a secret or a refused place, not where.

Temporary sessions are in scope too: a temporary session reading or writing outside its working folders, the folders
given to it and the tool folders it reads, its commands reading the runtime folder, `/tmp` or another session's folders
or reaching this machine's own services, reading a blocked file, your sign-in or your Claude Code folder (also through
the copies of instructions it gets), changing a tried-out folder other than through an apply you made, something the
session wrote running outside Claude Code's sandbox, an apply,
copy-out, diff or patch reading or writing outside the folder it names or through a link, the broker taking up at start
a session folder it did not make, or what it leaves on the machine beyond what is listed below. What stays and what it
does not prevent (also in the README):

- Conversations go to Anthropic's servers as in any session. A temporary session is about leaving nothing on this
  computer.
- The `usage-cache.json` (usage figures) of the shared sign-in folder is updated.
- The broker's log keeps only the session id, its start and end, and that files were copied out or applied; never
  contents, titles or paths. Its console (the service's journal) has a line with the session id and the Claude Code it
  starts, and `remote-activity.json` the session id.
- Memory (tmpfs) can go to swap when RAM runs short. The space a session may use is measured every 15 seconds, so a
  session can fill the memory place (shared with the desktop) between two measures; its turn then stops.
- With the internet allowed, commands can send things out, and each host asked for is put to you, other machines of
  your network included; only this machine is never reached, and an ask for it by address is refused without you.
- What you paste or attach goes into the conversation. Attachments leave ccrc's uploads folder once sent, or at once
  when taken out before sending; any still attached when the page closes stay up to 24 hours.
- Blocks go by name: another copy of a blocked file (a backup, a file of another name, git's history of a folder whose
  git does not keep the file now) is not blocked.
- Commands see your `~/.gitconfig` (name and email), which Claude Code's sandbox shows for git, and, read only, the
  broker's Node.js and the folders of your `PATH` in your home folder.
- With MCP on, your MCP servers run outside the sandbox, and what their tools do is not held to the session's rules.
- Claude Code runs your shell's startup files outside the sandbox each time it starts: what they in turn read or run
  from a tried-out folder (such as `~/.cargo/env` while `~/.cargo` is tried out) runs as the session left it.
- Commands share System V shared memory and message queues with your other programs, unless the session tries out a
  folder, and can use the kernel keys the broker's session keyring holds or links (your user keyring under systemd).

Claude Code's own sandbox and read and write rules, which temporary sessions rely on, are Anthropic's: a way around them
that ccrc does not cause goes to Anthropic.

Out of scope: Claude Code, the Claude Agent SDK and the VS Code extension (report those to Anthropic, see
<https://code.claude.com/docs/en/legal-and-compliance>), Tailscale, and attacks that need someone who is already
signed in to your machine as you.
