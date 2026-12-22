# ccrc

English | [한국어](README.ko.md)

Drive the live Claude Code sessions in VS Code from your phone, without a third-party relay.

ccrc runs a small broker on your own Linux machine and serves a phone web app to your own
[Tailscale](https://tailscale.com) network (tailnet). From the phone you see every Claude Code session on the machine,
grouped by folder, follow a turn as it runs, send messages and attachments, answer permission prompts, questions
and plan approvals, and change model, permission mode and effort. Sessions open in VS Code are driven through a
small wrapper that VS Code's Claude Code extension starts the CLI with; inactive sessions can be resumed and new ones
started by the broker itself.

- **Personal tool.** Each person installs ccrc on their own machine and uses it with their own Claude Code login.
  There is no ccrc server: the phone talks to your machine over your tailnet, and transcripts stay on the machine
  (the phone keeps only the end of the last conversations it showed, to read while the machine is off; see
  [Security model](#security-model)). Claude Code itself talks to Anthropic's API as it always does.
- **Not an Anthropic product.** ccrc is not made, endorsed or supported by Anthropic. It does not include or modify
  Claude Code (see [License and Anthropic's terms](#license-and-anthropics-terms)).
- **Korean or English screens.** The phone app shows Korean when the phone's first language is Korean and English
  otherwise (Auto), or the language chosen in its settings: 한국어 or English. The command line is in English; the
  documentation is in English and Korean.

### Tested with

| Part | Version |
|---|---|
| Claude Code VS Code extension and CLI | 2.1.337 (2.1.300 or later for files Claude sends to the phone) |
| Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`) | 0.3.337 |
| Node.js | 22.18 or newer |
| OS | Linux with systemd (Ubuntu 24.04, systemd 255), x86_64 or aarch64 |
| Tailscale | 1.104.1 |
| Phone | iOS 16.4 or later, Safari, added to the home screen (needed for notifications) |

`ccrc setup` and the settings screen run a compatibility check against the installed extension. Newer Claude Code
versions usually work; the check tells you when they do not.

### How sessions the phone starts sign in (`brokerSessions`)

There are two kinds of session:

- **VS Code sessions** are Claude Code as VS Code's extension starts it, signed in the way you set Claude Code up.
  ccrc only relays them. This always works.
- **Broker sessions** are the ones ccrc starts itself through the Claude Agent SDK: a new session from the phone,
  resuming an inactive session, a fork, a new worktree session.

Anthropic's [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) page asks developers of
products built on the Agent SDK to use API key authentication, and does not permit routing requests through Free, Pro
or Max plan credentials on behalf of users; it does not restrict signing in to the unmodified Claude Code with your own
subscription. ccrc therefore leaves broker sessions to you, with the `brokerSessions` setting:

| Value | Broker sessions |
|---|---|
| `off` (default for new installs) | Do not start. The phone still shows and drives VS Code sessions and reads past ones. |
| `apiKey` | Sign in with an Anthropic API key you store with `ccrc config set-api-key`. Use is billed to the key. |
| `subscription` | Use this machine's Claude Code login, as ccrc 0.6 and earlier did. |

Read Anthropic's terms and decide which fits your use; ccrc does not make that call for you, and this is not legal
advice. Change it any time with `ccrc config set brokerSessions <value>`; a running broker picks it up at once.

## Requirements

- Linux with a systemd user session (desktop login, or SSH on a systemd machine), on x86_64 or aarch64.
  macOS, WSL and VS Code Remote-SSH are not supported.
- VS Code with Anthropic's Claude Code extension, or the Claude Code CLI, signed in.
- A Tailscale account. The installer sets up Tailscale on the machine; MagicDNS and HTTPS certificates must be on in
  the tailnet (setup shows where).
- The Tailscale app on the phone, signed in with the same Tailscale account as the machine: setup offers only that
  account's phones (another can be allowed by name).
- Node.js 22.18 or newer with npm, git, curl, tar, xz, sha256sum and OpenSSH's `ssh-keygen` (it comes with the SSH
  client: `openssh-client` on Debian and Ubuntu, `openssh-clients` on Fedora, RHEL and openSUSE, `openssh` on Arch),
  which `ccrc update` uses from 0.7.2 to check the signatures of release tags and which must be from OpenSSH 8.2 or
  newer (RHEL 8 has 8.0); ccrc installs and runs without it, only `ccrc update` stops. The installer offers to install
  the base tools and downloads Node.js 22 (npm included) into ccrc's own folder when none is found; some distributions
  package npm apart from Node.js. Nothing needs root except the base tools, Tailscale and, if your system asks for it,
  `loginctl enable-linger`.
- For temporary sessions (optional): bubblewrap (`bwrap`) and `socat`, which Claude Code's command sandbox needs, with
  bwrap allowed to make user namespaces (where AppArmor restricts them, as on Ubuntu 24.04 and later, the bubblewrap
  package's own profile allows it), and for trying out folders, overlay in user namespaces and util-linux `unshare`
  2.38 or newer. The `sandbox` step of `ccrc setup` checks the first and says how to install what is missing; its
  `doctor` step and the phone's Settings > Status and check say whether folders can be tried out.

## Install

Run as your normal user (not root, not with sudo):

```bash
curl -fsSL https://raw.githubusercontent.com/rjs0429/ccrc/main/install.sh | bash
```

To read the script before running it, or to pick a version:

```bash
curl -fsSLO https://raw.githubusercontent.com/rjs0429/ccrc/v0.7.0/install.sh
less install.sh
bash install.sh --version v0.7.0
```

`install.sh` only prepares, then hands over to `ccrc setup`:

1. Checks the platform (Linux, x86_64 or aarch64, a systemd user session) and refuses to run as root.
2. Installs missing base tools (git, curl, tar, xz, sha256sum, ssh-keygen) with apt, dnf, pacman or zypper. This
   uses sudo, so it says why and asks first, even with `--yes` (see [sudo](#sudo)). When only `ssh-keygen` is
   missing and stays so (sudo not given, `--no-system`, no package manager, or its install failing), the install goes
   on with a warning: installing does not use it, and `ccrc update` stops at its signature check, saying why, until
   it is installed.
3. Finds Node.js 22.18 or newer (`CCRC_NODE`, ccrc's own Node, the one an earlier install recorded, then `PATH`).
   Without one it downloads the newest Node.js 22 from nodejs.org, checks it against the `SHASUMS256.txt` there, and
   unpacks it into `~/.local/share/ccrc/node-v22.x.y-linux-<arch>`, linked as `~/.local/share/ccrc/node`. The
   checksum catches a damaged or cut-off download; that the file is Node.js's own rests on HTTPS to the source (the
   signature on `SHASUMS256.txt` is not checked).
4. Clones the release into `~/.local/share/ccrc/versions/<version>`, runs `npm ci` and `npm run build` there,
   records the install in `.ccrc-install.json`, and links `~/.local/share/ccrc/current` and `~/.local/bin/ccrc`. The
   tag's signature is not checked here (see [Verifying a release](#verifying-a-release) to check it by hand);
   `ccrc update` checks each tag it updates to, also when it finds that version already in `versions/`.
5. Runs `ccrc setup`. Under `curl | bash`, questions are read from the terminal (`/dev/tty`).

The log is `~/.local/state/ccrc/install.log`. When a step fails, fix what it says and run the script again; finished
steps are kept. Running it again on an existing install keeps the installed version (use `ccrc update` to change
versions) and runs setup again.

| `install.sh` option | Meaning |
|---|---|
| `--version <tag>` | Install this release instead of the newest one (`0.7.0` and `v0.7.0` both name the tag `v0.7.0`) |
| `--channel stable\|rc` | With `rc`, release candidates count when looking for the newest release |
| `--yes` | Take the default answer to every question except whether to use sudo; steps that need you still wait, except `devices`, which adds your phone only when you have exactly one and does not wait for one |
| `--allow-sudo` | Without a terminal, let the steps that need sudo run; sudo then has to work without asking for a password. With a terminal each one is still asked. Passed on to `ccrc setup` |
| `--dry-run` | Show what would be done and change nothing; with an install in place, setup shows its part too |
| `--no-system` | Never use sudo or change the system (for testing) |
| `--uninstall` | Run `ccrc uninstall` of the install in place |
| `--ref <git ref>`, `--from <path>` | Install a branch or commit, or from a local repository (for testing) |
| anything else, and everything after `--` | Passed on to `ccrc setup`, e.g. `bash install.sh -- --https-port 8444 --no-vscode` |

Environment for `install.sh`: `CCRC_REPO_URL` (repository to install from), `CCRC_DATA_DIR`, `CCRC_STATE_DIR`,
`CCRC_NODE` (a Node.js 22.18+ to use instead of looking for one) and `CCRC_NODE_DIST` (where Node.js is downloaded
from, for mirrors).

### What `ccrc setup` does

Setup checks each step and does only what is missing, so running it again finishes or repairs an install. Steps
that need you show what to do and wait until it is done (with `--yes`, `devices` does not wait; see its row). The
change to VS Code's settings is asked first; `--yes` takes the default answer to it and to the other questions.
Steps that need sudo are asked separately (see [sudo](#sudo)).

| Step id | Checks and does |
|---|---|
| `ssh-keygen` | OpenSSH's `ssh-keygen` is on `PATH` and from OpenSSH 8.2 or newer, as `ccrc update` needs to check release signatures; setup asks it what git asks it, and one without `-Y find-principals` is older. Otherwise it warns that updates will stop at that check and shows how to fix it: the command that installs it for the package manager found, or a newer OpenSSH. It installs nothing (no sudo), and the steps after it go on; skipped when ccrc runs from a checkout |
| `claude` | The Claude Code extension or CLI is installed and signed in (`claude auth status`); otherwise offers to install the extension with `code --install-extension`, or shows how, and waits for the sign-in |
| `tailscale-install` | Tailscale is installed and running; otherwise runs Tailscale's install script (sudo) |
| `tailscale-login` | This machine is signed in; otherwise runs `sudo tailscale up` with no flags, so Tailscale settings already on the machine stay, and waits while you open the sign-in link it shows |
| `tailscale-operator` | `tailscale serve` works without sudo; otherwise `sudo tailscale set --operator=$USER` |
| `https` | MagicDNS and HTTPS certificates are on; otherwise shows the Tailscale admin page to turn them on and waits. The machine's name then appears in public certificate logs |
| `devices` | Offers the iOS and Android machines of your Tailscale user, the one this machine belongs to (`UserID` in `tailscale status --json`), for `allowedDevices`; other users' phones in the tailnet are not offered. With `--yes` it adds your phone only when you have exactly one, and otherwise adds none and says how to add yours. A tagged machine, or a Tailscale that does not report users, gets none offered: name yours with `ccrc config set allowedDevices '["phone"]'`. A list already in config.json is left as it is |
| `account` | Sets the ccrc login ID and password (`ccrc passwd`) |
| `config` | Asks which folders new sessions may start in (default: home; `none` for only folders that already have sessions), sets `claudePath`, and asks how broker sessions sign in (`off`, `apiKey` with the key typed hidden, or `subscription`). Settings already in config.json are kept, an empty `roots` list too |
| `service` | Writes `~/.config/systemd/user/ccrc.service` (runs `<dataDir>/current/bin/ccrc serve` with the Node found; with `OOMPolicy=continue`, so a process of a broker session that runs out of memory ends alone), enables and starts it, and checks `/api/ping`. A replaced unit is backed up first, and its `Environment` lines that setup does not write itself (a proxy, say) are kept. Linger is optional: when it is off, setup asks whether to turn it on so the broker runs while you are logged out (`--yes` leaves it off). Refuses to run inside a broker session (see [Update and roll back](#update-and-roll-back)) |
| `serve` | `tailscale serve --bg --https=8443 http://127.0.0.1:8737` (kept across restarts) and shows the phone's address |
| `vscode` | Asks, backs up, then sets `claudeCode.claudeProcessWrapper` in VS Code's `settings.json`, keeping its comments and layout |
| `phone` | Shows the address (and a terminal QR code when `qrencode` is installed) and what to do on the phone |
| `sandbox` | bubblewrap and `socat` are on `PATH` and bwrap can make a sandbox, as temporary sessions need; otherwise shows how to install them. It installs nothing, and the steps after it go on; skipped off Linux |
| `doctor` | Runs the compatibility check with VS Code's Claude Code without a model call, and says whether temporary sessions can start and try out folders here |

```
ccrc setup [--yes] [--allow-sudo] [--dry-run] [--only ids] [--skip ids] [--no-system] [--no-vscode] [--no-serve] [--https-port N]
```

`--only` and `--skip` take comma-separated step ids. `--no-system` leaves out steps that use sudo or change the
system (Tailscale, the service and `tailscale serve`); `--allow-sudo` lets the steps that need sudo run without a
terminal (see [sudo](#sudo)); `--https-port` sets the tailnet HTTPS port (default 8443).

`ccrc migrate`, which `ccrc update` runs, rewrites the `entrypoint` field in transcripts that broker sessions before
0.5 wrote under `~/.claude/projects`, so VS Code lists them; each file is copied to `~/.local/state/ccrc/backup/`
first. It reads only the start and end of the others. On a fresh install there is nothing to rewrite.

#### sudo

`install.sh` and `ccrc setup` use sudo only for the base tools, Tailscale (`tailscale-install`, `tailscale-login`,
`tailscale-operator`), and `loginctl enable-linger` when your system refuses it without sudo. Consent to sudo is never
taken from `--yes`:

- With a terminal, each use says what it runs and why, and asks, `--allow-sudo` or not.
- Without a terminal (from a script, say), it runs only with `--allow-sudo`, and sudo then has to work without asking
  for a password (a `NOPASSWD` rule, for example); otherwise that sudo fails and so does the step. Without
  `--allow-sudo`, `install.sh` stops before installing base tools, and setup leaves the step as "sudo consent needed",
  goes on with the steps that do not depend on it, and says how to finish: run `ccrc setup` in a terminal, or again
  with `--allow-sudo`.
- Before 0.7.1, setup took `--yes` as consent to sudo and had no `--allow-sudo`. When `install.sh` installs such a
  version (`--version v0.7.0`) with `--yes` and without `--allow-sudo`, it runs that setup without `--yes`, so each
  question is asked, or, without a terminal, stops once the code is installed.
- `--no-system` leaves out those steps altogether. `deploy/install-service.sh` (`ccrc setup --only service --yes`)
  never uses sudo: under `--yes` linger is left as it is.

### On the phone

1. Install the Tailscale app and sign in with the same Tailscale account as the machine.
2. Open the address setup showed (`https://<machine>.<tailnet>.ts.net:8443`) in Safari and sign in with the ccrc ID
   and password.
3. Share > Add to Home Screen, then open ccrc from the home screen.
4. In ccrc's settings, turn on notifications and send a test one (iOS 16.4 or later; iOS allows web push only in
   home screen apps).
5. Optionally, in Account and security, register a passkey: remote logins are then confirmed with Face ID (or the
   phone's passcode) when they start and every `passkeyHours` (18 by default), and another phone or tablet registers its
   own at its first login. See [Security model](#security-model).

The app follows the phone's language: Korean when Korean is the phone's first language, English otherwise. Settings >
Language (언어 / Language on a phone in Korean) offers Auto, 한국어 and English; the choice is kept on the phone, so the
login screen follows it too. Notifications to the phone, conversations exported from it and the name its messages to
sessions open elsewhere go by are in the same language.

iOS sometimes opens the app from a notification without going where it points. When the app comes to the front
within two minutes of a notification about a request that still waits for an answer (or a session open elsewhere that
still waits there) and no notification's tap reaches it, it goes to that request itself, once per request (not from a
new session's draft). A tap that does reach the app decides where it goes.

A notification stays only while the app icon still counts its session: the end of a turn, Claude's notification, files
sent and a copy's first message until the session is read (opened on the phone, or written to in VS Code), a request
until it is answered. The phone closes the others when the app comes to the front, opens a session or hears that the
list changed, and when the next notification arrives; a newer notification of the same session and kind takes the place
of the older one. While the app is closed nothing else reaches the phone, so a session read in VS Code keeps its
notification, and the icon its number, until then. Turning notifications off and logging out in the settings close all
of the app's notifications. iOS 26.5 and later do not close a notification within 30 seconds of showing it: the app
tries again once that has passed, while it is in front.

A session's own notifications can be turned off (a long press on it in the list, or More in its conversation's menu).
Requests that wait for an answer, and a copy's first message, are still told. A folder's can be turned off too, for
every session of it and those to come (a long press on it in the folder tab); Settings > Notifications and input lists
what is muted. Hiding a session or a folder (a long press on it in the list or the folder tab) only moves it to "Hidden"
at the foot of the list: it still notifies.

A session open elsewhere that ccrc does not drive (`claude` in a terminal, a background session, a VS Code tab without
the wrapper) is told when it waits for an answer there: Claude Code writes what it waits for (a permission prompt, a
question or another request) into the file it keeps for the session in its `sessions` folder. A menu open there, such as
`/model`, is not told: Claude Code writes it as it writes a dialog that pauses a turn (such as the choices at a usage
limit), so neither is. The phone can't answer it; the notification says where to (the terminal, `claude agents` for a
background session, VS Code). A terminal or VS Code session first waits as long as the phone's VS Code session
notifications setting says, as you may be at its screen; a background session is told at once. Muted sessions are told
too. The app icon counts the session while it waits. Claude Code does not document these fields, so a version that
writes them differently sends no such notification.

A new session can be temporary (see [Security model](#security-model)): turn on Temporary session on the new-session
screen and choose its rules. Fully isolated starts in an empty folder and is erased when ended; Memory, read-only
reads your instructions and the folders you choose, through copies where they could be changed; Try out changes one
folder in a layer of its own while the folder stays as it is; Custom sets what it reads and which folders it tries
out, memory, MCP, the internet for commands, when it is erased, where it is kept and paths or names to block. Memory,
read-only and Try out are erased at the next boot, Custom when you choose. What this machine cannot do is greyed with
the reason. "Use these rules next time" keeps the rules on the phone, never the conversation. Temporary sessions sit
apart at the top of the home list and in no folder, search, archive, hidden view or offline copy. Their conversation
shows a Temp mark that opens the rules (what it reads, what is blocked, the space it uses, the tool folders its commands
see); a tool call the rules blocked says so under the tool; a command asking for a host on your own network, or one
given by number, is flagged and offers Deny first. End one from its conversation's menu, its rules or a long press in
the list: one erased when ended goes with its folder and transcript; one kept until reboot can be stopped (a message
resumes it by the same rules, with the model, mode and effort it last had) or erased now. Take out files stops it
first, then copies files of its folder into a folder new sessions start in or the file viewer opens, opens them in the
viewer to download, and lists each tried-out folder's changes with their diffs to apply to the original or copy as a
patch; a file changed in the original meanwhile is applied only when you overwrite it. What an apply replaces joins the
file's history when it is text the editor opens, and what it deletes goes to the trash. Once it is erased, nothing of it
stays on the phone.

A chart Claude draws with Claude Code's own chart tool (Easel) shows as a picture in the conversation, in the app's
colours: lines, columns, bars, the parts of a whole or small lines. A tap on a chart over time tells its values at that
time, and the card opens to the call and its result. Claude Code gives its picture only to its own screens, so ccrc
draws the chart again from the call and the result, and a chart over time only when the two agree; one whose data it
cannot read (a Prometheus or Grafana answer, for example) shows as text. So does a chart over time drawn from a result
before the conversation was compacted, once the conversation is opened again.

A conversation's files button (the folder in its header) opens its files tab: the session's folders, the folders
`fileRoots` adds and, on a device that may open a terminal now, the home folder (see "Files" in
[Security model](#security-model)), with the files opened there on top. A folder lists its folders first, with git's
marks (M changed, A added, U unknown to git) and what `.gitignore` leaves out dimmed; its search button finds files
under it by name or by a line of their text, and a hit opens at its line. A file or folder link in the conversation
opens in the tab, and the back button and the swipe go back a page at a time to the conversation. On a wide screen the
tab stays beside the conversation, with a tab of its own for each file opened. The session list has the same tab over
the folders new sessions start in.

A text file the phone may write (see "Editing files" in [Security model](#security-model)) has an Edit button. The
editor loads the first time it is used, colours the file's language, and puts a row of tab, arrows and symbols over
the phone's keyboard, with undo and redo under the header; for a keyboard the editor does not suit, its ⋯ menu
offers the simple editor, a plain text box. A save writes the file only while it still holds what the editor opened.
When the file changed meanwhile, changes that do not overlap are kept together and saved, and where they overlap you
pick yours, the machine's or both, one place at a time. The line under the header then offers to undo the save.
While the file is open, a band says when Claude or something else changed it, with Reload, or Merge when you have
unsaved edits. Leaving the editor, switching tabs or reloading the page keeps unsaved edits (a dot marks the file)
until you save or discard them; they live in the tab, a reload keeps those of the last eight files, and closing the
app may lose them. On a computer Ctrl+S (⌘S) saves.

The explorer's New button makes an empty file, which opens in the editor, or a folder, in the folder it shows, never
over something already there. A long press on a file or folder (a right click on a computer) opens its menu: Rename,
within the same folder, Delete, History for a file, and Copy path. Delete moves a file to ccrc's trash at once and a
folder after a sheet that counts what it holds; the row then offers Undo, as it does after a rename. The trash, in the
folder's ⋯ menu, lists what was deleted where the tab opens now, each to restore for 7 days, under a free name such as
`a (2).txt` when its own is taken. Each time ccrc writes a file (a save, its undo, a merged save, a restore, an apply
from a temporary session) it keeps what the file held before: History, in the ⋯ menu of the viewer and the editor, lists those versions, up to 20 a file
for 30 days, with what each came before and how many lines differ from now, and for a file git tracks, the committed
one (HEAD). A version opens read only, with Restore this version. What the phone may change is under "Managing files"
in [Security model](#security-model).

A conversation has a Git tab among its tools: the commit graph of the git repository its folder is in, or of one
found under that folder, read only (changes are made in a terminal). The tab looks four folders down for submodules,
repositories inside others and linked worktrees (not in dot folders, `node_modules`, secret folders, links or mount
points); with more than one repository, the name above the graph opens the list to choose from, and a folder in no
repository starts from that list. The choice is kept for each session. The graph shows the local branches, every
worktree's HEAD and each local branch's upstream, with the tags on the commits shown, 200 commits at a time; "Remote
branches" adds the branches only a remote has, and ↑ and ↓ count the commits the branch is ahead of and behind its
upstream. A commit opens its whole message, author, full SHA (with a copy button), parents and names, and the files
it changed against its first parent (a merge) or against nothing (the first commit); a file opens its diff. Key and
token files are left out, and only files in the session's folders show their lines. Uncommitted changes, at the top,
open the changes sheet's git view of that repository; neither looks into a network or FUSE mount inside it that is mounted on a folder holding no tracked files. The graph is read again when the tab shows and when a turn
ends while it shows, if a branch, tag or HEAD moved. When a very large repository takes too long to read, the tab
suggests running `git commit-graph write --reachable` in it.

Android with Chrome should work the same way, but has not been tested.

### VS Code

Setup adds one line to VS Code's user settings:

```json
"claudeCode.claudeProcessWrapper": "/home/user/.local/share/ccrc/current/bin/ccrc-wrapper"
```

Claude Code tabs opened after that go through ccrc; tabs already open keep running without it until you close and
open them again (or reload the window). The wrapper relays only conversation processes; anything else (config
probes, `auth status`, worktree cleanup) runs Claude Code directly. VS Code keeps working the same way when the
broker is down, and the wrapper reconnects when it comes back.

- A permission prompt shows in VS Code and on the phone; the first answer counts.
- Opening a session in VS Code that the broker is running hands it over to VS Code, and a turn under way goes on there.
  The hand-over never cuts a tool call: one running gets up to 15 seconds to end while the next one waits to start in
  VS Code. A permission prompt waiting on the phone is asked again in VS Code, and phone messages Claude Code had not
  taken in stay in the conversation on the phone as not sent; the phone sends nothing more until VS Code has the
  session. VS Code says the work goes on in a line below the conversation. While the phone's session runs a subagent,
  a background task or a call that did not end in time, VS Code opens a copy instead and says why. A tab still on an
  older wrapper gets the turn stopped after 10 seconds instead, as before.
- When a VS Code tab or window closes in the middle of a turn, the turn goes on: in VS Code when it opens the session
  again within 20 seconds (a window reload does), otherwise in the broker, and the phone shows it ("VS Code closed, so
  the turn goes on here"). A turn stopped before closing does not go on. `continueAfterVscode: false` (on the phone:
  Settings > Notifications and input > VS Code) leaves only VS Code's own continuing after a reload.
- A session that rests in another VS Code tab moves to the new tab: that tab's Claude Code ends as when the tab
  closes, and both tabs say so in a line below the conversation; sending in the old tab moves it back. A tab keeps the
  session while it answers, waits for you, holds a message not yet taken in, runs a background task or has a job
  scheduled in it (CronCreate, ScheduleWakeup).
- A session another process still holds (such a tab, a terminal, a background session, a tab without ccrc's wrapper
  or with an older one) opens in VS Code as a copy after waiting up to 9 seconds, so two processes never write one
  transcript. The tab says which kind of process keeps the original and that messages sent here do not reach it, and
  the copy is named "(복사본) <title>" ("(copy)" in English; a copy of a copy counts on as "(복사본 2)"). The phone is
  notified once, when the copy takes its first message, and its activity log tells a move from a copy. These lines
  are in the language of the phone's notifications, or of the laptop's locale when no phone is subscribed.
- The wrapper does two things the extension turns off when a wrapper is set: it resumes a turn cut off by a window
  reload (up to twice, within an hour; `claudeCode.continueAfterReload: false` turns this off), and it starts new tabs
  in the permission mode VS Code remembered.
- When Claude sends a notification (its PushNotification tool), ccrc sends it to the phone. The wrapper adds one
  PostToolUse hook to the extension's `initialize` and answers it itself: while a phone takes those notifications,
  Claude reads "Mobile push requested." rather than Claude Code's "not sent", or, while the phone shows that session,
  that a notification was not needed; nothing else about the call changes, and VS Code's own hooks reach VS Code as
  before. Tabs opened with an older wrapper still get the push, and Claude reads Claude Code's own answer.
- To turn ccrc off for VS Code, remove the setting, or add `CCRC_WRAPPER=off` to
  `claudeCode.environmentVariables`.
- VS Code can pass this setting on to Remote-SSH windows, where the wrapper's path does not exist and Claude Code
  does not start (file not found). ccrc does not change remote settings: in each remote window, run "Preferences: Open
  Remote Settings (JSON)" and add `"claudeCode.claudeProcessWrapper": ""`. Claude Code there then runs without ccrc.
  The compatibility check warns about this while the wrapper is on and the Remote-SSH extension is installed.
- With `vscodeArchive` on (on the phone: Settings > Notifications and input > Session list), the sessions the extension
  archived, by hand or after `claudeCode.archiveInactiveSessions` days without use (14 by default), count as archived in
  ccrc's list as well, with an "Archived in VS Code" badge. ccrc reads the extension's list from VS Code's state
  database (`~/.config/Code/User/globalStorage/state.vscdb`, default profile only) and never writes it: such a session
  brought back on the phone stays archived in VS Code.
- The phone's context ring fills once more than `claudeCode.contextUsageThreshold` percent of the context is used (50
  by default, 0 from the first reply), as VS Code's message box shows usage, and whenever auto-compact is near. Below
  that it stays empty and still opens the Context sheet. ccrc reads the setting from VS Code's user `settings.json`
  each time the app loads its options.
- After a turn, the next message Claude Code suggests shows in a chip above the empty message box; a tap puts it in the
  box to send or change, and sends nothing. Sessions the broker starts ask for suggestions unless
  `claudeCode.promptSuggestions` is false (read as each starts); a VS Code session has them while its Claude Code tab or
  panel is in view, as the extension asks for them only then. Claude Code's own `promptSuggestionEnabled: false`
  setting turns them off everywhere. Suggestions add a little to usage.
- While you scroll through Claude's reply, the message it answers stays pinned above the conversation, as with
  `claudeCode.pinPrompt`; a tap brings the message itself into view. On the phone, "Pin my message at the top" under
  Settings > Notifications and input > Conversation turns it on or off; until then the phone follows
  `claudeCode.pinPrompt` (on unless false).

### Sessions open elsewhere

A session open in a terminal, in the background (`claude --bg`), under `claude -p` or another program, or in a VS
Code tab opened before the wrapper was set, is shown on the phone as its transcript grows. Claude Code 2.1.224 and
later give each such session an inbox socket for messages from your other sessions, and the phone sends text there:

- Claude gets it as a message from another session ("ccrc phone", or "ccrc 휴대폰" from a phone in Korean), not from you.
  It acts on it within that session's own permissions and asks there before anything that matters; a "/" command in it
  is not run, and it never answers a pending prompt.
- A session that skips permission prompts holds the message: a terminal asks there, and so does a background session
  once opened from `claude agents` (it lists as waiting on a permission prompt); anywhere else drops it unless the mode
  changes within five minutes. A `crossSessionInbound` setting decides instead when the user's or the project's
  settings have one. The phone says so before you send, as far as the transcript's last permission mode and those
  settings tell.
- Attachments, model and mode changes, stopping a turn and answering its prompts stay with the program that runs it.
  A session whose registry names another inbox format than ccrc knows (`peerProtocol` 1) stays view-only.
- While such a session waits for an answer there (a permission prompt, a question or another request), the list shows it
  as needing input, and its conversation ends with a card that says what it waits for and where to answer it.

## Terminals

With `terminal` on, a window can open terminals on this machine: each is your login shell (`$SHELL -l`), with all your
rights, in a pseudo-terminal of the window's size. Terminals are off until you turn them on on the machine, and no
phone API turns them on:

```bash
ccrc config set terminal on    # or answer yes in ccrc setup; off hangs up every terminal
```

`terminalDevices` narrows the devices that may use them (this machine always may). To stop narrowing, remove the key
from `config.json` (`ccrc config path`): `ccrc config set` cannot unset it, and `[]` means this machine alone. A remote
device opens a terminal, starts its shell again or connects to the terminals only within `stepUpMinutes` of confirming
its login with a passkey; closing or renaming one asks for nothing. A connection once made attaches to any terminal
until it closes: the app keeps it open while it shows, and confirms again only to connect anew. An allowed device with
no passkey of its own confirms by registering one after the password (see Passkey under Security model), so there the
password alone opens a terminal: name in `terminalDevices` the devices whose passkeys you registered.

The Terminal button in the header of the home screen, and of a conversation with the number of its terminals running
(those opened from it or in its folder), opens the terminals: over the screen on a phone, in the panel beside it on a
computer. A new terminal starts in the home folder from home and in the conversation's folder from a conversation.

- On a phone, what you type goes to an input line and to the terminal with Enter (an empty line sends Enter). Tab sends
  the line with a tab for the shell to complete; Escape, and Backspace on an empty line, go to the terminal at once. A
  key bar above the keyboard has esc, tab, ctrl and alt (a tap holds one for the next key, a second tap locks it), the
  arrows, `| ~ / -`, PgUp, PgDn, Home, End, paste and a key that lowers the keyboard. Direct input sends each key as
  you type it; it turns on by itself while a full-screen program (vim, less) runs. At a password prompt the line hides
  what you type and does not keep it.
- On a computer the screen takes the keyboard itself, and the terminals are tabs.
- The history view shows the output the laptop keeps as text to select and copy, and copies the last command's output.
  The ⋯ menu sets the text size and an always-dark terminal for that device.
- Web addresses in the output open in a new tab. A file path opens in the files tab at its line, from the terminal's
  folder; on a phone, back returns to the terminal. Text a program sends for the clipboard (OSC 52) waits in a band
  until you tap Copy; a program asking to read the clipboard gets nothing.
- A session waiting for an answer in a ccrc terminal has a button on its card that opens that terminal.

The broker starts the terminal host (`ccrc term-host`) when a window first opens a terminal, in a systemd scope of its
own (`systemd-run --user --scope`). Terminals therefore live on when the window closes or another takes its place, when
the login ends, and when `ccrc.service` restarts, as it does in `ccrc update`: an update run in a terminal goes on to
the end. The host goes on running the version it started with until it ends: `ccrc update`, the status screen and the
terminal list say when that is not ccrc's version, and the list and the status screen restart it (open terminals
close). The scope has `OOMPolicy=continue`: a program one terminal runs that the kernel ends for want of memory leaves
the others running. A window that comes back gets the screen as it was and the 500 rows above it; 5,000 rows are kept
to scroll back through. A terminal no window shows ends after `terminalIdleHours` without input or output; one whose
shell ended stays listed with its output for an hour, and the host ends a minute after its last terminal goes. At most
8 are kept, ended ones counted: opening another removes the one that ended longest ago, leaving those a window shows
for last, and 8 running refuse it. Where `systemd-run` fails, the host runs in the broker's own group and its terminals
end with the broker (`term-host.log` says so).

A terminal's shell gets neither ccrc's, Claude Code's, Anthropic's or VS Code's variables (`CCRC_*`, `CLAUDE*`,
`ANTHROPIC_*`, `VSCODE_*`) nor those systemd sets for the service. Such a variable set in your shell profile still
reaches it, as the login shell reads the profile; one from the service's environment (`environment.d`) does not. It
gets `XDG_RUNTIME_DIR` and `DBUS_SESSION_BUS_ADDRESS`, so `systemctl --user` works in it, and `CCRC_TERMINAL`, the
terminal's id. The rest of the service's environment stays, your desktop session's included where the service has it
(`SSH_AUTH_SOCK`, `DISPLAY`, `WAYLAND_DISPLAY`): a terminal uses your SSH agent's keys and reaches your desktop session
as one on the machine does.

## Update and roll back

The broker looks for new releases a minute after it starts and then daily (`git ls-remote`, no GitHub API), and shows
a new version in the phone's settings (status page) and in `ccrc status`. On an install (not a development checkout),
a phone with notifications on gets one notification per new release. Updates are applied on the machine, in a
terminal or VS Code's terminal:

```bash
ccrc update --check        # only report
ccrc update                # newest release on your channel
ccrc update --to v0.7.1    # a given version, newer or older
ccrc rollback              # back to the version before the last update
```

`ccrc update [--check] [--to <version>] [--channel stable|rc] [--yes] [--from <repository>[@<ref>]]`:

1. Finds the newest release tag (release candidates only with `--channel rc` or `updateChannel: "rc"`).
2. Fetches it into `versions/<version>`, shows its CHANGELOG section (breaking changes separately), and asks.
   From 0.7.2 an install holds `.ccrc-allowed-signers`, and the tag's SSH signature must check out against it
   (`git verify-tag`) before the tag's files are checked out; an install whose file is gone, empty or unreadable stops
   before fetching. See [Verifying a release](#verifying-a-release). A copy already in `versions/<version>` (left by
   `install.sh` or an earlier update) is used only when it passes the same check, and fetched again otherwise.
3. Builds it beside the running version (`npm ci`, `npm run build`); the service keeps running meanwhile.
4. Asks the running broker, on the wrappers' socket, which of its sessions are at work (a turn under way, a request
   waiting for an answer, a task running in the background): restarting the service stops them. It lists them with
   their folders and asks whether to go on; `--yes` lists them and goes on. Told no, it switches nothing and keeps the
   new version in `versions/` for the next run. A broker before 0.8.3 does not answer; the command says so and goes on.
5. Backs up config and state to `~/.local/state/ccrc/backup/update-<old>-<new>-<time>/` and migrates them with the
   new version's code.
6. Records the switch in `~/.local/share/ccrc/history.json`, moves the `current` link, restarts `ccrc.service`, and
   waits up to 30 seconds for `/api/ping` to report the new version.
7. If it does not, it moves the link back, restores the backup, restarts the old version, and exits with code 3.
8. Keeps the previous version (open VS Code tabs may still run its wrapper) and the one a running terminal host runs
   from, and removes older ones. Terminals stay on the version their host started with until the host ends.
9. Tells you what else to do: reload VS Code windows when the wrapper's protocol changed or the new wrapper has new
   features (it names them), and fully close and reopen the phone's home screen app. The version you update from gives
   this advice: from 0.7 it tells of a protocol change only, so see "Upgrading from 0.7" in the
   [CHANGELOG](CHANGELOG.md#upgrading-from-07).

`ccrc update`, `ccrc rollback`, setup's `service` step and `ccrc uninstall` refuse to run inside a broker session
(asking Claude to run them from the phone, for example): those sessions run inside `ccrc.service`, so restarting it
would stop the command halfway, before it could confirm the new version or go back. In one of ccrc's
[terminals](#terminals) they run to the end, as the terminal host runs outside the service; only `ccrc uninstall`,
which ends the host, refuses to run there.

Exit codes: 0 done or nothing to do, 1 stopped before anything was switched, 3 the update failed and the old
version is back, 4 the old version could not be confirmed after going back (check `systemctl --user status
ccrc.service`). `ccrc rollback` exits with 4 when the service cannot be restarted.

`ccrc rollback` returns to the version before the last update and puts back the config and state files that update's
migration reported changing (the current ones are backed up first), so later password changes and notification
subscriptions are kept. Like `ccrc update`, it first lists the broker sessions at work and asks before restarting.
Ctrl-C is held while a switch is being confirmed, so a cut-off run can still be rolled back.
Going back to 0.7.x turns the passkey confirmation off: 0.7 does not read `passkeys.json`, so the password alone logs
in. The passkeys stay, and updating again brings the confirmation back.

Change versions with `ccrc update`, not `install.sh --version`: `install.sh` does not record the switch in
`history.json`, so `ccrc rollback` cannot undo it.

`ccrc update --from <repository>[@<ref>]` installs a commit of a local repository as a version (named by
`git describe`) the same way, for trying changes before a release. The install keeps looking for releases where it did
before. In a development checkout, `ccrc update` only explains this; `--check` works there too.

## Uninstall

```bash
ccrc uninstall [--purge] [--yes] [--dry-run]
```

In this order: removes `claudeCode.claudeProcessWrapper` from VS Code's settings (after a backup; VS Code could not
start Claude Code if the wrapper went first), stops and removes `ccrc.service`, turns off its `tailscale serve`, ends
the terminal host with the terminals it holds, removes
the folders of temporary sessions (`$XDG_RUNTIME_DIR/ccrc/temp`, `/tmp/ccrc-<uid>/temp`) and the search index
(`~/.local/state/ccrc/search`), and removes `~/.local/share/ccrc` with the installed versions and the
`~/.local/bin/ccrc` link. `--purge` also removes
settings (`~/.config/ccrc`) and state (`~/.local/state/ccrc`, with the backups, the trash and the file history); the
copy of VS Code's settings is then kept next to `settings.json` instead. Without it, the notes say where what the phone
deleted and the earlier versions of files stay, when there are any. Tailscale, Node.js on the system and Claude Code
are left alone.

- It only removes a VS Code setting or service that points into the install. When one is left because it runs a
  development checkout, `~/.local/share/ccrc/node` stays too, as that checkout finds Node.js there.
- It never touches `/`, your home folder, `~/.config`, `~/.local`, `~/.local/share`, `~/.local/state`, `~/.cache` (or
  the `XDG_*` folders set instead), or a folder holding one of them.
- A folder is removed whole only when it is named `ccrc`. In a folder of another name (`CCRC_DATA_DIR`,
  `CCRC_CONFIG_DIR` or `CCRC_STATE_DIR` set to it), only the files and folders ccrc makes are removed.

## Commands

| Command | Does |
|---|---|
| `ccrc serve` | Run the broker (what the service runs) |
| `ccrc setup [options]` | Check each part of the setup and do what is missing (`ccrc setup --help`) |
| `ccrc passwd` | Set the login ID and password, and end the current remote login |
| `ccrc status` | Version, config file, listen address, wrapper socket, allowed devices, newest release, broker sessions, login, current remote use, passkeys, file roots and terminals |
| `ccrc logout` | End the current remote login |
| `ccrc passkey [list \| remove <id> \| reset [--yes]]` | List the phones' passkeys, remove one by the start of its id, or remove them all (when a phone's passkey is lost): remote logins are then confirmed by the password alone until a phone registers one again. Removing them all ends the current remote login; removing one ends it when the passkey's device logged in or confirmed it, or the passkey confirmed it last |
| `ccrc version`, `ccrc --version` | The version: the installed release, `git describe` in a checkout, else package.json's |
| `ccrc config path` | Where config.json is |
| `ccrc config get [key]` | The config, or one key of it |
| `ccrc config set <key> <value>` | Change a key; a value that is not JSON is taken as a string, and `on` and `off` as `true` and `false` for a key that takes them. Unknown keys are refused |
| `ccrc config set-api-key` | Store the Anthropic API key for `brokerSessions: "apiKey"` (typed hidden, or from stdin) |
| `ccrc migrate` | Bring config.json to this version's format (`serve` does this too), and let VS Code list the sessions of brokers before 0.5 ([above](#what-ccrc-setup-does)); `ccrc update` runs it |
| `ccrc update [...]`, `ccrc rollback [--yes]` | See [Update and roll back](#update-and-roll-back) |
| `ccrc uninstall [...]` | See [Uninstall](#uninstall) |
| `ccrc term-host` | The terminal host, which the broker starts when a window opens a terminal (see [Terminals](#terminals)); not run by hand |
| `ccrc-wrapper` | The value of VS Code's `claudeCode.claudeProcessWrapper`; not run by hand |

`GET /api/ping` answers `{ "ok": true, "version": "..." }` without a login, to this machine and to allowed devices.

## Configuration

`~/.config/ccrc/config.json`. Change it with `ccrc config set` or by editing the file. The file is checked when read:
a key of the wrong type stops the broker with the key and what it takes, broken JSON is reported with its line and
column, and unknown keys are only warned about. A running broker takes in changes at once, except `host`, `port` and
`claudePath`, which need a restart (`systemctl --user restart ccrc.service`). After a new `port`, also run
`ccrc setup --only serve` (with the `--https-port` you chose, if any), so that the phone's address leads to it. While
`tailscale serve` still passes that address on to the old port, the step stops and names the command that frees it.

| Key | Default | Meaning |
|---|---|---|
| `schemaVersion` | `1` | Format of the file, written by ccrc. Older files are migrated after a backup to `~/.local/state/ccrc/backup/migrate-<from>-<to>-<time>/`; a file from a newer ccrc is refused with a hint to update or roll back |
| `brokerSessions` | `"off"` | How sessions ccrc starts itself sign in: `"off"`, `"apiKey"` or `"subscription"` (see [above](#how-sessions-the-phone-starts-sign-in-brokersessions)). A config from 0.6 or earlier becomes `"subscription"` |
| `allowedDevices` | `[]` | Tailnet machines allowed through `tailscale serve`, by the first label of their MagicDNS name in your tailnet (`"phone"` for `phone.<tailnet>.ts.net`; not the host name a device reports) |
| `allowLocal` | `true` | Allow requests from this machine itself |
| `roots` | `[]` | Folders (and below) where new sessions may start, besides folders that already have sessions |
| `claudePath` | `"vscode"` | Claude Code CLI for broker sessions: a path, or `"vscode"` for the one bundled in the newest VS Code extension, picked again at each session start; without one, `~/.local/bin/claude`, else the CLI that comes with the Agent SDK |
| `leaseIdleMinutes` | `720` | The remote login ends after this long without activity |
| `sessionIdleMinutes` | `15` | Broker session processes nobody is viewing, with no work, open prompt or job scheduled in them (CronCreate, ScheduleWakeup), close after this long |
| `host` | `"127.0.0.1"` | Address the broker listens on (keep it on loopback; the phone reaches it through `tailscale serve`) |
| `port` | `8737` | Port the broker listens on |
| `updateCheck` | `true` | Look for new releases a minute after start and daily |
| `updateChannel` | `"stable"` | `"stable"`, or `"rc"` to include release candidates |
| `updateRepo` | (unset) | Repository to look in when the install does not name its source; else `https://github.com/rjs0429/ccrc.git` |
| `updateNotify` | `true` | Send one push notification per new release to subscribed phones |
| `vscodeArchive` | `false` | Sessions VS Code's Claude Code extension archived count as archived in ccrc's list too (see [VS Code](#vs-code)). The phone switches it too |
| `continueAfterVscode` | `true` | A turn VS Code closed in the middle of goes on in the broker when VS Code does not open the session again within 20 seconds (see [VS Code](#vs-code)). The phone switches it too |
| `passkeyHours` | `18` | Once a phone has registered a passkey, a remote login is confirmed with one when it starts and again after this many hours. Logins on the machine itself are never asked |
| `fileRoots` | `[]` | Folders (and below) whose files the phone's file viewer and explorer open from every session and from the session list, besides each session's own folders and Claude Code's `additionalDirectories`: an outputs folder, say. Absolute paths or `~/...`, never `/`, the home folder or a folder holding it (refused in the file). An entry that is, lies in or holds Claude Code's folder or ccrc's config, state or data folder, or is a secret folder (`.ssh`, say), as written or as its real folder, is left out (`ccrc status` says why). Set on the machine (`ccrc config set fileRoots '["~/work/outputs"]'`) or in the phone's settings (Account and security), which add and remove them under the rules in [Security model](#security-model) |
| `stepUpMinutes` | `15` | A remote device adds a `fileRoots` folder or a folder to Claude Code's `additionalDirectories`, opens a terminal, starts its shell again, connects to the terminals or opens the whole home folder in the file explorer only within this many minutes of confirming its login with a passkey; past that it confirms again first. The machine itself is never asked |
| `terminal` | `false` | Windows may open terminals on this machine (see [Terminals](#terminals)), and the file viewer and explorer of a device that may use them open the whole home folder (see "Files" in [Security model](#security-model)). Set on the machine only: no phone API changes it. Turning it off hangs up every terminal |
| `terminalDevices` | (unset) | The devices of `allowedDevices` that may use terminals; unset, all of them. This machine always may |
| `terminalIdleHours` | `24` | A terminal no window shows ends after this many hours without input or output. Time the machine sleeps is not counted |

Other settings (notifications, Enter to send, Thinking shown expanded, the app's language, the phone's copy of
conversations and how many it keeps, Claude Code's own settings) are changed in the phone's settings screen.

### Environment variables

| Variable | Meaning |
|---|---|
| `CCRC_CONFIG_DIR` | Config folder (default `$XDG_CONFIG_HOME/ccrc`, i.e. `~/.config/ccrc`) |
| `CCRC_STATE_DIR` | State folder (default `$XDG_STATE_HOME/ccrc`, i.e. `~/.local/state/ccrc`) |
| `CCRC_DATA_DIR` | Install folder (default `$XDG_DATA_HOME/ccrc`, i.e. `~/.local/share/ccrc`) |
| `CCRC_NODE` | Node.js 22.18+ for `ccrc` and the wrapper; looked for first, before `<dataDir>/node/bin/node`, the Node the install recorded and `PATH`. Setup writes it into the service unit, which only the service reads: the wrapper sees it only in VS Code's own environment (or `claudeCode.environmentVariables`) |
| `CCRC_VSCODE_EXTENSIONS_DIR` | VS Code extensions folder (default `~/.vscode/extensions`) |
| `CLAUDE_CONFIG_DIR` | Claude Code's folder (default `~/.claude`); ccrc follows it everywhere |
| `CCRC_WRAPPER=off` | In `claudeCode.environmentVariables`: VS Code runs Claude Code without ccrc |
| `CCRC_SEND_FILES=0` | Do not turn on Claude Code's file sending (`CLAUDE_CODE_ATTACHMENTS_BY_PATH`) in ccrc's sessions |
| `CCRC_LINK_SOCKET` | Socket where the wrapper and the broker meet (default `$XDG_RUNTIME_DIR/ccrc/link.sock`) |
| `CCRC_WRAPPER_LOG` | Wrapper log file (default `<stateDir>/wrapper.log`) |
| `CCRC_TERM_SOCKET` | Socket where the broker reaches the terminal host (default `$XDG_RUNTIME_DIR/ccrc/term.sock`) |
| `CCRC_TERM_UNIT` | What the names of the terminal host's systemd scopes start with (default `ccrc-term`, as in `ccrc-term-<suffix>.scope`) |
| `CCRC_TERMINAL` | Set by ccrc in a terminal's shell: the terminal's id |
| `CCRC_LOG_LEVEL` | Broker request log level (default `info`; the service unit sets `warn`) |
| `UV_THREADPOOL_SIZE` | Node's file threads for `ccrc` (default `16`); a network or FUSE mount that stops answering holds one until it answers |
| `CCRC_REPO_URL`, `CCRC_NODE_DIST` | `install.sh` only: repository and Node.js download source |

When `CCRC_CONFIG_DIR`, `CCRC_STATE_DIR`, `CCRC_DATA_DIR`, `CLAUDE_CONFIG_DIR` or `CCRC_VSCODE_EXTENSIONS_DIR` is set
while setup runs, setup writes it into the service unit too.

## Files and folders

| Path | Holds |
|---|---|
| `~/.local/share/ccrc/versions/<version>/` | Installed versions (git copies with their build and `.ccrc-install.json`) |
| `~/.local/share/ccrc/current` | Link to the running version; the service and VS Code use paths through it |
| `~/.local/share/ccrc/node` | Node.js downloaded by `install.sh` (when it had to); in a development checkout, a link you make to a Node.js folder so `ccrc` and the wrapper find it |
| `~/.local/share/ccrc/history.json` | Each update and rollback, with its backup folder |
| `~/.local/bin/ccrc` | Link to `current/bin/ccrc` |
| `~/.config/ccrc/config.json` | Settings |
| `~/.config/ccrc/state.json` | Login ID, Argon2id password hash, current login, lockout |
| `~/.config/ccrc/push.json` | Web Push keys and subscriptions |
| `~/.config/ccrc/state.json.damaged-<time>`, `push.json.damaged-<time>` | A login state or Web Push file that could not be read, moved aside so the broker starts without it; `ccrc status` says what to do. Delete it once you no longer need it |
| `~/.config/ccrc/passkeys.json` | The phones' passkeys: credential ids and public keys, the host name each was made for, the device that registered it, and when it was registered and last used. No secrets; made when the first passkey is registered |
| `~/.config/ccrc/anthropic-api-key` | The API key for `brokerSessions: "apiKey"` (0600) |
| `~/.config/systemd/user/ccrc.service` | The service |
| `~/.config/systemd/user/ccrc.service.d/oom-policy.conf` | `OOMPolicy=continue` for a unit written before 0.8.3, added by the broker the first time it starts as the service (setup writes the line in the unit itself) |
| `~/.local/state/ccrc/audit.jsonl`, `audit.jsonl.1` | Audit log; past 5 MB it moves to `audit.jsonl.1`, and the activity screen reads on into it |
| `~/.local/state/ccrc/backup/` | Backups: config migrations, updates, rollbacks, VS Code settings, the service unit, rewritten transcripts. Update and rollback backups copy the whole config folder, with the API key, the password hash and the Web Push keys; the newest three and those of the last three updates are kept |
| `~/.local/state/ccrc/update-check.json` | The last new-release check |
| `~/.local/state/ccrc/install.log`, `wrapper.log` | Logs of `install.sh` and the wrapper (no conversation content); past 1 MB `wrapper.log` moves to `wrapper.log.1` |
| `~/.local/state/ccrc/uploads/` | Phone attachments, kept 24 hours. Those taken out before sending, and the copies a photo leaves when it is made smaller, are removed at once; those sent to a temporary session, once sent |
| `~/.local/state/ccrc/trash/` | What the phone deleted, each in a folder of its own: the thing itself and `meta.json` (where it was, its kind, size or counts, when, from which device). Removed after 7 days, when the broker starts and every hour, links in it as links, on its own file system only; one with a mount in it stays until that is unmounted |
| `~/.local/state/ccrc/file-history/` | What files held before ccrc wrote them: a folder per file, named by the SHA-256 of its real path, with `index.json` (the path, and each version's time, size, cause and device) and the versions. 20 a file within 30 days and 100 MB in all, the oldest going first; a rename takes them along, a deletion takes them into the trash and a restore back, and a file renamed onto a name never shows those another file left there |
| `~/.local/state/ccrc/search/index.jsonl` | The search index, kept so that a start reads only the transcripts changed since: of each searched conversation the text search looks through (what you and Claude wrote, no tool output or thinking), its latest part, up to about 48 million characters in all; past that, the conversations changed longest ago are found by their title alone until they change or there is room. Temporary sessions are never in it; a conversation whose transcript is gone, or that is hidden, leaves it within the hour while the broker runs (it is brought up to date after a start and every hour, and saved then and when the broker stops). Read again from the transcripts when it is missing or of another version. 0600 in a 0700 folder; `ccrc uninstall` removes it, `--purge` or not |
| `~/.local/state/ccrc/settings-history.jsonl`, `settings-seen.json` | Settings history: each change of the Claude Code settings the phone shows, of the ccrc settings it sets (file folders, the VS Code switches) and of passkeys, from which device or found made on the laptop, with the values before and after. No `env` values or other keys; passkeys by device name only. The newest 300 within 180 days are kept. `settings-seen.json` holds the values last seen, to tell the laptop's changes |
| `~/.local/state/ccrc/*.json`, `turns/`, `cli/`, `doctor/` | Working state: archived, unread, muted and hidden sessions, hidden and muted folders, sessions brought back from VS Code's archive, recent remote activity, start settings, model and context window lists, the last compatibility check, cut-off turns |
| `~/.local/state/ccrc/term-host.json` | The running terminal host: its process, the version folder it runs from, its protocol, socket and systemd scope; removed when it ends |
| `~/.local/state/ccrc/term-host.log`, `term-host.log.1` | The terminal host's log (no terminal content); past 1 MB it moves to `term-host.log.1` when the next host starts |
| `$XDG_RUNTIME_DIR/ccrc/link.sock` | Wrapper and broker socket |
| `$XDG_RUNTIME_DIR/ccrc/term.sock` | Broker and terminal host socket |
| `$XDG_RUNTIME_DIR/ccrc/temp/<id>/`, `/tmp/ccrc-<uid>/temp/<id>/` | A temporary session, in memory or on disk: `work/` it starts in, `claude/` its own Claude Code folder (its rules as instructions, transcript, file checkpoints, copies of instructions and memory), `tmp/` its `TMPDIR` (Claude Code's own temporary files and background task output too), `layers/` the changes of tried-out folders, `applied.json` the files it applied, `policy.json` its rules, the boot it belongs to and the model, mode and effort it goes on with (0700). Removed when the session is ended and erased, and by `ccrc uninstall`; what an earlier boot left is removed when the broker starts, which looks only in a base folder of yours alone (0700) and takes back only folders laid out as it lays them out |

The config and state folders (`~/.config/ccrc`, `~/.local/state/ccrc`) are private to you (0700) and the files in them
0600; the install folder (`~/.local/share/ccrc`) holds code and Node.js and has the usual permissions. After changing
or revoking the API key, also delete the update and rollback backups that still hold the old one
(`~/.local/state/ccrc/backup/update-*`, `rollback-*`). Editing Claude Code's settings from the phone saves each change
at once and backs the file up next to it as `settings.json.ccrc-<time>.bak`, once per ten minutes of editing: the copy
from before ccrc first changed the file stays, and so do the last ten. ccrc's file viewer treats them as secret, as it
does the file. A setting changed from the phone shows what it was and what it is now in its row, with Undo, until you
leave the screen; the history button at the top of the screen lists earlier changes, those made on the laptop too, each
to undo, and can bring the screen's keys back to the first backup. An undo never overwrites a value changed since
elsewhere: it says so and leaves it.

## Security model

- **Tailnet only.** The broker listens on `127.0.0.1`. The phone reaches it through `tailscale serve`, which offers it
  over HTTPS inside your tailnet only (not Tailscale Funnel). Nothing is exposed to the internet.
- **Device allowlist.** A request through `tailscale serve` is let in only when its tailnet address belongs to a
  device of your tailnet whose MagicDNS name is in `allowedDevices` (looked up with `tailscale status`; machines shared
  in from other tailnets never match). `ccrc setup` offers only the phones of the Tailscale user the machine belongs
  to for it, and `--yes` adds one only when there is exactly one. Requests from the machine itself need `allowLocal`;
  ccrc calls them `local`, and a tailnet machine named `local` is never let in. A request without the tailnet address
  `tailscale serve` adds (`X-Forwarded-For`) counts as the machine's own only when its Host is `localhost`, a loopback
  address, or the name the broker listens on (`host`, when it is a name such as `ip6-localhost`). `tailscale serve` set
  up to pass TCP on (`--tcp`, `--tls-terminated-tcp`) adds none, so the broker
  cannot tell what it passes on from the machine's own requests: it refuses (HTTP 403) those that give the machine's
  tailnet name or tailnet IP address as their Host, as a browser does, but a client that sends a loopback Host such
  as `localhost` gets in as the machine with the password alone, past the device allowlist and the passkey. Do not
  pass TCP on; use the HTTPS proxy `ccrc setup` sets up. `ccrc setup` and the status screen warn of TCP that
  `tailscale serve` passes on to the broker. A program on the machine can pass its request off as coming through
  `tailscale serve`, so `allowLocal: false` does not keep out other users of the machine; the login does.
- **Login.** An ID and password, stored as an Argon2id hash. After five failed logins, logins lock for 5 minutes,
  doubling up to an hour, also across restarts; logins sent at once count one by one. Passwords are checked one at a
  time, and a login that finds eight checks waiting is refused as locked without one. The session cookie is HttpOnly,
  Secure and SameSite=Strict; POST requests and WebSockets have their Origin checked, scheme included (https through
  `tailscale serve`, http on loopback), and pages carry a Content
  Security Policy. Every request has to name this machine in its Host, on any port: an IP address, `localhost`, the
  `host` the broker listens on, or the MagicDNS name `tailscale status` last gave for it. Any other host name gets
  HTTP 403, so a web page whose own name was made to lead to this machine gets nothing, and neither does a proxy
  other than `tailscale serve` that passes on another name.
- **One remote login at a time.** Signing in on another device or window asks first and then ends the other login.
  The login ends after `leaseIdleMinutes` without activity.
- **Passkey (optional).** A phone can register a passkey (WebAuthn, user verification required, so Face ID or the
  phone's passcode) for the host name it opens ccrc at. Registering and removing one asks for the password again. On
  the machine, `ccrc passkey reset` and `ccrc passwd` end the current remote login, and `ccrc passkey remove` ends it
  when the removed passkey's device logged in or confirmed the login, or that passkey confirmed it last. Once
  one is registered, every remote login is confirmed with a passkey when it starts and again after `passkeyHours`;
  until then the broker answers nothing but the confirmation and logout (HTTP 401 `passkey_required`, and an open
  WebSocket is closed with code 4003). As with Claude's own trusted devices, each device enrolls once: an allowed
  device with no passkey of its own registers one in place of the confirmation, after the password, and from then on
  confirms with it. Until it has, such a device is kept out by the password alone, so list in `allowedDevices` only
  the devices you use. Logins on the machine itself are never asked. The broker checks each answer itself with Node's
  crypto: a challenge good once, for that login, for five minutes; the page's origin and host name; presence and
  verification; the signature (ES256, EdDSA or RS256); and a sign counter that goes up where the authenticator keeps
  one. It asks for no attestation. A lost passkey is removed on the machine with `ccrc passkey reset`.
- **Recent passkey.** Adding a `fileRoots` folder, or a folder to Claude Code's `additionalDirectories` on the
  settings screen (by a change, an undo or the first backup), from a remote device needs that device to have confirmed
  the current login with a passkey within `stepUpMinutes` (HTTP 403 `step_up_required` otherwise); the phone then asks
  for Face ID and tries again. The broker decides, by the login and the device that confirmed it. A remote device
  with no passkey of its own, also when none is registered at all, registers one first (password, then Face ID),
  which confirms it; a device that has one confirms with it, and registering another confirms nothing. The machine
  itself is never asked. Removing a folder asks for nothing.
- **No remote bypass.** The phone cannot switch any session to `bypassPermissions`: the broker refuses it, and the
  wrapper refuses any request or answer that would. The wrapper accepts only an allowlist of control requests from
  the broker. Nor can the settings screen make it the default permission mode, by a change, an undo or the first
  backup: those write back only the modes the screen offers. A terminal is the one way past Claude Code's permissions,
  and it is yours to open: with `terminal` on, a window that may use terminals runs any command as you (below).
- **Terminals.** Off unless turned on on the machine (`terminal`, which no phone API writes). A window uses them only
  while it is the window in use (one whose own connection dropped keeps its terminal connections until another window
  takes its place), its login holds, its device is in `allowedDevices` (and `terminalDevices` when set), and, from a
  remote device, within `stepUpMinutes` of a passkey confirming its login when it connects, opens one or starts its
  shell again. An open connection attaches to any terminal until it closes. Losing the window, the login, the device
  or the setting closes the window's connection only: a terminal lives on until it is closed, idle for
  `terminalIdleHours`, or the setting is turned off. The host's socket is 0600 in a 0700 folder of yours, and only the
  host holds the terminals' pseudo-terminals: the broker, the sessions it starts and the other terminals' shells get
  none of them. Any program running as you can still reach every terminal through that socket, read its screen and
  type into it, as with tmux or VS Code's terminals: a Claude session you let run commands, or another terminal's
  shell, among them. A Claude session can already run any command you allow it, `ccrc config set terminal on` among
  them, so the setting keeps the phone's API from turning terminals on, not a session the phone asks to.
- **Files.** The file viewer and the file explorer open files by one rule. Over a conversation: the session's own
  folders (the one it started in and Claude Code's `additionalDirectories`, from your settings and from the
  `.claude/settings.json` and `.claude/settings.local.json` in the session's folder), the folder it last worked in,
  the files its Claude Code read or wrote without an error and their folders, and the folders in `fileRoots`. From the
  session list: the `roots` new sessions start in and `fileRoots`. A folder a file root could not be (`/`, the home
  folder or one holding it, Claude Code's or ccrc's folders) opens whole only as a session's own folder: a file read
  there opens alone. On a device that may open a terminal now (`terminal` on, a device [terminals](#terminals) let in,
  and a remote one within `stepUpMinutes` of its passkey) the whole home folder opens too; past `stepUpMinutes` the
  phone confirms the passkey first. A temporary session opens its own folders and those it was given only. Anything
  else answers "denied", whether it exists or not, and a path of more than 128 parts "too deep", in the explorer, the
  viewer, the editor and file management alike. While a session runs, its Claude Code reads the files in its own
  folders under its own read rules; the broker reads the rest and checks again the file it opened. A link to a folder
  opens its `index.html`, or else the folder in the explorer; the full-screen viewer of a sheet or a temporary session
  lists it instead (hidden and secret entries left out, 1,000 at most). The explorer lists dot files but not `.git`,
  2,000 at a time, marks what git sees changed, added or untracked (git runs without the repository's hooks, fsmonitor
  and filter drivers, and reaches no remote), dims what `.gitignore` leaves out, shows a link that leads outside the
  rule without opening it, and searches names and text under a folder (200 hits, 5 seconds). Secret files (`.env*`,
  key files, `.ssh`, `.gnupg`, cloud and package-manager credentials, Claude Code's settings and credentials, ccrc's
  config and state folders, `/proc`) are blocked for every session, also for files Claude sends to the phone, for `@`
  suggestions, for the lines of the changes sheet's git view and for the Git tab's commits; both also show the lines
  of files inside the session's folders only. Where a secret of the home folder leads when it is a link (into a
  dotfiles folder, say) is secret too, for a link right in the home folder, in a folder that holds the secrets above
  (`~/.config/gh`, Claude Code's folder, say) or right in a secret folder (`~/.ssh`), within a second of a change;
  where a link deeper down or elsewhere (a project's `.env`, say) leads is not. A link onto a network or FUSE mount
  other than the home folder's counts as far as the mount, and a folder on one is not looked through. The Git tab
  reads the repository the session's folder belongs to and those the broker finds under that folder (by a path with no link in it), never one
  the request names otherwise, with no write command. Known limit: a session folder's own settings decide its own
  folders as they do for its Claude Code, so a repository whose `.claude/settings.json` names a wide folder in
  `additionalDirectories` (`/`, say) opens all of it in that conversation's files tab, but for ccrc's runtime and
  temporary-session folders, which open only from a temporary session's own folder there. Look at the settings of a
  repository you did not make before you open its conversations' files from the phone.
- **Editing files.** The phone writes a file only where the file rule above opens it (the whole home folder under the
  same conditions, a recent passkey included), and only a regular file of 1,000,000 bytes at most, UTF-8 text, that
  you may write in a folder you may write. A link writes the file it leads to when that file may be written too, and
  stays a link. Never written, by the path asked for or by the real one: secret files, anything in a `.git` folder,
  ccrc's folders (config, state, data, runtime, temporary sessions) and its service unit, Claude Code's folder
  (`CLAUDE_CONFIG_DIR` and `~/.claude`, `~/.claude.json` among the secret files), `.claude/settings.json` and
  `.claude/settings.local.json` in any folder, VS Code's user folder, `.vscode/settings.json` and `*.code-workspace`.
  These hold who may connect and what may run (allowed devices, passkeys, terminals, a default mode of
  `bypassPermissions`), so only the machine changes them and the phone only shows them. Nor is a file they lead to
  through a link written: one a link directly in those folders points to (a settings file kept elsewhere and linked
  in), or one `.git`, `.claude/settings*.json` or `.vscode/settings.json` points to from a folder above the file or one
  the file rule opens. Links deeper in those folders or in other folders, a `*.code-workspace` link and a `.git` file
  naming a repository folder called otherwise are not followed back. On a mount the kernel reports as FAT (vfat, msdos),
  NTFS or SMB, where a file also answers to its short 8.3 name (`CLAUDE~1`, `APP~1.COD`, `ENV~1`), a path with a part
  shaped as such a name is refused as a secret file is, whatever it stands for. A temporary session's files only show
  too. The editor opens and writes files itself, so a session's Claude Code read rules, which the viewer follows in the
  session's own folders, do not apply to it. A save names the SHA-256 of the bytes the editor opened, and the broker
  writes only while the file still holds them: a temporary file in the same folder takes the text with the file's line
  ends (all CRLF when at least half of them were, which the editor tells when they were mixed), byte order mark and
  permission bits (not setuid, setgid or sticky),
  reaches the disk and takes the file's place in one rename, after the file is checked once more. Otherwise the answer
  is HTTP 409 with what the file holds now, which the phone merges and saves over. Right before the rename the broker
  looks again at where the folder it holds is, and writes nothing in a folder moved since its check (into `.claude`,
  say); a folder moved in the instant between that look and the rename still takes the save along. A change made
  between that last check and the rename is lost, and a broker stopped in the middle of a save may leave its temporary
  file (`.ccrc-save-*.tmp`) beside the file, which the next save in that folder removes once it is an hour old
  (not on a network mount).
  Replacing the file also breaks its hard links (their other names keep the old text), and the file becomes yours with
  none of the old one's extended attributes or ACLs. The audit log records each save with its path, size and outcome,
  never the text.
- **Managing files.** The phone makes, renames, deletes and brings back files and folders, and shows and restores a
  file's earlier versions, only where the editing rule above lets it write (the whole home folder under the same
  conditions), judging the path asked for and the real one, both names of a rename, and a deletion as a change. A
  folder is renamed or deleted only when nothing in it, looked through without following links or entering another
  file system (200,000 entries within 5 seconds), is secret or lies in a place the phone never writes, also under the
  name it would take; the refusal tells that such a thing is in it, not where. Never renamed or deleted: the folders
  files open from (the session's folders, `fileRoots`, the folders new sessions start in), the home folder, a folder a
  Claude Code session runs in now, a folder holding one of them, `.git`, a folder with `.git` right in it (a
  repository's or worktree's own folder), and a mount point or a folder holding one, which is not brought back from
  the trash either; nothing is made, renamed or deleted in a temporary session, and a name that is or would become
  secret (`a.txt` to `.env`, or back) is refused. A link is renamed or deleted as the link itself, in a real folder the
  rule opens, but one named `.git`, `.claude` or `.vscode` stays, as does a folder holding one, and where such a link
  leads to a repository or to settings not made yet, nothing is made or moved there. The broker holds the folder open
  and works through it: a new thing never replaces one there and gets the permissions your umask leaves, a rename stays
  in its folder and refuses a name taken, even a moment before (a file moves as a hard link the name refuses, a folder
  into an empty one made under the name), and a deletion moves the thing into the trash (`~/.local/state/ccrc/trash`,
  0700) by one rename, never a copy, so a thing on another file system is not deleted. What is deleted goes after 7
  days, links as links, never leaving its own file system. A thing brought back takes a free name when its own is
  taken and makes its folders again only inside a folder files open from. Before ccrc writes a file it keeps what the
  file held (20 versions a file, 30 days, 100 MB in all) by the file's real path, so a rename takes them along, a
  deletion takes them into the trash and a restore back, and a file renamed onto a name never shows those another file
  left there; changes made elsewhere are not kept. The committed version of a file git tracks is
  read by object name with `git cat-file`: no hooks, fsmonitor, filters or textconv, no fetch and no optional locks.
  The trash and the history are ccrc's state, which the file viewer never opens, and they show only what lies, or lay,
  where the place's rule opens for that device now; bringing something back is judged again. As with a save, the folder
  held is looked at again right before the step, and a folder moved in the instant between still takes it along. Only
  on a file system without hard links is a file made under a name between the check and a rename or a restore
  replaced; what appears in a folder after it was looked through goes with it. The audit log records each with its
  path, size or counts and outcome, never contents.
- **File roots from the phone.** The phone adds a `fileRoots` folder only after a recent passkey (above) and only
  when, as written and as the folder it really is (links followed, `..` resolved), it is a folder that exists and is
  not `/`, the home folder or one holding it, Claude Code's folder or ccrc's config, state or data folder, in one or
  holding one, nor a secret folder; the reason for a refusal shows under the entry line. The path as written is
  judged before the passkey is asked for, the folder on disk after. The broker judges each entry again whenever it
  opens a file, so a link swapped afterwards for a wide folder only leaves the entry out; one on a network or FUSE
  mount is judged by its path where it is only listed, opens nothing while the mount does not answer, and is refused
  as not responding when added then. The change is written into `config.json` in place of the list the file holds at
  that moment, with the other keys as they are, and only while the file still reads as it did, so an edit made on the
  machine meanwhile stays. Claude Code's `additionalDirectories`, which every session opens whole as its own folders,
  take a folder from the settings screen (by a change, an undo or the first backup) under the same rules, except that
  one not made yet is judged by its path; the reason for a refusal shows in the list's row, and the folders already
  listed are left as they are.
- **HTML pages.** A page opens in a sandboxed frame whose origin is opaque, so it reaches no cookie, storage or screen
  of the app and cannot move the app elsewhere (Safari still lets it step the app back through its history, as the
  back gesture does); it runs its scripts but opens no window or dialog and starts no download. It is served from
  `/api/view/<key>/<path>`, which needs no cookie: a key the phone asks for, good only for the device and login that
  asked, while the phone renews it and two hours at most, and given up when the viewer leaves the page. A page reads
  only its own folder and below, within the session's folders, `fileRoots` and the folder of a file Claude sent; a
  page whose folder is `/`, the home folder or one holding it, or is, lies in or holds Claude Code's folder
  (`CLAUDE_CONFIG_DIR`, else `~/.claude`) or ccrc's config, state or data folder, reads only itself. What it asks for
  from elsewhere is not read, and a line under the header says how many. Its links leave it only through the app,
  which opens a linked file with a key of that file's own. The page's Content Security Policy lets it load only what lies under its own
  key, so it cannot reach the API, another key or another site, nor submit a form; the app's own policy
  (`frame-src 'self'`) keeps the frame from moving to another site, and the broker answers a frame with viewed pages
  only. "Open in browser" shows the page the same way, in a frame of a page that runs nothing. Pictures, scripts, styles, fonts and media from the web
  stay blocked until "Load" is tapped for that page, which is never remembered; then their sites see the page's
  requests and their scripts read what the page can. **What a page can read, it can send out, even before "Load"**:
  its scripts reach the web through what no Content Security Policy covers (WebRTC, for one), and a web link it fills
  in goes out on a tap. So the page's folder, not the blocking, bounds what a page you open can expose: open a page
  you do not trust only from a folder that holds nothing private.
- **Sessions open elsewhere.** The phone's text reaches a session open in another program only through that session's
  own inbox socket, which has to be yours, in a folder only you can open, and is checked before each message. It goes
  as a message from another session, with the peer token Claude Code publishes for its sessions, so Claude Code's rules
  for those apply: it approves nothing, runs no command and changes no settings, and a session that skips permission
  prompts holds it.
- **Temporary sessions.** Claude Code starts in an empty folder of the session's own (in memory under
  `$XDG_RUNTIME_DIR`, or on disk under `/tmp`) with a Claude Code folder of its own (`CLAUDE_CONFIG_DIR`), so it reads
  none of your settings, hooks, plugins, MCP servers, instructions or memory unless its rules copy them in, and its
  transcript stays in its folder. Its file tools may not read or write outside its working folders
  (`blockReadsOutsideWorkingDirectories`, `blockWritesOutsideWorkingDirectories`), its commands run in Claude Code's
  sandbox with no way out of it (`allowUnsandboxedCommands: false`), and the folder of your sign-in is hidden from them.
  Besides your home folder, which the sandbox hides, its commands do not see the places every program of yours shares:
  the runtime folder (`$XDG_RUNTIME_DIR`, with other temporary sessions), `/tmp` and `/var/tmp`; Claude Code's own
  temporary files go to the session's folder (`TMPDIR`). They see, read only, the broker's own Node.js and the folders
  of your `PATH` that lie in your home folder (never one holding or lying in your sign-in, Claude Code's or ccrc's
  folders or a secret), so `node`, `npm` and your tools run. Their network proxy does not reach this machine
  (`localhost`, loopback and its own addresses). Folders given to it are read where they lie, with their secret files,
  `HANDOFF.md` files and memory folders blocked by name in any case, and a folder's `.git` hidden too when git keeps a
  blocked file there; your Claude Code folder and ccrc's folders are always blocked. Its instructions start with its
  rules; the copies of yours are read only where they lie (your Claude Code folder for your own, the folder given for
  its own), never through a link, a blocked name or a record of Claude Code's sessions. A tried-out folder gets a layer
  of the session's own laid over it at the same path, in user, mount and process namespaces only the session's process
  sees, made by bwrap with no capability left once Claude Code starts: the session changes the layer and the folder stays
  as it is. Claude Code and the launcher run no program from a tried-out folder or the session's own: `PATH` holds none
  of these folders and no relative one, no other variable names a place in them, and a session whose Claude Code lies in
  a tried-out folder does not start, nor one trying out a folder that a startup file of your shell lies in or is reached
  through, as Claude Code runs those outside the sandbox. Files leave the session (copied out, applied, shown as a diff
  or a patch) only once its Claude Code has stopped, read without following a link on the way. Changes reach the folder
  only when you apply them from the phone, file by file: never a link, never through a linked folder, never the files
  of `.git`, and a file changed in the folder meanwhile only when you insist. The session's folder goes when it is ended
  and erased, or at the next boot. The broker takes back at start only sessions in a base folder of yours alone, laid
  out and ruled as it makes them. What
  stays and what this does not prevent:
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
  - Blocks go by name: another copy of a blocked file (a backup, a file of another name, git's history of a folder
    whose git does not keep the file now) is not blocked.
  - Commands see your `~/.gitconfig` (name and email), which Claude Code's sandbox shows for git, and the tool folders
    above, read only.
  - With MCP on, your MCP servers run outside the sandbox, and what their tools do is not held to the session's rules.
  - Claude Code runs your shell's startup files outside the sandbox each time it starts: what they in turn read or run
    from a tried-out folder (such as `~/.cargo/env` while `~/.cargo` is tried out) runs as the session left it.
  - Commands share System V shared memory and message queues with your other programs, unless the session tries out a
    folder, and can use the kernel keys the broker's session keyring holds or links (your user keyring under systemd).
- **Audit log.** Logins, failed logins, denied devices (a line a minute per address, or per reason for a request without one, and past 256 addresses one line for the others, counting the requests refused),
  messages sent, answers, mode and model changes, file reads and
  saves, git changes and commit diffs read (with the repository, when it is one under the session's folder), side
  questions, conversation exports, new sessions, forks, hand-overs to VS Code and turns the broker ran on after VS
  Code closed, the phone's changes to `vscodeArchive` and `continueAfterVscode`, MCP sign-ins (by server, never the
  address they end on), passkeys registered, confirmed, refused and removed, `fileRoots` folders the phone added,
  removed or was refused (with the reason; also a folder refused for Claude Code's `additionalDirectories`), and
  terminals opened (and the folder they opened in), attached to, closed (by whom or why, how long they ran, bytes in
  and out) and refused are recorded in `audit.jsonl`, without message contents or anything typed into or shown in a
  terminal.
- **Local socket.** The wrapper socket and the terminal host's socket are 0600 in a 0700 folder owned by you; both
  sides check this, and neither falls back to a shared folder such as `/tmp`.
- **Secrets.** The API key is passed only to broker sessions' Claude Code as `ANTHROPIC_API_KEY`, and never written to
  logs, the audit log, the screen or API answers. Notifications carry the session title and the kind of request only,
  besides the ids of the sessions the app icon counts, unless "Show tool names" is on for the device: then also the tool
  or file name, or the text of a notification Claude sends.
- **The phone's copy.** So that recent conversations can be read while the machine is off or out of reach, the phone
  keeps the end of the last ones it showed in its browser's storage (IndexedDB, 160KB each at most), and the app
  itself in its service worker's cache. How many it keeps is the phone's setting (Account and security > "Kept
  automatically", 0 to 20, 5 by default). Up to ten sessions pinned with "Save offline" in the menu a long press opens
  (or a conversation's menu > More) stay besides them, saved at once and again each time they open (400KB each at most); which ones are pinned, with their
  titles and folders, is kept in the browser's local storage. Settings > Account and security > "Saved for offline"
  lists what the phone holds, with each one's size, to remove or unpin one or all. A conversation saved again goes on
  into what its last copy held before it. The copy holds what was said and tool calls by name and summary; tool input
  and output, diffs, command output, thinking and pictures are not kept. It shows read only, and only as long as the
  phone's login would last without activity (`leaseIdleMinutes` from the last request or message of the phone's that
  the broker took in, less a minute), and with passkeys no longer than the login goes before the next confirmation.
  A connected phone hears at once when the machine changes these times (`leaseIdleMinutes`, `passkeyHours`, or the
  last passkey removed with `ccrc passkey`).
  It is deleted on logout, when that time runs out (also from a screen showing it), when a passkey has to confirm the
  login, at once when the password is changed (on the phone, or with `ccrc passwd` while the phone is connected), and
  otherwise when the phone next reaches the machine and learns that its login ended (`ccrc logout`, a login
  elsewhere), that the password was changed or that the device is no longer allowed. The pins go with it each time.
  The phone's settings (Account and security > "Save conversations on the phone", on by default) turn it off and
  delete it. A lost phone that cannot reach the machine shows the copy to whoever unlocks it until the time runs out:
  run `ccrc logout` on the machine, and rely on the phone's lock. Taking the phone out of `allowedDevices` also ends
  its login, closing the app's open windows, and stops its notifications: the broker removes its subscriptions, and
  once allowed again the phone logs in and turns notifications on anew.

### What leaves your machine

- **Claude Code** talks to Anthropic's API as it always does; ccrc adds nothing to that.
- **New-release check:** a minute after the broker starts and then daily, `git ls-remote` to the repository updates
  come from (GitHub by default). GitHub sees the machine's address and the time; ccrc sends no version or identifier.
  `updateCheck: false` turns it off, `updateNotify: false` only the notification.
- **Notifications** go through the phone's push service (Apple's or Google's), encrypted end to end; they carry the
  session title and the kind of request (with "Show tool names" on, also the names and Claude's text described above),
  and the ids of the sessions left unread or waiting for an answer, by which the phone closes the notifications that no
  longer count. Each one also gives the push service, as the broker's contact (VAPID `sub`), the address the phone
  opened ccrc at (`https://<machine>.<tailnet>.ts.net:8443`), so Apple or Google sees this machine's tailnet name.
- **Tailscale** keeps its own connection to its coordination server; the phone's traffic to the broker stays on the
  tailnet.
- **The phone** keeps a copy of the end of the conversations it showed last (see "The phone's copy" above).
- **HTML pages in the viewer** load no pictures, scripts, styles or fonts from the web until you tap "Load" on one;
  then the phone fetches them from the sites the page names. A page's own scripts can still send what it reads in its
  folder through WebRTC, or through a web link you tap (see "HTML pages" above).
- **Installing and updating** fetch from GitHub, nodejs.org and the npm registry.

Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## Known gaps of the VS Code wrapper

- With a wrapper set, the extension skips its "still open somewhere else" check. ccrc covers it as described above:
  the session moves from a resting tab, and otherwise opens as a named copy with a line saying so. ccrc cannot ask
  first, so the extension's "Open here anyway" is not offered, and a tab the session moved from still shows the
  conversation as it was until it is opened again.
- A turn that goes on in the broker or in a reloaded window after VS Code closed in the middle of a tool call runs that
  call again from its start, as VS Code does after a reload: a command cut half way, such as a migration, runs twice.
- A tool call held back while a session moves from the phone to VS Code never starts on the phone; the turn in VS Code
  makes the call again, so your own PreToolUse hooks run twice for it.
- Reopening a conversation that ended in plan mode does not bring plan mode back.
- With `claudeCode.useTerminal` on, VS Code does not use the wrapper, and those sessions take text from the phone only
  as messages from another session (see [Sessions open elsewhere](#sessions-open-elsewhere)).
- A model changed on the phone shows in VS Code's model picker from the next reply; a message queued on the phone shows
  in VS Code once Claude Code takes it.
- Claude Code's dialogs show on the phone. The refusal dialog (go on with the fallback model or edit the message) and
  auto mode's billing notice are answered there through the wrapper of ccrc 0.8 or later; the usage credits consent
  is a billing choice and is answered in VS Code only. VS Code closes the refusal dialog itself unless its own
  experiment for it is on, and then the phone's card goes too.
- A message from another session that Claude Code holds back (it asks whether to deliver it) shows on the phone as a
  card to deliver it, always deliver such messages in that conversation, or drop it. In VS Code sessions this needs
  the wrapper of ccrc 0.8.6 or later, and the card does not show the message's words: VS Code does not ask Claude
  Code for them, and itself only says that a message is held.
- Signing in to an MCP server from the phone opens the sign-in page on the phone; its last page is Claude Code's
  redirect to the machine's `localhost`, which the phone cannot open, so its address is pasted back in the MCP sheet.
- Side questions from the phone, "Run in background" on cards and in the agent map, the changes sheet's git view as
  Claude Code sees it, the usage causes from the session's own Claude Code, the latest "/" list for a broker that
  connects again, MCP sign-ins from the phone, a session moving out of a tab where it rests, and Claude being told that
  its PushNotification reached the phone need the wrapper of ccrc 0.8 or later: a tab opened before an update keeps its
  older wrapper until it is opened again. Side questions asked from the phone do not show in VS Code's side panel.
- When removing ccrc by hand, remove the VS Code setting before the files (`ccrc uninstall` does this).

## Limitations

- The app's language covers its own screens: what Claude, Claude Code and your sessions write (answers, tool output,
  Claude Code's messages, session names) shows as written. English notifications give a usage limit's reset time as in
  the US (4:00 PM), since the broker knows the phone's language but not its region.
- Linux with systemd only; no macOS, WSL or VS Code Remote-SSH (remote windows need the wrapper setting emptied, see
  [VS Code](#vs-code)). VS Code's settings are looked for in `~/.config/Code`
  and its extensions in `~/.vscode/extensions`, as Microsoft's build keeps them: not Insiders, VSCodium or Code - OSS
  (Arch's `code` package; use `visual-studio-code-bin` there). With another build, setup skips the `vscode` step.
- One user per machine and one remote login at a time.
- A message from the phone, a new session's or a fork's first one too, holds up to 100,000 characters; attach longer
  text as a file.
- Sessions run on the machine, so it has to be on and online; while it is not, the phone shows only its read-only
  copy of the last conversations it showed. Sessions open in a terminal or another program take text from the phone
  only as messages from another session; their prompts, model, mode and turns stay there.
- In `apiKey` mode, commands Claude runs in a broker session (the Bash tool, for example) inherit Claude Code's
  environment and so can read the key.
- A request to approve with a text longer than 65,536 characters (a command, or a file to write) shows on the phone
  only in part, so the phone can only deny it. A VS Code session's can be approved in VS Code; a broker session's has
  to be denied (ask Claude to split it).
- A temporary session given a big folder starts each command later: before every command, Claude Code's sandbox goes
  through the folder once for each name it blocks (where ccrc was tried, about 5 seconds for 230,000 files and 25 for
  1.2 million). Give a session the folder it needs, not one that holds many projects.
- With VS Code's telemetry setting off, the Claude Code extension (2.1.312 and later) starts Claude with
  `DISABLE_TELEMETRY=1`, and Claude then fetches no feature flags and has no PushNotification tool. Those sessions send
  no Claude notifications to the phone; broker sessions do.
- The installer is new. ccrc has run daily on Ubuntu 24.04. On 2026-10-18 `install.sh` from GitHub installed v0.7.0
  over an existing 0.6 setup on Ubuntu 24.04: setup kept the settings, the phone's notifications and `tailscale serve`
  as they were, and moved only the service and the VS Code wrapper to the install. Installs on other distributions
  (Debian, Fedora, Arch, openSUSE) and on a fresh machine have not been tried yet.

## Development

```bash
git clone https://github.com/rjs0429/ccrc.git && cd ccrc
npm ci
npm run build        # the web app (served by the broker) and the VS Code wrapper's relay
npm run typecheck
npm test             # broker unit tests
npm run dev -w web   # Vite dev server, proxying to a broker on :8737
bin/ccrc serve
```

`bin/ccrc` and `bin/ccrc-wrapper` look for Node.js 22.18+ in `CCRC_NODE`, `<dataDir>/node/bin/node`, the install's
recorded Node, then `PATH`; without one, `ccrc` stops with an error and the wrapper runs Claude Code directly, noting
it in `wrapper.log`. VS Code started from a desktop, and the service, often have no Node.js on `PATH`, so in a checkout
link one: `mkdir -p ~/.local/share/ccrc && ln -s /path/to/node-v22 ~/.local/share/ccrc/node`. The broker runs from
its TypeScript sources (Node's type stripping); the wrapper uses the built relay while it is newer than its sources.

Running `bin/ccrc setup` from a checkout points the service and VS Code at that checkout; `deploy/install-service.sh`
runs only its service step, so it changes the service and not VS Code. To try a commit on an install instead, use `ccrc update --from <repo>[@<ref>]`.

GitHub Actions runs the same `npm ci`, typecheck, tests and build on Node.js 22 for pushes to `main` and `dev` and
for pull requests (`.github/workflows/ci.yml`).

When a change adds a config key, a state file, an outside tool or a path, update `ccrc setup`, the migrations in
`broker/src/config.ts`, this README and the CHANGELOG's Unreleased section together. Test data uses example values
only (`100.64.0.x`, `*.example.ts.net`, `/home/user`).

The phone app's text is written in Korean through `t()` (`web/src/i18n`), the Korean sentence being the key of its
English in `web/src/i18n/en/`; a place that needs other English for the same sentence uses `tc()` (`kc()` in a table
kept at module level). `npm test` fails on Korean left outside them and on a sentence without English, and
`node broker/test/i18n-scan.ts` lists them.

When you change `README.md`, `CHANGELOG.md` or `SECURITY.md`, change its Korean version (`README.ko.md`,
`CHANGELOG.ko.md`, `SECURITY.ko.md`) in the same commit.

## Versions

ccrc follows [Semantic Versioning](https://semver.org). Before 1.0, a new feature stage or an incompatible change
raises MINOR and fixes raise PATCH. Releases are annotated tags on `main`, and tags are never moved. The compatibility
promise covers the commands, the port, the minimum Node.js, the one VS Code setting line, the wrapper protocol
(`LINK_VERSION`) and the config and state formats; breaking it is listed under "Breaking" in
[CHANGELOG.md](CHANGELOG.md), with what to do, and `ccrc update` shows those lines before it asks.

## Releases

Each release tag has a GitHub Release on the [Releases page](https://github.com/rjs0429/ccrc/releases) with its
CHANGELOG section, the commands to install or update to it, and a link to the changes since the release before it.
They are made automatically: pushing a tag runs `.github/workflows/release.yml`, which runs
`scripts/sync-releases.sh` (notes from `scripts/release-notes.sh`). Tags with a `-` (`v0.8.0-rc.1`) become
pre-releases, and the highest other tag is marked latest. Pushes to `main` and a manual run of the workflow make any
release a failed run left out; releases that exist are left alone. A release has no files of its own beyond GitHub's
source archives: `install.sh` and `ccrc update` build ccrc on your machine from the tag.

From 0.7.2, release tags are signed with an SSH key listed in `.ccrc-allowed-signers` at the repository root, and the
workflow makes a release only when the tag's signature checks out against that file. That file is the one in the
tagged commit, so this does not stop someone who can push tags to the repository. What guards an install is
`ccrc update`, which checks each tag against the install's own copy of the file (below).

### Verifying a release

In a clone, with OpenSSH's `ssh-keygen` installed:

```bash
git fetch --tags
git -c gpg.ssh.allowedSignersFile=.ccrc-allowed-signers verify-tag v0.7.2
```

It prints `Good "git" signature for 79899760+rjs0429@users.noreply.github.com with ED25519 key
SHA256:7tvRIQuI7tARS7iihd3ezgTJycbqrIN8E9TPofkuAAw` and exits with 0; a tag without a signature, or signed by a key not
in the file, fails. Look for that line: git checks an OpenPGP signature against your GnuPG keyring, not the file
(`ccrc update` and the release workflow accept SSH signatures only). The file comes with the clone, so compare its key
with the signing key on the author's GitHub account (<https://api.github.com/users/rjs0429/ssh_signing_keys>); GitHub
also marks the tag Verified. If your git config sets `gpg.ssh.program` to a program that only signs, add
`-c gpg.ssh.program=ssh-keygen` to the command.

`ccrc update` does this by itself from 0.7.2: an install of 0.7.2 or newer holds `.ccrc-allowed-signers`, and
`ccrc update` fetches the tag without its files and checks it against the install's own copy of the file before
checking the files out and building them, and stops when it does not pass. That copy is the one in the version
`current` points at, else in the version running; when neither has it, or it is empty or cannot be read, `ccrc update`
stops instead of updating unchecked, and gives the command that brings the file back. The signature must check out, the
tag must have been signed under the name it was fetched as (a signed older release offered under a newer name does not
pass), and the copy must be at the commit the tag names. A copy of that version already in `versions/` gets the same
check before it is used, and the tag is fetched again when the copy does not pass. git checks with the `ssh-keygen` on
`PATH` and the file alone, whatever `gpg.ssh.program` or `gpg.minTrustLevel` your git config sets; `ccrc update`
leaves empty and relative entries (`.`, `node_modules/.bin`) out of `PATH` for everything it runs, so only its
absolute folders count. An update from 0.7.1 or older to 0.7.2 is not checked, as those versions have no such file;
check `v0.7.2` by hand as above if you want to. Without `ssh-keygen`, `ccrc update` on 0.7.2 or newer cannot check and
stops, with the command that installs it; `install.sh` installs it with the other base tools (and goes on with a
warning when it stays missing), and `ccrc setup` warns when it is missing. An `ssh-keygen` older than OpenSSH 8.2
cannot check SSH signatures either: `ccrc update` stops saying so, and `ccrc setup` warns about it beforehand.

## License and Anthropic's terms

ccrc is under the [MIT License](LICENSE).

ccrc does not include Claude Code or the Claude Agent SDK. Claude Code is Anthropic's software, not open source, and
ccrc runs the extension and CLI you installed without modifying them. `npm ci` fetches
`@anthropic-ai/claude-agent-sdk` from npm under Anthropic's terms. Your use of Claude Code, the Agent SDK and Claude
through ccrc is governed by your own agreement with Anthropic (the Consumer or Commercial Terms) and the
[Usage Policy](https://www.anthropic.com/legal/aup); see [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance).
Claude and Claude Code are trademarks of Anthropic, used here only to say what ccrc works with.
