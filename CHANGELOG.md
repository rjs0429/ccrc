# Changelog

English | [한국어](CHANGELOG.ko.md)

All notable changes to ccrc are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and ccrc uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html). `ccrc update` shows the sections between
your version and the new one, and the lines under "Breaking" separately.

## [Unreleased]

## [0.11.10] - 2026-12-23

### Added

- A chart Claude draws with Claude Code's chart tool (Easel) now shows as a picture in the conversation, past
  conversations included: lines, columns, bars, a share bar or small lines, in light and dark. Tap a chart over time to
  read its values at that time, or open the card for the call and its result; before, the phone showed only those, under
  the name `mcp__easel__chart`. The tool is now called Chart, in the agents' activity and exported conversations too. A
  chart that cannot be told for certain from the call and its result still shows as text.

### Changed

- A session the phone or VS Code ran now goes on in the permission mode it last ran in, however it ended and whether
  that mode is stricter or looser than the default in the settings, and with the Effort, Ultracode and Thinking off
  chosen on the phone. That holds for three days, and never for `bypassPermissions`. A VS Code session cut off together
  with the broker, as by a power cut, starts in the default mode. The chips of a stopped session show what it will start
  with. Before, one closed as idle, by a broker restart or by a crash, or left by VS Code in the middle of a turn,
  started again in the default mode, so a session in Plan could begin to edit files. The sessions the phone runs while
  you update to this version still do so once.
- A turn that ends while its subagents or a workflow still run is told as "Replied · still working in the background"
  instead of "Finished".

### Fixed

- Jobs Claude had scheduled in a session (CronCreate, or `/loop`'s ScheduleWakeup) did not run once it was closed as
  idle. Its process now stays while a job waits, those a resumed session takes up again included, and `ccrc update`
  counts it as at work.
- The end of background work sent from the phone was not told when it took more than two hours, nor was the end of
  `/code-review` and other commands that run in an agent of their own, which did not leave the session unread either.
- With several messages Claude Code did not receive, sending one of them again took the others out of the conversation.
- Text that came back late, from a message taken back with "Don't send" or from a rewind, went into the message box of
  whichever conversation was open by then, and a rewind replaced what was written there. It now goes to its own
  conversation, and no longer takes the keyboard from another field you are typing in.
- A queued message taken back was lost when the connection dropped before the answer. The phone now asks again once it
  is connected.
- An approval, a refusal or an answer tapped on a connection that had already died was lost without a word. It is now
  sent again if the phone is back within a minute and the request still waits. A stop is not sent again; the phone says
  that it may not have gone through.
- Marking a conversation as unread, forking it or rewinding it could close or replace another screen opened before the
  answer came. That screen now stays, and a notice opens the new session.
- Forking at a conversation's first message, or rewinding to it, threw away what was being written on the new-session
  screen. The text now stays below that message, and the attachments stay too.
- Turning the phone sideways while reading near the end of a conversation jumped to the bottom.
- A conversation compacted before was opened and exported without a word about its earlier part. It now starts with
  "Conversation compacted", and an exported file says that the conversation before that is not in it.
- On a question that takes one answer, an option picked first and an answer typed after it were sent joined. The one
  touched last now counts, and a second tap on an option clears it.
- What was typed or picked on a question, a refusal, a plan comment or an MCP form was lost on a look at another
  conversation, or when the app reloaded itself for a new version. It now stays, and the app waits with the reload.
- The question card did not show the previews of its options, nor that several may be chosen.
- With a folder chosen, the chips above the session list counted the sessions of every folder.
- "Mark all as read" left temporary sessions unread, and was missing when only they were unread.
- Several lines pasted into the terminal's input line ran together into one, which could be another command. They now go
  to the shell as one paste and wait there for Enter. A program that takes no such paste gets nothing, and a notice says
  to turn on Direct.
- A terminal shown again could have its cursor in the wrong place and its mouse mode and scroll region lost, so that a
  tap in htop changed a process's priority. A shell started again after a full-screen program could stay on that
  program's screen. This and the next fix work from the next start of the terminal host. It ends a minute after the
  terminal list is empty; an ended terminal stays in the list for an hour unless you close it.
- A terminal ended as idle right after the machine woke from a sleep longer than `terminalIdleHours`. Time asleep no
  longer counts.
- A tap on a file path in the terminal could open the file tapped before it on the same row, and a path broken over two
  rows opened nothing or a file that does not exist.
- With a Korean keyboard up, ctrl and alt on the terminal's key bar did nothing to the letters. They now take the
  letter's key: ctrl and ㅊ send Ctrl+C.
- "Copy last output" could copy only the part on the screen and say that it had copied the output. It now says which,
  and leaves out the rest of a long command line.
- The changes sheet showed nothing but a rebase under way after a rebase whose last commit was skipped
  (`git rebase --skip`).
- Searching file contents and showing changes came out empty or altered where git's config sets `submodule.recurse`,
  `grep.fullName`, `grep.column` or `diff.suppressBlankEmpty`.
- `@` did not find files whose Korean or accented names are stored decomposed, as those from a Mac are.
- After `ccrc config set port` the phone's address still led to the old port, and `ccrc setup` advised another HTTPS
  port, which changes that address. The command now says what a new port needs (a restart, then
  `ccrc setup --only serve`), and setup names the command that frees the address.
- The daily look for a new version did not count the time the machine sleeps, so a laptop used a few hours a day could
  hear of a release days late.
- An install or update also downloaded the Claude Code for musl systems, about 0.4 GB that glibc systems do not use.

### Security

- The request card of a Bash command did not show that it runs in the background, its time limit, or an input this
  version does not know. It now does.
- A line break or a tab inside an address on a request card looked like a space, while the address that opens leaves it
  out: `https://good.example` and `.evil.example` on the next line are one host. The card now writes such characters
  out.
- `ccrc passkey reset` and `ccrc passkey remove` ended as if the remote login were over when the login file was damaged,
  and so did they and `ccrc logout` when it was missing while the broker ran, though a phone could still be logged in.
  They now say so, name `ccrc passwd`, and exit with 1.

## [0.11.9] - 2026-12-22

### Changed

- Two English labels: the activity log's "3 git-ignored files and folders deleted" on a removed worktree (was "3 files
  and folders git ignores deleted"), and "Replaces every match" on an edit (was "Every match changes").

### Fixed

- While Claude Code waited to send a failed API request again, or for a usage limit to reset, the phone showed only
  "Working…". The conversation now says why it waits and when it goes on: the seconds left and which try it is, or the
  limit and when it resets.
- On an iPhone, a conversation opened from its notification as the app came back could stop well above its newest
  messages. It now goes to its bottom at once.
- On an iPhone, when the keyboard went down and came up again (back from another app, or a tap on the message box after
  a screenshot), a conversation at its bottom could jump up by about the keyboard's height and stop following new
  messages. It now goes back to its bottom at once.
- When messages queued while Claude worked went in as one prompt, the last of them showed the text and files of all, so
  the earlier ones showed twice. Each now shows once, as it was sent.
- Rewinding files did not say how many stay as they are because Claude Code had failed to back them up, and counted them
  as links afterwards. The rewind sheet now warns before, and counts them on their own after (with Claude Code 2.1.353
  or later, which tells their number).
- When the broker restarted while a message of photos alone was waiting in the queue, giving the photos back also added
  an empty line to the draft and moved the focus to the message box. Only the photos come back now.
- Listing, comparing, applying or making a patch of a temporary session's changes stopped the whole broker while the
  folder they belong to lay on a network mount that did not answer. The phone is now told that the folder is not
  responding, and the broker goes on.
- Applying, copying or making a patch of more than 500 files of a temporary session at once failed as an invalid
  request. The phone now sends them 500 at a time.
- Removing a worktree could lose a change without asking: where git's config sets `core.trustctime=false` or
  `core.checkStat=minimal`, a file edited to the same size with its time set back did not count as changed. It now
  counts whatever the config says.
- Removing a worktree that had a changed file also deleted, without a word, commits and edits that only the submodules
  checked out in it held. A worktree whose submodules were checked out is no longer removed from the phone, as git does
  not remove one without `--force`; the phone says why and how to remove it on the computer.
- A device taken off `allowedDevices` with the app open got a login form with a broken icon, which answered a login with
  "HTTP 403". It now reads that this device cannot connect, and gets the login form back by itself once it is allowed
  again.
- A request refused for the page's address or its device showed the codes `unknown_host` and `not_allowed`. It now reads
  in the app's language.
- A page left open while ccrc was updated could fail on a value of the new version it has no text for: a file's history
  took the whole files screen down when one of its versions was kept for a reason the page did not know. Such a value is
  now left out.
- With an empty or unreadable `.ccrc-allowed-signers` in the install, `ccrc update` refused a release only after
  fetching it, in words that blamed the release's signature. It now stops before fetching, as it does without the file,
  says what is wrong with it, and gives the command that brings it back. Running `install.sh` again, as it advised, does
  not.
- `ccrc setup` wrote a `PATH` folder with a line break in its name into the service unit as it was, which broke the
  unit's `PATH` line, and systemd ignored it. Folders with control characters in their names are now left out, and setup
  names the `PATH` entries it leaves out, relative ones included. A unit already in place is not rewritten.
- On a computer, resizing a request card's text field by its corner held the buttons of every request card for 0.7
  seconds.

### Security

- A permission request could read as another command than the one it runs. The phone's cards drew some characters as
  they are: ones that change the order text shows in (such as `U+202E`), ones that do not show (a zero-width space, tag
  characters, a joiner between plain letters), and ones that end a line for a program but not on the screen (`U+2028`, a
  lone carriage return). Request and tool cards now write each as `⟨U+202E⟩`, and a permission request that has one says
  so and puts Deny first. Only what the screen shows changed: the command runs, and an answer goes back, as Claude Code
  asked it. A plan, drawn as Markdown, only says that it has such characters.
- The phone's 0.7-second hold on request cards took every move in a frame of your own scroll for that scroll, so a card
  that grew or was pushed in the same frame was not held. Now only a shift of every card alike passes as your scroll.
- A MultiEdit request now marks each of its edits that changes every match in the file, as an Edit request does.
- `ccrc passwd`, `ccrc logout`, `ccrc passkey reset` and `ccrc passkey remove` could say that the remote login had ended
  while it went on: a save of the running broker that fell around the command's put back the login, and for `ccrc
  passwd` the old password too. They now watch for half a second that the file keeps the change, and make it again when
  it does not. When it never holds, they stop with an error that says what to do.
- A login with the old password whose check was still under way when the password was changed could go through after the
  change. It is now refused.
- `ccrc setup` and the status screen did not warn of TCP that `tailscale serve` passes on to the broker by the other
  names hosts files give loopback (`ip6-localhost`, `ip6-loopback`, `localhost4`, `localhost6`). They now do.
- Dependencies with known vulnerabilities are updated. ccrc's own use reached one of them: a logged-in device could grow
  the broker's memory with WebSocket pings (`ws`).

## [0.11.8] - 2026-12-21

### Fixed

- On an iPhone, Safari could take the message box and other text fields, such as a session's name and the folder
  search, for parts of a contact form and offer contact AutoFill in them: the bar over the keyboard said "AutoFill
  Contact", and the keyboard suggested the person's own name and addresses instead of words. Text fields are now
  marked as search fields, which Safari offers no contact AutoFill in.
- Right after the broker restarted, requests that came by the computer's tailnet name while the broker was still
  looking that name up were refused, so the phone could meet an error as it connected again. They now wait for the look.
- iOS 27.2 shrinks the whole page for the keyboard when the page asks for it, as ccrc's did. With the keyboard up, the
  screens took their landscape layout (the home header's tabs broke into two lines, its search box shrank to the icon,
  and the message box grew shorter), and the message box stood a home indicator's height above the keyboard. The page
  no longer asks, so the keyboard covers its bottom as on earlier iOS versions, and only a screen that is wide as well
  as short takes the landscape layout.
- On iOS 27.2, a screenshot taken with the keyboard up took the keyboard down but left the screen laid out for it until
  the next touch: the composer halfway up, an empty space below, and the bar that sits over the keyboard on its own at
  the bottom. The screen now lays out without the keyboard as the screenshot opens; the bar is iOS's own and stays.

## [0.11.7] - 2026-12-14

### Changed

- The activity log now says why it refused a request that has no tailnet address, and counts such refusals by why: this
  machine while `allowLocal` is off, a request not through `tailscale serve` (with the Host it named), or a connection
  from an address other than loopback (by that address).
- Refused requests from ever new addresses (a program on this machine can forge them) each added a line to the activity
  log. Past 256 addresses told within the last minute, the others now share one line a minute.
- The activity log now says why the broker removed a push subscription (a device no longer allowed) and whose it was.
- The activity log now names a folder refused for Claude Code's `additionalDirectories` as such, apart from a refused
  `fileRoots` folder.
- The activity log's line for a removed worktree now also counts the files and folders git ignores that went with it.
- A long command on a permission card (Bash, Monitor, the notebook tool's code) now says its size below its box, so its
  end is not missed.
- The editor now says when a file mixes line endings, which a save writes all one way.
- Each line of `term-host.log` now starts with the time and the host's process ID, as in `wrapper.log`, from the next
  time the terminal host starts.

### Fixed

- `ccrc status` stopped with an error, and the phone's status screen did not load, when `update-check.json` had a number
  where the error or the newest version goes (a hand-edited file, say). Fields of another type than ccrc writes now read
  as missing.
- The list `ccrc uninstall --purge` asks about named the state folder as "state and logs" only. It now names the trash
  (what was deleted from the phone, which can be restored for 7 days) and file history that go with it.
- `ccrc update` refused a tag signed with a key `.ccrc-allowed-signers` does not list with ssh-keygen's own words,
  `Good "git" signature with … / No principal matched.`, which read as if the signature were fine. It now says the tag
  is signed with that key, which is not in the file.
- A VS Code `settings.json` that starts with a byte order mark (left by some editors and sync tools; VS Code reads it
  fine) stopped `ccrc setup` and `ccrc uninstall` with "cannot read it at line 1, column 1", and the status screen
  called it unreadable. ccrc now reads it and keeps the mark when it changes the file.
- With a quote, a backslash or a tab in the path of the install (the home folder, `CCRC_DATA_DIR` or `XDG_DATA_HOME`),
  `ccrc setup` wrote a systemd unit that systemd refuses to load, and the step failed only with systemctl's "bad unit
  file setting". setup now stops before it writes or restarts the unit, says why and how to install elsewhere, and
  leaves a unit already there as it is.
- When an update left `update.lock` behind (stopped mid-build, say) and two `ccrc update` runs started at nearly the
  same time, both could take it and run at once, and the first to finish removed the other's lock. A lock left by a
  process that is gone is now taken by one run only, and an update removes the lock only while it is its own.
- With the config's `host` set to a loopback name other than `localhost` (such as `ip6-localhost`), a browser on this
  machine that opened ccrc by that name got HTTP 403. A request made on this machine now counts as this machine's by the
  name the broker listens on too.
- A phone that came by a name the broker did not know yet (as just after the machine's Tailscale name changed) read that
  this device is not allowed in, and its saved conversations were deleted. The broker now answers such a request
  `{"error":"unknown_host"}`, and the phone says the laptop has not confirmed this address yet, keeps showing the saved
  conversations and asks again.
- A login refused because eight password checks were already waiting said to try again in a second, though the tries
  counted by then could lock logins for up to an hour. It now gives the lock those tries make.
- A device taken off `allowedDevices` while logged in read that it had logged out, and the activity log said `logout`.
  It now reads that the device is no longer allowed in, and the log says `not_allowed`.
- The password screen showed its failures in raw English (`Error: …`), and stayed as it was when the login had ended
  meanwhile. It now logs out when the login is gone, and words other failures as the other settings do.
- `ccrc config set`, and the phone's `vscodeArchive` and `continueAfterVscode` switches and their undo, wrote the config
  back as they had read it, so an edit made in the meantime (by hand or by another command) was lost. They now replace
  the file only while it reads as they read it, and read it again otherwise.
- The code of VS Code's notebook tool (`mcp__ide__executeCode`) now sits in a scrolling box on its card, as a Bash
  command does; opened in full, a long one made the card very long.
- A plan Claude Code calls without its text (as current versions do) showed "No plan content" on the conversation's plan
  card until its result came, and kept showing it when you kept planning. The card now takes the plan from its
  permission request, and keeps it when the call is seen again.
- On iOS, scrolling up a conversation with request cards could jump: the card hold read where the cards stood inside
  scroll events, which WebKit does not anchor. It now reads them in the next frame.
- The keyboard focus on a dialog card's button (continue with another model, the Auto mode billing notice, a message
  from another session) was lost while answers were held. It now stays.
- Text cut to a limit (a long command's start, tool input and results) could end in half a character, such as half an
  emoji. It is now cut between characters.
- When the settings history sheet could not take back a folder's removal, it showed `refused`. It now says why the
  folder is refused.
- Claude Code's additional directories are now read only off the broker's main thread.
- A file opened through a link inside a file Claude sent no longer shows an Edit button the editor could not open it
  with.
- Renaming or deleting a file now tells only the editors of that very file, not one whose name differs only in case.
- A network or FUSE mount that stops answering, other than the one holding the home folder, no longer stops the broker
  while it reads the folders the phone may not write to, the home folder's secret links or the instructions a temporary
  session copies; it reads those instructions off the main thread first. A secret link onto such a mount counts as far
  as the mount, and a folder on one is not looked through for secret links.
- Removing a worktree no longer drops changes in files git is told to pass over (`git update-index --skip-worktree` or
  `--assume-unchanged`): they count as changed files, so the removal asks to discard them first. One on a mount that
  does not answer, or answers too slowly to check, counts as changed. On a slow remote mount, the status of a worktree
  with many thousands of them may fail; remove it with `git worktree remove`.
- Applying a temporary session's changes now keeps what it replaces or deletes in the original, as the file manager
  does: a replaced text file joins the file's history ("Before an apply from a temporary session") and a deleted file
  goes to the trash. Rolling back to v0.11.5 or earlier loses the whole history of a file that holds such a version
  (v0.11.6 hides it and keeps it).
- Renaming a file now keeps what its history index holds that this version does not know, as a save already did.
- The rewind sheet now says that rewinding the files Claude changed also takes back what you changed in them by hand
  since, as Claude Code does.
- Rewinding code now asks Claude Code again for the files it takes back on the last tap; when they are no longer the
  ones shown, the sheet shows the new list and rewinds nothing.
- Deleting to the trash now puts the item's folder and its record on the disk before the file or folder moves in, so a
  power cut right after leaves no item without its record.
- A trash item 7 days old is no longer listed or restored while it waits for the hourly sweep, and a sweep and a restore
  never work on the same item at once (restoring during the sweep could bring back a half-emptied folder).
- A file's history whose index a power cut left empty is rebuilt from the versions kept beside it, instead of showing
  nothing and keeping no new version of that file; the rebuilt versions show as kept before a save. Versions and indexes
  now reach the disk before they are named.
- A file's history now goes into the trash with the file and comes back when it is restored, so a new file made under a
  deleted one's name no longer shows the deleted file's versions. Renaming a file onto a name where a file deleted
  elsewhere left versions sets those apart instead of mixing them in, and no longer drops the renamed file's own
  versions when the two together passed 20. A file this version deleted comes back without its history if v0.11.6
  restores it after a rollback.
- Applying a temporary session's changes no longer leaves a hidden temporary file beside the original when writing a
  file fails; the temporary file is named as a save names its own, so one a stopped broker left is cleared like a
  save's.
- An answer too large to send (a deny reason, a plan comment or a typed answer over 512 KiB) now says it was too large
  to send, instead of naming the message limit and asking to attach a file.
- A side question (`/btw`) over 10,000 characters and Compact instructions over the message limit are now refused on the
  phone with a translated message, keeping the text, instead of showing "invalid request".
- An upload that cannot be saved (disk full, file size limit, permissions) now leaves no partial file behind and answers
  `no_space` (507) or `failed` (500) instead of the system's error text; the cause goes to the broker log.
- With the keyboard up, a sheet now stays over the "Connection lost" band instead of sliding under it.
- A terminal session that starts waiting for an answer before Claude Code has written its transcript now shows in the
  session list as soon as the transcript appears, instead of at the next refresh.
- A message queued from the phone while Claude works is no longer lost without a word when the broker restarts (an
  update, a crash, a reboot) while the phone has that conversation open: the phone puts it back in the message box and
  says so. Messages queued in a VS Code session are left to it.
- In Chrome, an attachment removed after the laptop answered its upload but before the page read the answer no longer
  stays in the upload folder until the daily sweep: the page sends each upload with a random key and deletes it by that
  key.
- A notification tap the app's service worker holds while the app starts is now also kept in the app's cache storage, so
  the app still opens the tapped conversation when the browser stopped the worker in between.
- A name given on the laptop (VS Code, `/rename`) to the conversation open on the phone now shows in its header within
  seconds, instead of only after going back to the list.
- Photos sent from the phone in a temporary session now show their previews on the message instead of file icons.
- An HTML page left by one of its links is now back where it was scrolled when the viewer returns to it, instead of at
  its top. The page's frame reports only its scroll position, which the app keeps as a number.
- A FIFO or device file named like an entry of Claude Code's session registry (`~/.claude/sessions/*.json`, or the
  `sessions` folder of `CLAUDE_CONFIG_DIR`) held the broker, or a VS Code tab's wrapper, until something wrote to it.
  Registry files are now opened without waiting and read only as regular files of an entry's size (1 MB at most).
- Sending a message to another Claude Code session stopped the whole broker when a key file it reads beside that
  session's registry file was a FIFO or lay on a mount that did not answer. Those files are now opened without waiting,
  read only when they are small regular files, and on a network or FUSE mount off the main thread.
- Whether a session takes messages from other sessions was read from its project's `.claude/settings*.json` on the main
  thread, so such a file that was a FIFO or lay on a mount that did not answer stopped the broker. It is now read the
  same way as those key files, and a file not read in time counts as one without the setting.
- The Git tab's repository look never finished when a folder in the session held a `.git` file naming a repository on a
  mount that did not answer. That repository's HEAD is now read in the mount's own queue with a time limit, and the
  repository is left out of the list while the mount does not answer.
- The Git tab's count of uncommitted changes and the changes sheet's git view ran git over the network and FUSE mounts
  inside the work tree, so one that stopped answering held git, which cannot be stopped then, and the count or the sheet
  with it. git now leaves out such a mount on a folder that holds no tracked files, and files on it are no longer
  counted or listed there; a mount on a folder with tracked files is still opened by git's look for untracked files.
- Tapping a link in a local folder onto a mount that did not answer said it led outside the folders that open. It now
  says the folder is not responding.
- The Git tab's repository look could miss a repository a few folders down when a folder beside it held thousands of
  subfolders, which took every turn at the depths below. Each depth now takes its folders in turns between every folder
  above them.
- Listing a large folder in the file explorer spent longer than the list itself comparing each entry with every place
  the phone may not open (0.15–0.3 s more for 2,000 entries). Those places are now found once per folder and compared
  only where they can match, which leaves about 0.05 s.
- While a mount did not answer, the file tab refused every change, and showed no menus, in local folders too when a
  folder the phone keeps as it is (a session's folder, a file root) was written as a path on that mount, as that
  folder's real path could not be read. The real path last found for it on that mount is now used; one never found there
  (as after a restart) still refuses.
- On a computer with a network or FUSE mount, listing a folder far down still read every folder above each entry, one by
  one on the main thread (100 levels down: about 0.2 s, the broker waiting meanwhile). To tell which mount a path is on,
  the folders above it are now read once and kept for a few seconds.
- Once the conversations' text passed the search index's limit (about 48 million characters), every search read the
  transcripts past it again, each read pushing a newer one out, so each search read the same gigabytes over. The
  conversations changed longest ago now stay out of the index and are found by their title alone until they change or
  there is room.
- Warming the search index, or a search, that found no transcript for the session list (an empty list, or
  `~/.claude/projects` that could not be read for a moment) dropped every entry from the index, so the next search read
  every transcript again. Nothing is dropped then.
- When the terminal connection was closed because the login ended, or because the passkey had to confirm the login
  again, the terminal tab said another window was using the terminals. It now says which.
- While the terminal tab connected again with no terminal on screen, it showed the empty state with New terminal, and a
  tap on it opened one terminal more. It now shows a spinner until it is connected.
- A terminal tab whose first connection kept failing showed only a spinner. It now also says it is connecting again.
- Restarting an ended terminal whose shell had named its folder (OSC 7) started it in the folder last seen rather than
  the one the list showed, which is the folder the broker first checks for a mount that does not answer; on such a mount
  the terminal host could hang. It now starts in the listed folder. This takes effect the next time the terminal host
  starts.

### Security

- `ccrc setup` and the status screen now warn when `tailscale serve` passes TCP on to the broker (`--tcp`,
  `--tls-terminated-tcp`, in the background config, a foreground `tailscale serve` or a service), and say how to turn it
  off. Such a forward adds no `X-Forwarded-For`, so a tailnet device that sends a loopback Host gets in as this machine,
  past the device allowlist and the passkey. SECURITY.md now lists this as a known limit.
- `ccrc setup` wrote the `PATH` of the shell it ran in into the service unit as it was, empty and relative entries (`.`,
  `node_modules/.bin`) included, which find programs in the folder the broker runs a command in, such as a session's
  repository. The service now gets the absolute folders only, as `ccrc update` already did for what it runs; a unit
  already in place keeps its `PATH` until setup writes the unit again.
- `ccrc update` now runs git from `/` when it checks a release tag's signature, so a `PATH` folder that leads to the
  folder a command runs in (`/proc/self/cwd`) cannot reach the files of a copy of the tag left in `versions/`.
- Bidirectional embedding, override and isolate characters (U+202A–U+202E, U+2066–U+2069) from an update source now show
  as `?` too, as control characters do, so they cannot reorder what `ccrc update` and `ccrc status` print.
- The README now says that the release workflow checks a tag against the `.ccrc-allowed-signers` in the tagged commit,
  so it does not stop someone who can push tags to the repository; what guards an install is `ccrc update`, which checks
  each tag against the install's own copy of the file.
- The README now says that the broker refuses with HTTP 403 a request passed on over TCP whose Host is the machine's
  tailnet IP address, as it does one with its tailnet name.
- A push subscription a device sent just as it was taken off `allowedDevices` could be saved after the broker had
  cleared that device's subscriptions; it stayed in `push.json` and notified the device again if it was allowed back
  before a restart. The broker now refuses a subscription from a device not allowed when it saves it.
- The Origin check of POST requests and WebSockets compared the host alone, so a plain-http page on this machine's
  MagicDNS name (port 80) counted as the app's own. The scheme now has to match too: https through `tailscale serve`,
  http on loopback.
- An API answer reached by a percent-encoded path (such as `/%61pi/sessions`) came without `Cache-Control: no-store`. It
  now carries it like the others.
- `ccrc passkey remove` ended the remote login only when the removed passkey's device had logged in or confirmed it, so
  a login confirmed on another device with the same synced passkey went on. A login now keeps which passkey confirmed it
  last (in `state.json`, kept by v0.11.6 after `ccrc rollback`), and removing that passkey ends it too.
- A request to approve reached the phone with its other long text (a workflow script, another MCP server's command, a
  file to write, an edit's new text) cut at 2,000 characters, while an approval ran or wrote all of it. Every string of
  the request now reaches the card whole up to 65,536 characters, as a command does; a request with a longer one shows
  in part with a note, and the phone can only deny it.
- The phone's 0.7-second hold on request cards missed a card whose buttons moved while its top stayed, moves of less
  than a pixel at a time that added up, and on iOS the visual viewport moving over the page (the keyboard). It now
  watches both edges of each card where the screen shows them, and counts a move from where the card last stood.
  A card you type or tap in can grow or shrink at the bottom without being held, unless that moves another card.
- A command that asks to run outside the sandbox with the flag given as the string "true" now gets the same warning on
  its card.
- A permission card for an Edit that replaces every match now says so, and an "always allow" that adds a folder names
  its whole path, not only its last name.
- On a mount the kernel reports as FAT (vfat, msdos), NTFS or SMB, a path with a part shaped as a short 8.3 name
  (`CLAUDE~1`, `ENV~1`) is now refused as a secret file is, whatever it stands for.
- A secret's name is now compared on reading as the write rules compare it (case, `ſ`, zero-width characters, trailing
  dots), so another spelling that a case-folding file system opens as a secret is kept from the viewer too.
- A session folder whose `.claude/settings.json` names a wide folder in `additionalDirectories` no longer opens ccrc's
  runtime and temporary-session folders on the phone; what they hold opens only from a temporary session's own folder.
- A name made or renamed on the phone can no longer hold control characters, line or paragraph separators, or characters
  that turn the text's direction; a name already there can still be renamed, deleted and restored.
- Applying a tried-out folder's changes told git's own folder and the files that steer a project (`.claude/`,
  `CLAUDE.md`, …) only by their exact name, so on a share that folds case or takes short 8.3 names (SMB) a session's
  `.GIT/config` or `GIT~1/config` could land in the original's git config. They are now told by any case and refused or
  marked, and a path with a part shaped as a short 8.3 name (`SETTIN~1.JSO`) is refused on any file system and marked in
  the list.
- The git ccrc runs takes a folder shaped like a git directory for a repository only as a `.git`
  (`safe.bareRepository=explicit`), so a git directory planted in a project that names another folder as its work tree
  no longer turns up as a repository in the Git tab or the explorer. Bare repositories showed none before either, and
  their worktrees work as before.
- The terminal host changed the mode of the folder a link pointed to, before refusing it, when the folder of its socket
  was a link, and replaced a file other than a socket where its socket goes. It now closes the folder through a
  descriptor that follows no link and does not start while anything but a socket is in the socket's place. This only
  matters when `CCRC_TERM_SOCKET` points to such a place, and takes effect the next time the terminal host starts: a
  host already running keeps the version it started with until its last terminal ends or the terminal list or the status
  screen restarts it (open terminals close).
- A window that attached to terminals, or asked for their past lines, again and again without reading what it was sent
  made the broker hold the terminals' screens (replays) and past lines for it without limit. The broker now closes such
  a window once it holds more than its limit for it, as it does for output.

## [0.11.6] - 2026-12-13

### Fixed

- Removing a worktree from the phone counted only changed files and commits, so files git ignores (build output, logs,
  `.env`) went with a worktree the sheet called clean, after one tap. The sheets now count them (a folder git ignores
  as a whole once, links not at all), name a few and ask a second time before they go.
- A worktree removal confirmed on the phone also discarded files written or commits made after the sheet counted them.
  The phone now sends the counts it showed, the broker keeps a worktree whose counts changed since, and the archive
  sheet then reads the worktree again.
- Applying a tried-out folder's changes overwrote, or deleted, an original moved or copied in with its old time (`mv`,
  `cp -p`, `rsync -a`, an unpacked archive) after the session started, as if it had not changed meanwhile. The
  original's change time (ctime) now counts too.
- A file's history lost every version when its index held one entry this version does not know (as after
  `ccrc rollback` from a version that keeps a new kind) or could not be read for a while: none were listed, and the
  hourly sweep deleted them all. Unknown entries now stay, unlisted, and an index that cannot be read or made out is
  neither swept nor written over.
- A message longer than the broker takes (100,000 characters; a long pasted log, say) made the phone drop and
  reconnect every second for up to ten minutes, sending it again each time while the whole app showed the connection
  lost; below about 512 KB it showed the broker's English "invalid request". The app now keeps such a message in the
  composer and says it is too long, for a new session's first message and a fork's too, and a message that still
  closes the connection as too large is not sent again.
- Opening a conversation that is gone (an ended temporary session's old notification, one deleted in VS Code) from its
  link left the chat loading for good, or showed an empty chat offering to start it. It now goes home saying the
  session is not found.
- With current Claude Code, which calls ExitPlanMode with no input and gives the plan only in the permission request
  and the result, an approved plan's card read "No plan" right after the approval, and so did the reopened
  conversation and the export. They now show the approved plan, taken from the call's result.
- A subscription in `push.json` whose settings were `null` (as a hand edit can leave it) kept the broker from
  starting. Settings that are not an object now read as the defaults.
- A failed fetch or checkout in `ccrc update` read `git -c failed`; it now names the step (`git clone failed`,
  `git checkout failed`).
- The English settings history said "1 backups".

### Security

- A second request that arrived while the phone showed a first one could put its Allow where the first one's had been,
  so a tap meant for one request approved another. The phone now takes no answer on any request card (permission,
  question, plan, MCP input, dialog) for 0.7 seconds after a card comes or goes, a card moves on the screen by
  anything but your own scroll, or the app comes back on screen, and dims the buttons meanwhile.
- A command waiting for approval reached the phone cut at 2,000 characters while an approval ran all of it, so a card
  could hide the end of what it approved. Bash, PowerShell and Monitor commands, and the Python code of VS Code's
  notebook tool (`mcp__ide__executeCode`), now reach the card whole up to 65,536 characters (other input is still
  shortened); a longer one shows in part with a note, and the phone can only deny it (the broker refuses an allow for
  it). A VS Code session's can still be approved in VS Code.
- A permission card for a command that asks to run outside the sandbox (`dangerouslyDisableSandbox`) now says so above
  the command, as VS Code's prompt does.
- The phone's Claude Code settings screen added any folder to `additionalDirectories`, which every session opens whole
  as its own, so a remote device without a recent passkey could open the whole home folder, or `/`, to every
  conversation's files and write there. A folder new to that list, by a change, an undo or the first backup, is now
  held to the rules for adding a `fileRoots` folder: `/`, the home folder or one holding it, Claude Code's and ccrc's
  folders and secret folders are refused, also where a link leads, and a remote device confirms with a recent passkey,
  which the screen asks for in place. A folder not made yet is judged by its path; the folders already listed stay as
  they are.
- On a folder whose file system folds case (ext4 or tmpfs casefold, exFAT, FAT, an SMB share), a name such as
  `.claude/ſettings.local.json`, `.vſcode/ſettings.json`, `.ẞh` or `.git./config` reached a place the phone never
  writes, as the file system took it for `.claude/settings.local.json`, `.vscode/settings.json`, `.ssh` or
  `.git/config`. Names are now compared with full Unicode case folding, without the characters such a file system
  ignores and without the dots that end a name (exFAT, FAT), in saves, new files, renames and deletions alike.
- The git a temporary session runs on the folders it is given or tries out (when it starts, and for the changes sheet)
  and the git behind the `@` file list ran a repository's own programs: its fsmonitor command, or a command its config
  names for fetching an object its index needs. They now run as the Git tab and the explorer do, without the
  repository's fsmonitor, hooks or any fetch.
- Notifications now go only to devices the broker lets in: a phone taken out of `allowedDevices` (or this machine with
  `allowLocal` off) gets none, and its push subscriptions are removed at once and whenever the broker starts. Before,
  a lost or shut-out phone kept showing the titles of conversations on its lock screen whatever was done on the
  machine. A device let in again, or under a new name, turns notifications on anew.
- Taking a device out of `allowedDevices` (or turning `allowLocal` off) now ends its login too, at once and whenever
  the broker starts, closing the app windows it has open. Before, such a window kept getting the conversation and
  could still start sessions and send messages until it closed.
- `ccrc passwd` and `ccrc passkey reset` now end the current remote login, and `ccrc passkey remove` ends it when the
  removed passkey's device logged in or confirmed it. Before, someone who logged in with a stolen password kept the
  login, its open windows and its recent passkey after the owner changed the password and removed their passkey.
  Changing the password on the phone keeps the phone's own login.
- `ccrc logout` (and the commands above) could leave an open window of the app connected when a request reloaded the
  login before the broker's look at the file, and that window kept getting the conversation it showed and other
  updates. The broker now ends such a login once, whichever look finds it gone, and checks each window's login at its
  next ping. Its own saves of the login also read the file first, so they no longer bring back a login or a password a
  command had just changed.
- A request without `X-Forwarded-For` is now taken for this machine only when its Host is `localhost` or a loopback
  address. With `tailscale serve` set up by hand to pass TCP on (`--tcp`, `--tls-terminated-tcp`), every tailnet
  machine got in as this machine, past the device allowlist and the passkey; a browser, which gives the machine's
  tailnet name as the Host, is now refused. The broker cannot tell such a forward from this machine, though, so a
  client that sends a loopback Host still gets in that way, and the README now says not to pass TCP on. The HTTPS
  proxy `ccrc setup` sets up is not affected.
- A tailnet machine that `allowedDevices` leaves out now adds one `device_denied` line a minute to the audit log, with
  the number of requests refused, instead of one per request, which could push every earlier line out of `audit.jsonl`
  and its rotated copy.
- API answers now carry `Cache-Control: no-store` unless their route sets its own, so the browser keeps no copy of
  logged-in answers (the session list, folders, the activity log, settings) after logout.
- `ccrc update` checked a fetched release in the fetched tree with its files already checked out, and git looks on
  `PATH` for the programs it checks signatures with (`ssh-keygen`, and `false` for OpenPGP and X.509). With an empty
  or relative entry in `PATH` (a leading `:`, `.`, `node_modules/.bin`, a quoted `~/bin`), a tag that no key in
  `.ccrc-allowed-signers` signed could bring such a program of its own that passed it, and a git filter of your config
  (`git lfs install` adds one) or a hook a relative `core.hooksPath` finds ran on its files before the check.
  `ccrc update` now fetches a tag without its files and checks them out only once its signature checks out, and it
  runs git, npm and the other programs it starts with only the absolute folders of `PATH`. A copy already in
  `versions/` gets the same check in the same way.
- When the version `current` points at had no `.ccrc-allowed-signers` (removed, say), `ccrc update` skipped the
  signature check without a word. It now looks in the version running too and stops when neither has the file;
  reinstalling with `install.sh` brings it back. `ccrc update --from` installs local work without a signature, as
  before.
- An update source reached over ssh could put terminal control sequences (a window title, a clipboard write, a cleared
  screen) in the error `ccrc update --check` printed, which `update-check.json` kept and `ccrc status` printed again.
  Errors from git and the update source now show control characters as `?`.
- The README now says that each notification gives the push service the address the phone opened ccrc at, with this
  machine's tailnet name, as the broker's contact (VAPID `sub`).

## [0.11.5] - 2026-12-12

### Fixed

- An upload or a save whose phone stopped sending in the middle (gone to sleep, out of signal) kept its connection
  open for good and kept the broker from stopping until systemd killed it, so `ccrc update` reported the restart as
  failed and went back to the earlier version. A request whose body stops coming for a minute is now dropped, one that
  keeps coming however slowly is not, and a stop waits at most five seconds for requests in flight.
- On a machine with a network or FUSE mount, opening a path nested hundreds of folders deep (one a runaway script
  made, say) in the files tab, the viewer or the editor froze the whole broker for seconds, and for minutes past a
  thousand. A path of more than 128 parts is now refused at once, with a line saying it is too deep.
- Renaming one file to different names at the same moment (from two windows, say) succeeded every time and left the
  file under all of those names as hard links. Now one rename goes through and the others say the file is not found.
- Putting back an earlier version from a file's history wrote its text again in the line ends the file had then, so a
  version with mixed line ends or lone carriage returns never came back as it was. It now puts back the version's
  bytes as they were.
- A save cut off by the broker's end (a crash, `kill -9`, a power cut) left its temporary file (`.ccrc-save-*.tmp`)
  beside the file for good, in the files tab and in `git status`. The next save in that folder now removes such files
  once they are an hour old (not on a network mount).

### Security

- Logins sent at the same moment now each count toward the lock after five failed logins, and passwords are checked
  one at a time, so many logins at once no longer slow the broker's other requests. A login that finds eight checks
  waiting is refused as locked without one.
- The broker now answers only requests whose Host names this machine, on any port: an IP address, `localhost`, the
  `host` it listens on, or its MagicDNS name as `tailscale status` gives it; any other host name gets HTTP 403, so a
  web page whose own name was made to lead to this machine gets nothing. A proxy other than `tailscale serve` that
  passes on another host name is refused too.
- A save, a new file or folder, a rename, a deletion or a restore from the phone now looks again, right before its
  last step, at where the folder it holds is, and changes nothing in a folder moved since it was checked (into
  `.claude`, say). This narrows the gap between the check and the step; it does not close it (README, "Editing
  files").
- The README and SECURITY now say that the `additionalDirectories` in a session folder's own Claude Code settings
  widen what that conversation's files tab opens, as they widen what its Claude Code reads, and that ccrc's runtime
  and temporary-session folders are not secret by name. Look at the settings of a repository you did not make.

## [0.11.4] - 2026-12-11

### Fixed

- Deleting from the phone a folder that held a mounted file system (an sshfs or NFS folder, say) moved the mount into
  ccrc's trash, and emptying the trash a week later reached into it: unable to remove the mount, it gave every folder
  on it write permission (on an sshfs mount, the remote server's folders) and tried again at each emptying. The look
  through a folder before a deletion also read the whole mounted file system. A mount point, and a folder holding one,
  is now neither deleted, renamed nor brought back from the phone, that look does not enter another file system, and
  emptying the trash never leaves the file system of what it removes. Such a folder already in the trash stays there,
  untouched, until its mount is taken off on the laptop.
- An item the trash could not empty in full (one holding a folder it may not enter, say) left the trash list at once
  and was tried again only a week later. It now stays listed until it is gone, and is tried again at the next emptying.
- In a session whose folder lies on a mount that stopped answering, only the files tab's first screen said so; a
  folder, a search, a file link, an HTML page, the editor, the trash and a file's history said "Session not found",
  with no Try again. They now say that the session folder isn't responding, with Try again.
- A session started in a local folder whose Claude Code had read or written files on such a mount, or last worked in
  one, froze the whole broker while the mount did not answer when its files tab, a file link or an HTML page opened,
  and its folder listings could wait for the mount. Those folders are now judged through the same check, one per mount
  at a time, and left out of what the session opens while their mount does not answer: the session's own files open
  at once, and when the folder it last worked in is on that mount, the phone changes no files in the session until the
  mount answers. A check that waited its turn behind others on a busy mount also no longer counts as not responding.
- A local session folder holding such a mount (an sshfs folder inside a project, say), or a link onto one, never
  finished its listing in the files tab while the mount did not answer, and each try held another of the broker's
  file threads; once four were held, the session list, opening a conversation, uploads and notifications waited too.
  "@" file suggestions did the same, every 30 seconds. The listing now answers at once: the mount point shows as a
  folder row with no date and no menu, and a link onto it as a link that does not open. Opening it, or a folder, file,
  link, search, edit or change on a mount that does not answer, says that the folder isn't responding, with Try again,
  while every call on a mount waits its turn behind the one before. "@" suggestions leave such mounts out, and offer
  nothing for a session whose folder does not answer. In a git repository, git now leaves such mounts out of the files
  tab's marks, "@" suggestions and the text search too: it waited on them, past being stopped, until they answered.
  The broker now starts with 16 file threads instead of 4 (`UV_THREADPOOL_SIZE` is kept when set).
- Changing a file from the phone (making, renaming, deleting or saving one) in a folder whose `.claude`, `.git` or
  `.vscode` is a link onto such a mount froze the whole broker while the mount did not answer. Where those links lead
  is now read through the mount's check, and such a change says that the folder isn't responding until it answers.
- A temporary session that copies memory, given a folder whose Claude Code memory folder lies on such a mount, froze
  the broker as it started while that mount did not answer. That memory folder is now read through the mount's check
  before the session is laid out; when it does not answer the session starts without that memory, and its
  conversation says so.
- A folder in "Folders files can open from" (`fileRoots`) on such a mount froze the whole broker while the mount did
  not answer, each time the app opened and on most file requests: the broker looked up where it really leads on its
  main thread. Such a folder is now judged by its path where it is only listed, and by the folder it really is,
  looked up through the mount's check, each time files open from it. While its mount does not answer it opens
  nothing, its row in Settings says so, and adding one then is refused for not responding.
- Opening a terminal in a folder on a network or FUSE mount that had stopped answering, or starting a shell again
  whose last folder was there, froze the terminal program, and every terminal with it, until the mount answered; the
  phone said after 10 seconds that the terminal program was not ready. The broker now checks the folder first, as it
  does for sessions, and the phone says that the folder isn't responding.
- In the changes sheet's "All in git" view, a late answer for the repository the Git tab showed before could replace
  the changes of the one it shows now, or say "Not a repository found in the session folder." Only the answer to the
  last read counts now, and the changes of the repository left go at once.
- When the Git tab looked at its repository again (opened again, or at the end of a turn) and the look failed, the
  graph read before stayed with no word of it, and so did the folders on the files tab's first screen; a folder's
  listing read before went, leaving the failure alone. Each failure now shows above what was read before, with Try
  again; that stays, but for a folder that is gone or refused, or the home folder asking for the passkey again.
- When the login state (`~/.config/ccrc/state.json`) or the Web Push file (`push.json`) could not be read (cut short,
  not JSON, unreadable), the broker stopped as it started and the service started it again every 5 seconds, without
  naming the file; `ccrc status`, `ccrc logout` and `ccrc passwd` stopped with the same error. The broker now moves
  such a file aside as `<file>.damaged-<time>`, logs one line, and starts without it. Without the login state no phone
  can log in until `ccrc passwd` sets the login again on the laptop; without the Web Push file the broker makes new
  keys, and each phone turns notifications on again. `ccrc status` names the file and what to do, and `ccrc passwd`
  moves it aside itself.
- Each time the broker started, it read the whole transcript of every session it had ever started (hundreds of
  megabytes after a few months) before it listened, looking for those of brokers before 0.5, which VS Code hides.
  `ccrc migrate`, which `ccrc update` runs, now does this once per update, and reads only the start and end of a
  transcript, where VS Code looks.
- After each start (a reboot, an update) the broker read every conversation in Claude Code's projects folder from
  start to end to have search ready: several gigabytes after a few months, which kept the disk busy for tens of
  seconds and pushed other programs' files out of memory, and a search in the first seconds said it was still
  reading. The text search looks through is now kept in `~/.local/state/ccrc/search/index.jsonl`, and a start reads
  only the conversations changed since, from where it stopped; a search right after a start finds everything. The
  index is a copy of conversation text, readable by you alone. Temporary sessions are never in it, a conversation gone
  or hidden leaves it within the hour, and `ccrc uninstall` removes it.

## [0.11.3] - 2026-12-11

### Fixed

- A notification could arrive several seconds to tens of seconds late, or not at all once its retries ran out, when
  the push service was slow to accept connections: the broker gave up on each of the service's addresses after a
  quarter of a second. Each address now gets 2 seconds.
- A photo or file whose upload was stopped (its chip removed, or a smaller photo size chosen) just as the laptop had
  received it stayed in the laptop's upload folder until the daily cleanup. The laptop now removes an upload stopped
  before it answered, and in Safari (iPhone) an upload whose file has all been sent is let finish and then removed. In
  Chrome, one stopped just as the answer arrives can still stay until the cleanup.
- A page that had once shown the terminal asked to connect it again each time the app came back; once the passkey
  confirmation was due, each try was refused and added "Terminal request refused" lines to the activity log. It now
  waits for the terminal tab to open, which asks for the confirmation. Coming back with the terminal shown, it could
  also say "Another window is using it" until the app's connection came back; it now connects again as after a drop.
- The Git tab's list of the repositories under a session's folder stopped at 50, leaving the rest out; it now takes
  up to 100.
- The Git tab could leave out the repositories under a session's folder that came after a folder holding thousands of
  subfolders (logs, build output, data sets): the look for repositories spent its limit there. Each level of the look
  now takes the subfolders of its folders in turns.
- When that look stopped at its limit, the Git tab said so only in the sheet for choosing a repository, which cannot
  open with one repository found or none, and with none found it said there was no repository four folders down. The
  list now ends with that note, the empty state says that only some folders were looked through, and the repository
  button stays.
- A session folder on a network or FUSE mount (sshfs, NFS, SMB, autofs) that stopped answering froze the whole broker
  until the mount answered: the session list, notifications and VS Code all waited. Such a folder is now checked in the
  background, one check per mount at a time, and a mount that does not answer within 1.5 seconds counts as not
  responding until it answers again. Its sessions stay listed; sending to one, forking it, starting a new session there,
  and its files and Git tabs say that the folder is not responding.

## [0.11.2] - 2026-12-10

### Added

- The Git tab shows the repositories under the session's folder too: submodules, repositories inside others and
  linked worktrees, four folders down (not in dot folders, `node_modules`, secret folders, links or mount points).
  With more than one, the repository's name above the graph opens the list to choose from; a conversation whose
  folder is in no repository now has the Git tab as well and starts from that list. The choice is kept for each
  session, and the graph, commits, uncommitted changes, remote branches and scroll go by repository. The broker side
  is `GET /api/sessions/:id/git/repos` and a `repo` query on the other Git routes and the `git_changes` call; only a
  repository the broker found under that session's folder is read, and the audit log names it.
- In the Git tab, a commit's full SHA has a copy button, and the branch line shows how many commits the branch is
  ahead of and behind its upstream.

### Changed

- The phone's Korean text follows one standard UI style: labels end in a noun, sentences use the formal style, and one
  idea takes one word throughout the app (for example 변경, 선택, 삭제). The temporary session rule 고쳐 보기 is now
  격리 수정. The English text is unchanged.

### Fixed

- A file, folder, search, file history, trash, folder count or terminal output history that could not be read for a
  lost connection, no answer or a server error now offers Try again, which reads it again in place; before, it had to
  be closed and opened again. In the editor, Try again comes before the buttons for unsaved edits. A version opened
  from a file's history asks for the passkey again when the home folder needs it, as the list does.
- Unsaved edits can be copied from the editor's ⋯ menu, and from the band when the file being edited is gone from the
  laptop, so they are not lost when the file can no longer be saved.
- Coming back from a file opened from a link in a long Markdown or text file, or from a search's hit, shows the file or
  the hits where they were scrolled, in the files tab and in the viewer a conversation opens, instead of their top.
  An HTML page still starts at its top.
- When the settings could not be read the first time, pulling down now reads Claude Code's settings again too, the
  file folders and the change history say so with Try again instead of an empty list or a toast, and a server error
  reads as the app's own words instead of the server's English text.
- On a phone held sideways with the keyboard up, the editor and the terminal show more of their text: the bar with the
  tools' tabs folds away until the keyboard goes down, the editor's header takes a single row with undo and redo beside
  the file name, and the terminal's input line is slimmer. As the keyboard comes up, the editor keeps the line with the
  cursor in view, whichever way the phone is held.
- A very large repository without a commit-graph file whose first page of the Git tab took too long showed only that
  the history could not be read; the tab now says why and suggests `git commit-graph write --reachable`.
- A page of the Git tab failed to load when its commit subjects together were very long; git now cuts each subject.
- Line breaks and tabs in file names showed as spaces in the Git tab; they now show as codes (`⟨U+000A⟩`) like other
  control characters, and the changes sheet's git view codes such characters in file names too.
- Below a fork, the line of HEAD's branch could take the colour and lane of another branch.
- Two worktrees with folders of the same name could mix up the names on a commit as the graph redrew.
- In a submodule, the Git tab marked HEAD's commit with a worktree named after the submodule.
- In landscape, the English search hint on the home screen ran past its field. It now reads "Search conversations".

## [0.11.1] - 2026-12-10

### Fixed

- A phone message near the size limit, sent to a session open in VS Code, could make the wrapper drop its link to the
  broker where the system's socket buffers have the default size, and the phone missed the message and the start of
  the answer.

## [0.11.0] - 2026-12-10

### Added

- Editing files from the phone. A text file the phone may write has an Edit button in the files tab: CodeMirror,
  loaded the first time it is used, with the file's language coloured, a row of tab, arrows and symbols over the
  keyboard, undo and redo under the header, and a simple editor (a plain text box) in its ⋯ menu. A save writes the
  file only while it still holds what the editor opened; when it changed meanwhile, the changes that do not overlap
  are merged and those that do are picked one place at a time. After a save, the line under the header offers to undo
  it. While the file is open, a band says when Claude or something else changed it, with Reload, or Merge over unsaved
  edits. Unsaved edits stay through leaving the editor, switching tabs and reloading (a dot marks the file), and on a
  computer Ctrl+S (⌘S) saves. The broker side is `GET` and `PUT /api/sessions/:id/file/edit` and the same under
  `/api/home`; the audit log records each save (path, size, outcome). What the phone may write is under "Editing
  files" in the README's security model.
- Managing files from the phone. The explorer's New button makes an empty file (opened in the editor) or folder, and a
  long press on an entry (a right click on a computer) renames it within its folder or deletes it into ccrc's trash, a
  folder after a sheet that counts what it holds; the row then offers Undo. The trash, in the folder's ⋯ menu, brings
  back for 7 days what was deleted where the tab opens, under a free name when its own is taken. Each time ccrc writes
  a file it keeps what the file held (20 versions a file, 30 days, 100 MB in all): History in the ⋯ menu of the viewer
  and the editor lists them, with how many lines differ from now, and the committed version of a file git tracks, each
  to open and restore. The broker side is `POST files/new`, `files/rename`, `files/delete`, `files/restore` and
  `file/history/restore`, and `GET files/item`, `files/trash`, `file/history` and `file/history/version`, under
  `/api/sessions/:id/` and `/api/home/`; the audit log records `file_create`, `file_rename`, `file_delete` and
  `file_restore` (path, size or counts, outcome). The trash (`~/.local/state/ccrc/trash`) and the history
  (`~/.local/state/ccrc/file-history`) are made 0700 when first used; `ccrc uninstall` keeps them without `--purge` and
  says where. What the phone may change is under "Managing files" in the README's security model.

### Changed

- A message's attachments are held by size rather than count: up to 50 files that fit in 10 MB together (it was 10
  files). The composer, the new-session screen, the fork sheet and files brought back from a message keep to it; what
  does not fit is left out, and you are told how many, why and the room left.
- Photos go larger, at the most Claude Code passes on: 2000 px on the long side (they went at 1568 px). When the photos
  of a message pass 10 MB, all of them are made again from the picked originals a step smaller (1568, 1280, then
  1024 px), and you are told once. Small JPEG, PNG, GIF and WebP pictures go as they are.
- A line under the attachments shows the photos and documents, their size out of 10 MB, the long side when photos were
  made smaller, and about how many tokens the photos take.
- Attachments taken out before sending, and the copies a photo leaves when it is made smaller, are deleted from this
  computer at once rather than after 24 hours (`DELETE /api/upload/:id`, recorded in the audit log).

### Fixed

- A terminal just opened could show `node` as its name and the home folder as its folder until its shell first wrote,
  and one whose shell ended before writing anything started again in the home folder. Until its shell writes, a
  terminal now stands in the folder it was opened in.

### Security

- In a partial clone, opening the changes sheet or a commit of the Git tab could make git fetch a missing object
  through the promisor remote the repository's own config names, running the command such a remote names (an `ext::`
  URL) where that config allows it. git now reaches no remote by any transport and fetches nothing a partial clone
  lacks.
- A secret of the home folder kept elsewhere through a link (`~/.ssh` or `~/.netrc` linked into a dotfiles folder,
  say) could be read, listed, found and edited by its real path, and the full-screen viewer's folder list showed the
  names of links to secrets. Where such a link leads is now secret too (README, "Files").

## [0.10.0] - 2026-12-09

### Added

- Terminals on this machine for the broker's windows, off until turned on on the machine (`ccrc config set terminal on`,
  or the new question in `ccrc setup`; no phone API turns them on). Each is your login shell in a pseudo-terminal,
  held by a terminal host (`ccrc term-host`) the broker starts in a systemd scope of its own, so terminals live on when
  the window closes, the login ends or `ccrc.service` restarts. The broker side is `/api/terminals` and `/ws/term`:
  only the window in use, on a device of `allowedDevices` and `terminalDevices`, uses them, and a remote device
  connects, opens one or starts its shell again only within `stepUpMinutes` of a passkey. At most 8 are kept, ended ones
  counted (a new one takes the place of the one that ended longest ago, those a window shows last); one no window
  shows ends after `terminalIdleHours` (24) without input or output, and the host a minute after its last terminal.
  The audit log records terminals opened (with the folder), attached to, closed and refused, never their content. See
  "Terminals" in the README.
- The terminal screen. The Terminal button of the home screen, and of a conversation with the number of its terminals
  running, opens terminals over the screen on a phone and in the side panel on a computer. On a phone you type in an
  input line (Korean included) with a key bar above the keyboard (esc, tab, ctrl, alt, arrows and more); full-screen
  programs such as vim and less get the keys directly. The history view lets you select and copy the output, and the
  ⋯ menu sets the text size and an always-dark terminal. Web addresses open in a new tab and file paths in the files
  tab at their line; text a program sends for the clipboard waits until you tap Copy.
- A session waiting for an answer in a ccrc terminal opens that terminal from its card.
- The terminal list, the status screen and `ccrc update` say when the terminal program runs another version than ccrc,
  and the list and the status screen restart it (open terminals close).
- `ccrc config set` takes `on` and `off` for a key of true or false.
- A files tab among a conversation's tools, and the session list's: an explorer of the folders the file viewer opens,
  with git's marks, ignored files dimmed and secret ones hidden, 2,000 entries at a time; a search of a folder by file
  name or by text (`git grep` in a repository), up to 200 hits in 5 seconds; and the files opened, on top of the
  explorer on a phone and as tabs on a wide screen. The broker side is `/api/sessions/:id/files/places`, `list` and
  `search`, and the same under `/api/home`. See "On the phone" in the README.
- A Git tab among a conversation's tools, where its folder is in a git repository: the repository's commit graph with
  its branches, worktrees, upstreams and tags, 200 commits at a time, remote-only branches on request. A commit opens
  its message, author, parents and changed files, and a file its diff; it reads only. Key and token files are left out,
  and only files in the session's folders show their lines. Commit diffs read are in the audit log.

### Changed

- The broker takes connections about a second sooner after the laptop starts or ccrc updates.
- Getting search ready after the broker starts takes less CPU.
- Keeping the home screen open on the phone no longer makes the laptop re-read unchanged conversation files; the list
  still updates as quickly as before.
- An idle broker uses less of the laptop.
- `ccrc update` keeps the version a running terminal host runs from, and its backups leave out `term-host.json`.
  `ccrc uninstall` ends the terminal host before it removes the install, and does not run in one of its terminals.
  `ccrc rollback` to a version without terminals ends the terminal host.
- The file viewer opens, besides a session's own folders and `fileRoots`, the folder the session last worked in and
  the files its Claude Code read or wrote and their folders; on a device that may open a terminal now, the whole home
  folder too (from a remote device after a recent passkey). Secret files stay blocked. See "Files" in the README's
  security model.
- The file viewer highlights code with the highlighter the conversation already loaded, so opening a file the first
  time downloads much less.
- A file or folder link in a conversation opens in the files tab, over the conversation on a phone and beside it on a
  wide screen; a link to a folder lists it there. Links in a sheet, and in a temporary session, open in the full-screen
  viewer as before.

### Fixed

- The changes sheet no longer writes the repository's index, where a `git add` or `git commit` run at the same moment
  could fail on `index.lock`.

### Security

- A tailnet machine named `local` is no longer let in, also when `allowedDevices` names it: `local` is ccrc's name for
  requests of this machine itself, which are never asked for a passkey. `ccrc config set` and `ccrc setup` no longer
  write that name, and `ccrc status` and the status screen warn about a list that has it.
- The changes sheet and the count of a folder's uncommitted files (the fork screen, removing a worktree) ran the filter
  drivers (clean, smudge, process) the repository's own config names, and the changes sheet ran git inside a submodule,
  under that submodule's own config. git now runs without them, as it already ran without the repository's hooks and
  fsmonitor; a submodule shows in the changes sheet when its commit changes, not for edits inside it.
- An HTML page in the file viewer that asked for a named pipe (FIFO) in its folder left one of the broker's file reads
  waiting for good, and a few such requests held up every file the broker reads. The broker now refuses a pipe at once,
  as it already did for files Claude sends.
- A terminal's output that asks to insert, delete or scroll billions of lines, or to move as many tab stops or repeat a
  character as many times, is cut to the screen's size, so a few bytes of it cannot hold up the terminal host (and with
  it every terminal) or the app.

## [0.9.1] - 2026-12-08

### Changed

- Marking a session read or unread, and "Mark all as read", no longer show a toast: the dot in the list says it. A
  failure still does.
- The Needs input view no longer ends with "Hidden n": the hidden sessions that wait already show in it.

### Fixed

- On iPhone, a swipe back from a conversation a notification opened could still show a blank page before the first tap
  in the app. A notification now hands its conversation to the app that is starting instead of opening another page
  for it, and the conversation goes over the session list once the list is on screen. The service log has a line for
  each such tap and for a step back from it (`notification tap`).
- On iPhone with the keyboard up, a drag up or down that started on a conversation's header, its composer or another
  part that does not scroll made the screen shake as it held its place. Such a drag now moves nothing, in a new session
  and a sheet too; the conversation, the message field and lists still scroll, and a swipe back still works.
- Status and diagnostics (the compatibility check), Passkeys and Claude Code settings say why and offer "Try again" when
  their first read fails, as sheets do, in place of a loading outline that never ended.
- A session open elsewhere no longer leaves the list for a moment, or notifies again, when the broker reads its file in
  Claude Code's `sessions` folder while Claude Code is rewriting it.
- On a narrow screen the chosen view's chip (Archived, Hidden) is in sight as soon as it is drawn, and again after the
  screen turns.
- The broker logs each kind of diagnosis line from the phone at most once every 10 seconds on its own, so one kind no
  longer keeps out another.

## [0.9.0] - 2026-12-07

### Added

- "Mark all as read" over the home list's Unread view marks every session shown there read, those of the chosen folder
  only when one is chosen. Sessions waiting for an answer keep waiting.
- A session's notifications can be turned off, from the menu a long press on it opens or from More in its conversation's
  menu: the ends of its turns, notifications Claude sends and files it sends are no longer told, requests that wait for
  an answer still are. The list shows a struck-out bell on it.
- A session open elsewhere that ccrc does not drive (`claude` in a terminal, a background session, a VS Code tab without
  the wrapper) is notified when it waits for an answer there, as the file Claude Code keeps for it in its `sessions`
  folder says: a permission prompt, a question or another request, not a menu open there such as `/model`. The phone
  can't answer it; the notification says where to. A terminal or VS Code session first waits as long as the VS Code
  session notifications setting says, a background session is told at once, and a muted session is told too. The app
  icon counts the session while it waits, and the notification closes once it no longer does. The list shows it as
  needing input, in the Needs input view and its count too, and its conversation ends with a card that says what it
  waits for and where to answer it.
- Sessions and folders can be hidden, from the menu a long press on one opens in the list or the folder tab. They leave
  the home list, the folder tab and search for "Hidden" at the foot of the list, where they open and come back; a hidden
  folder's sessions to come are hidden too. Hidden sessions still notify, count on the app icon and show in the "Needs
  input" view.
- A folder's notifications can be turned off too, from the menu a long press on it opens in the folder tab: every
  session of the folder, those to come included, is told of as a muted one. Settings > Notifications and input lists
  the muted sessions and folders, each to turn on again.
- The folders the file viewer opens from every session (`fileRoots`) are added and removed in the phone's settings too
  (Account and security). Adding one from a remote device asks for Face ID unless that device confirmed the login
  with a passkey within `stepUpMinutes`, a new setting (15 minutes by default); a device without a passkey registers
  one first. Removing asks for nothing. A folder that is not there or not a folder, `/`, the home folder or one
  holding it, Claude Code's folder, ccrc's config, state or data folder (in one or holding one) or a secret folder is
  refused, as written and as the folder it really is, and the reason shows under the entry line. The change goes into
  `config.json`, the other keys as they are; additions, removals and refusals go to the audit log. A file the viewer
  refuses for lying outside these folders offers to add its folder; once it is added, the link opens it.
- The phone's copy for reading while the laptop is away keeps as many of the last conversations opened as Settings >
  Account and security > "Kept automatically" says (0 to 20, 5 by default; 0 keeps pinned ones only). "Save offline" in
  the menu a long press on a session opens, or in a conversation's menu > More, pins up to ten sessions besides them: each is saved at once and again
  whenever it opens, with more of its end, and the app opened offline lists them first. "Saved for offline" below lists what the phone
  holds with when it was saved and its size, to remove or unpin one, or remove all. A conversation saved again goes on
  into what its last copy held before it, so opening it with less loaded no longer shortens its copy. The pins go with
  the copy on logout, a password set again or the copy's time running out. The switch is now named "Save conversations
  on the phone".
- Temporary sessions, started from the phone's new-session screen ("Temporary session"): a session that starts in an
  empty folder of its own in memory (or on disk under `/tmp`), with a Claude Code folder of its own, so it reads none
  of your settings, instructions or memory, cannot read or write outside its folders, runs its commands in Claude
  Code's sandbox with your sign-in, the runtime folder, `/tmp` and this machine's own services kept from them, and is
  erased with its folder when ended or at the next boot. Its commands get the broker's Node.js and your home folder's
  tool folders on `PATH`, read only. "Memory, read-only" gives it folders to read and copies of your instructions and
  the folders' memory; "Try out" lays a layer of its own over a folder at the same path, so it can change and build it
  while the folder stays as it is (Claude Code runs no program from it: its folders are left off `PATH`, and a folder
  holding a startup file of your shell is not tried out); "Custom" sets each rule, paths and names to block included.
  Notifications of a temporary session say only "Temporary session" and what kind they are, the audit log keeps only
  its start, end and copy-outs, and its attachments leave the uploads folder once sent. On the phone, temporary
  sessions sit apart at the top of the home list and in no folder, search, archive, hidden view or offline copy; the
  conversation's Temp mark opens its rules and the space it uses, a tool call the rules blocked says so, and a command
  asking for a host on your own network, or one given by number, is flagged with Deny first. Ending one erases it, or
  stops one kept until reboot; "Take out files" stops it, then copies files out or opens them to download, and lists
  each tried-out folder's changes with diffs to apply file by file or copy as a patch. File names and hosts the session
  made show whole, with hidden characters written out. Once erased, here or anywhere else, nothing of it stays on the
  phone. It needs bubblewrap, allowed to make user namespaces, and socat (the new `sandbox` step of `ccrc setup` checks
  them and says how to install them); trying out folders also needs overlay in user namespaces and util-linux `unshare`
  2.38 or newer, which setup's `doctor` step, the phone's status screen and the new-session screen report on.
  `ccrc uninstall` removes the temporary sessions' folders. README "Temporary sessions" lists what stays and what it
  does not prevent.
- Undo where the change was made. A setting changed in the phone's settings (Claude Code, notifications and input,
  language, the VS Code switches, file folders, passkeys) shows "✓ before → after · Undo" under its row until you
  leave the screen or change it again, and a failed save shows in red there. Archiving, hiding or muting a session or
  a folder from the home list leaves its row in place with "Archived · Undo" and the like. The success toasts are gone;
  toasts now tell of failures and of results off the screen. The history button at the top of the Claude Code, the
  notifications and input, and the account and security settings lists earlier changes, the laptop's own edits as
  "Changed on the laptop", each with Undo while nothing has changed it since; the Claude Code list can bring its keys
  back to the first backup. Neither writes back a permission mode the screen does not offer, such as
  `bypassPermissions`: such a change is listed without Undo, and the first backup leaves that key as it is. An undo is
  a change too, kept and undone in turn. An undo that would overwrite a value
  changed elsewhere meanwhile leaves it and says so in a band under the header. Putting back a removed file folder asks
  a remote device for a recent passkey, as adding one does, and brings back every entry the removal took; a removed
  passkey comes back from the same login on the same device within ten minutes, and undoing a registration removes the
  passkey, with the password. The changes are kept in `settings-history.jsonl` in the state folder (values before and after of those
  keys only, no `env` values; passkeys by device name), the newest 300 within 180 days.
- A conversation ends with a warning when Claude Code could not save part of it, or its changes to `~/.claude.json`, as
  it exited with the disk or its quota full (Claude Code 2.1.337). The line on earlier messages a resumed session could
  not load reads in the app's words.
- A turn a scheduled task or a `/loop` wakeup started begins with a line saying so, with its prompt where Claude Code
  gives it: in VS Code sessions as it starts, and in any session once the conversation loads again.
- After a turn, a chip above the empty message box offers the next message Claude Code suggests; a tap puts it in the
  box and sends nothing. Sessions the broker starts ask for suggestions unless VS Code's `claudeCode.promptSuggestions`
  is false, and VS Code sessions have them while VS Code shows the session.
- While a reply scrolls by, the message it answers stays pinned above the conversation, and a tap shows it. Settings >
  Notifications and input > Conversation turns it on or off; until then the phone follows VS Code's
  `claudeCode.pinPrompt`.

### Changed

- Claude Agent SDK 0.3.337. Tested with the Claude Code VS Code extension and CLI 2.1.337.
- The context ring by the message box fills once more of the context is used than VS Code's
  `claudeCode.contextUsageThreshold` says (50% unless set), as VS Code shows usage, or when auto-compact is near. Below
  that it stays empty and still opens the Context sheet. An older broker leaves it filling from the first reply.
- A `fileRoots` entry that is, lies in or holds Claude Code's folder or ccrc's config, state or data folder, or is a
  secret folder, as written or as its real folder, is left out as one holding the home folder is; `ccrc status` and
  the broker's log say why. An HTML page in a secret folder reads only itself.
- A reply streaming to the phone comes as the text it adds, not as all of it again every 80 ms. A page and a broker of
  this version know each other by it; an older page or broker gets and sends the whole text as before.
- As a reply streams in, the phone draws only the reply again, not the conversation above it, and of the reply only its
  last Markdown block.
- A conversation resting at its end that holds more than 400 items keeps only its last 300 a second later; scrolling up
  loads the rest again as before. Nothing is dropped while you read further up or a sheet is open.

### Fixed

- What an agent's transcript gained just as the system's file watch broke shows on the phone at once, not with its next
  change.
- With the app opened straight at a conversation, the conversation's outline no longer moves as the composer takes
  another form, such as a stopped session's note that broker sessions are off: the composer keeps its height under the
  outline and takes its own with the conversation.
- A line on what a viewed page blocked that comes after the page showed (a picture the page adds later, a font it loads
  late) is drawn over the page's top instead of pushing the page down. Lines there when the page shows stand above it
  as before.
- A conversation followed at its end that the phone left a little above its bottom, as iOS may when the app comes back,
  goes to the end when it reconnects with what Claude wrote meanwhile, instead of jumping there with the next message.
  With nothing new it stays where it is.
- A broker session's turn that Claude Code 2.1.337 ends as an error because auto mode could not check some actions
  shows Claude Code's words on what did not run, not Claude's answer again, and its notification says why it ended.

## [0.8.6] - 2026-11-30

### Added

- HTML files open as pages in the file viewer, from a link in a conversation, a link in another file or a page Claude
  sent: with their styles, pictures and scripts, in a sandboxed frame that reaches nothing of the app (see "HTML
  pages" in the security model). Links inside a page open over it, as in Markdown: another page drawn, Markdown at its
  heading, a picture, a folder; back returns to the page before, and the swipe back works from the left edge.
  `#links` scroll inside the page (`:target` and `hashchange` work), and web links open in a new window. View and Raw
  switch as for Markdown, and "Open in browser" shows the page full screen, where it can be zoomed. A page reads only
  its own folder and below (only itself when that folder is or holds the home folder, or is, lies in or holds Claude
  Code's folder or one of ccrc's), and a line under the header says how many files it asked for from elsewhere. Pictures,
  scripts, styles and fonts from the web stay blocked: a line says how many, and "Load" lets them in for that page
  only. A page runs its scripts but opens no window or dialog and starts no download; what a page can still send out
  is described under "HTML pages" in the security model.
- A link to a folder, in a conversation or in a file, opens the folder's `index.html`, or else lists the folder:
  folders first, with size and time changed, hidden and secret entries left out, 1,000 at most. An entry opens over
  the list.
- A message from another session that Claude Code holds back now asks on the phone, with a notification that goes out
  at once, VS Code session or not, since only the phone can answer it. The card says who sent it (the sender's address
  and the name it gives itself), why Claude Code holds it and, in broker sessions, its words as plain text. It offers
  Deliver, always deliver such messages in this conversation (from your own sessions or from any, as Claude Code
  offers), and Drop; when a setting makes Claude Code hold it, only Drop. Broker sessions ask Claude Code to show the
  words and keep the message until it is answered. VS Code sessions need this version's wrapper (`peer_hold` in the
  hello's `caps`; reopen tabs opened before), which passes on only an answer the held message offers; the card there
  shows no words.
- A turn VS Code closes in the middle of goes on: in VS Code when it opens the session again within 20 seconds, as a
  window reload does, otherwise on the laptop in ccrc, which the phone shows. The new setting `continueAfterVscode`
  (on by default; on the phone: Settings > Notifications and input > VS Code) turns the second part off.
- The config key `fileRoots` (default `[]`, set on the machine only): folders whose files the viewer opens from every
  session, besides each session's own folders, such as an outputs folder kept next to the code. `/`, the home folder
  and a folder holding it are refused, and secret files stay refused in them. The phone lists them in Account and
  security; `ccrc status` and `ccrc setup` show them. A config without the key means none, so nothing is migrated.
- The compatibility check warns while the VS Code wrapper is on and the Remote-SSH extension is installed: VS Code can
  pass the wrapper's path on to remote windows, where it does not exist and Claude Code does not start. The README's
  VS Code section says how to empty the setting in each remote's settings; ccrc does not change them.

### Changed

- Opening in VS Code a session the phone is working in no longer stops the turn: it goes on in VS Code. No tool call
  is cut: one running gets up to 15 seconds to end, and the next one starts in VS Code. A permission prompt waiting on
  the phone is asked again in VS Code, and the phone cannot send to the session until VS Code has it. While the phone's
  session runs a subagent, a background task or a call that did not end in time, VS Code opens a copy instead and says
  why. VS Code tabs opened before the update stop the turn as before until they are opened again.
- While the app waits for a list, a sheet's contents or a settings section, it draws their outline in faint blocks with
  a soft light passing over them, in place of a spinning icon: the first screen of the app, the session list, the
  usage, Context, changes, rewind, agents, MCP and output style sheets, and the settings sections. Nothing is drawn
  when the answer comes within a fifth of a second, Reduce Motion leaves the outline still with no light, and what
  comes takes the outline's place without moving the screen. Saving, starting and checking still show a spinner in
  their button.
- A conversation opening draws its outline down at the input, where its last messages come in, going on from the app's
  first screen without a gap. A file opening in the viewer is drawn in the shape of what it holds: lines for text and
  code, a title and paragraphs for Markdown and an HTML page (through the page's loading too), the picture's box until
  the picture has come, with the header's size, toggles and path already in place. A page shows once it has loaded (a
  second after it came if its pictures are slow), so it does not flash blank white before its styles. As before, a
  conversation asked for again keeps its messages on screen, and a page loaded again with its web pictures shows a
  spinner.
- A photo zoomed in also closes with a drag down, as at 1x, once its top has come down as far as it goes (or when it has
  no room to move down): the backdrop fades as it follows the finger, and let go far enough or flicked it closes. Until
  then a drag pans it as before.
- A swipe forward to the ⋯ menu, a photo (at the picture it showed), a Claude Code setting's sheet, the language sheet,
  the passkey registration sheet or a session's actions on the list opens it again, as it does for the conversation's
  sheets.
- Settings pulled down to refresh keep showing their notifications, passkeys, activity and compatibility check until
  the new state comes.
- A page Claude sent also opens the files beside it and below it (its folder), unless that folder is or holds the home
  folder, or is, lies in or holds Claude Code's folder or one of ccrc's, and so do the links followed from it.
- Fast mode is no longer offered on Opus 4.8, which ended it on 2026-11-30: a Fast request there fails instead of
  falling back, even while Claude Code still lists it. When Claude Code's list does not say, Opus 5 models offer it.
- A model missing from Claude Code's list shows a readable name for a one-number version or a dated name too
  (`claude-opus-5` as Opus 5).
- Claude Agent SDK 0.3.332. Tested with the Claude Code VS Code extension and CLI 2.1.332.

### Fixed

- On iPhone (iOS 27), scrolling up a long conversation while its earlier part loaded could throw the list far up into
  that part, and an app reopened from the background could slip from the bottom back to where it stood before. The
  part now goes in only once the list has stood still, and when iOS puts back a place the app had set, the list goes
  back to what you were reading or to the bottom, unless you have moved it yourself.
- With the keyboard up, scrolling a conversation could move the composer behind the keyboard. The conversation now
  fills the area above the keyboard, header and composer included, as a new session does. Where that area is very
  short (landscape), the message field shows two lines at a time so that the composer's buttons stay in view.
- On iPhone, a swipe back from a conversation a notification opened could land on a blank page or an older screen
  instead of the session list. From the first tap in the app, the swipe goes to the list; an older page of the app it
  still reaches before that shows the list too.
- The service log's line for a conversation that moved by itself also tells the page's scroll and the visible area, and
  whether the list went back; a field that stays out of view with the keyboard up gets a line too.

## [0.8.5] - 2026-11-01

### Changed

- A tap on the status bar (in a conversation, the session list or settings) and the jump button go all the way in one
  smooth system scroll, however far, as other iPhone apps do: no jump ahead, no fade, and no restart while Claude
  writes.

### Fixed

- On an iPhone, loading the earlier part of a long conversation at its top could take the list down to its recent
  part. The part now goes in only once the list has stopped, and what you were reading stays where it was.
- When the conversation changed on the laptop and an earlier part could not be loaded, the phone now keeps all it held.
- A phone busy drawing a long part of a conversation no longer drops its connection while the laptop's answer waits.
- With unread sessions the session list could slide sideways on iPhone.
- On iPhone, a swipe forward to a sheet you had closed flashed it open and shut. The sheets of a conversation and those
  of its composer (mode, model, effort, Fast) now open again; other layers, such as the photo and file viewers, still
  step back as before.
- If a conversation still moves more than a screen by itself, the service log gets one line with what moved it and its
  last 20 events, without any text of the conversation.

## [0.8.4] - 2026-10-31

### Added

- Every sheet (model, Effort, Context, the ⋯ menu and the rest) closes with a drag down, as the photo viewer does: it
  follows your finger, the screen behind it brightens as it goes, and a short drag springs back while a longer or quick
  one slides it away, the same as going back. Its handle and title take the drag at any time, its content once it is
  scrolled to the top; a list scrolled down scrolls first.

### Changed

- In a conversation, the jump button and a tap on the status bar scroll with the browser's own smooth scroll: from far
  away the list first steps to a screen and a half from where it goes, then glides the rest, with no fade. A glide is
  not started over each time Claude writes; what came on the way is taken once it ends. The status-bar tap on the
  session list and in settings moves the same way.
- A finger resting on the conversation, or text selected in it, holds it still. What Claude adds meanwhile is no longer
  followed when you let go, not even a short addition: once you have held the list for a moment, the jump button shows
  with its orange dot as soon as something comes, and a tap on it glides to the bottom. A quick tap at the bottom still
  lets the list follow on. Something growing above what you read, such as a picture
  that loads, no longer moves the text under your finger where the browser does not keep it in place itself.
- The jump button ignores a press only while a fling moves fast and a moment after, so a press as the list slows down
  is no longer lost.
- A reply that ends stays on screen until its message takes its place, as a thought does, so the conversation does not
  shrink under you for a moment.
- The new-session screen has one folder choice again: the folder list, which starts on the folder last picked on this
  phone. The chip above the text and its folder sheet are gone. The header names the folder and stays in view while the
  keyboard is up.

### Fixed

- Reading further up a conversation, you could be taken to its bottom when it changed under you, such as a VS Code
  session that came back without what you were reading or a conversation compacted elsewhere. The list now keeps its
  distance from the end, or goes to the top of what it holds now, and says that the conversation changed.
- A part loaded at the top always goes in above what you read, wherever the list was.
- If the conversation still goes to its bottom by itself from more than a screen up, the phone tells the laptop, and
  the service log gets one line with what moved the list, its sizes and its last few events, with no text of the
  conversation, to find the cause.
- A sideways swipe moved the session list, a conversation or a sheet aside with all it showed. Lists that scroll up and
  down no longer move sideways; code, diffs and the filter chips still scroll sideways in their own boxes.

## [0.8.3] - 2026-10-30

### Added

- The conversation shows Claude Code's notices: a model's safeguards that flag a message and have another model answer
  (Opus 4.8 for Opus 5.5, say), from then on or for one subagent's answer; safeguards that stop a response; and lines
  such as a compaction made while you were away. Each is one line in the app's words that opens to Claude Code's own and
  the reason the API gave. The model chip of a running session gets a mark when the latest response came from another
  model than the chip names, or the safeguards moved the session to the model it names; its sheet says which.
- Pictures in a tool's result, such as a Playwright screenshot or an image Claude read, show as thumbnails on the
  tool's card, where they read "[image]", and open in the photo viewer. They are read from the transcript when they
  come into view, a large one once tapped, and the phone's copy of a conversation keeps none.
- Photos zoom. Pinch up to 5x (a long screenshot further, until it fills the width), double tap to zoom in and back out,
  and drag a zoomed photo around; past its edges it gives a little and springs back. At 1x the next photo follows your
  finger as you swipe, and a drag down closes the viewer. Picture files in the file viewer and pictures in Markdown
  files (tap one to open it large) zoom the same way. On a computer, Ctrl with the wheel or a trackpad pinch zooms and
  the wheel pans.
- In the iPhone Home Screen app, a tap on the status bar takes the list on screen to its top, as in other apps: the
  session list, settings, the new-session screen and a conversation, which goes up to the top of the part it has and
  loads the part before there. On any device a tap on "ccrc" at the top of the home screen does the same.
- Pull to refresh: pulled down from its top and let go, the session list reads the sessions and options again (and the
  search), a settings page reads what it shows from the laptop, the new-session screen its folders, a conversation all
  of itself, and the offline screen tries the laptop again. A conversation that still holds back an earlier part loads
  that part at its top instead. Lists that take a pull no longer stretch past their ends; a conversation, only at its
  top.
- Settings > Status and checks > Reload app loads the whole app again, for when the screen looks wrong or stops
  responding.

### Changed

- A new session starts in the folder you last picked on that phone, while the list still has it, rather than in the
  folder of whichever session changed last. A chip right above the message names the folder, also with the keyboard
  up, and opens the list of folders.
- `ccrc update` and `ccrc rollback` ask before they restart the service while broker sessions are at work (a turn under
  way, a request waiting for an answer, a task running in the background): they list them with their folders, and
  told no, switch nothing and keep the new version in `versions/` for the next run. With `--yes` they list them and go
  on. They ask the broker on the wrappers' socket, which only you can reach; a broker before this version does not
  answer, and the command says so and goes on as before.
- The service runs with `OOMPolicy=continue`: when the kernel ends a process of the service for want of memory, such
  as a build Claude runs in a broker session, that process alone ends, not the broker and every session with it.
  `ccrc setup` writes the line in the unit. For a unit written before, the broker adds
  `~/.config/systemd/user/ccrc.service.d/oom-policy.conf` the first time it starts as the service and has systemd
  reload it, which applies it without a restart; a policy the unit or a drop-in names is kept. `ccrc uninstall`
  removes the file.
- A notification the push service does not take (no answer, a 429 or a 5xx) is tried again 5 s, 30 s and 2 min later,
  where it was tried once after 20 s. A try that comes due once its request is answered, its session read or in front
  of you, or a newer notification of its kind sent, is left out; one that goes carries the badge as it is then. The log
  names the network's reason (`fetch failed, ENOTFOUND`) and the try that got through.
- When looking for a new version fails, as with no network yet just after boot, the broker looks again every 15
  minutes until it works rather than the next day, and logs only an error it has not logged just before.
- The activity log moves to `audit.jsonl.1` once it passes 5 MB, replacing the one moved before, and the activity
  screen reads on into it. Turn notes the wrapper left more than a day ago are removed as the broker starts.
- VS Code tabs that connect at once, as after a broker restart, have their conversations read two at a time, the one
  open on the phone first.
- A session followed through its transcript (a terminal, or VS Code without the wrapper) is read again no sooner than
  three times as long as its last reading took, so a very long transcript no longer keeps the broker busy.
- A message you send stays in the composer until the broker says it reached the session; "Sending…" shows once that
  takes a moment. If the connection drops meanwhile, the phone sends it again once it reconnects and it arrives once;
  while offline the composer says it sends once connected, and "Don't send" gives the text back.
- The phone notices a connection that stopped carrying anything (the laptop asleep, a network that went quiet): it asks
  the broker as the app comes to the front, as you send, and every 20 seconds while it shows, and connects again when
  nothing answers within 5 seconds; a connection that is not taken within 10 seconds is tried again. These checks do
  not count as activity for the login's idle time.
- After an update, an app left open says "A new version is installed" across the top and loads the new version as it
  comes to the front, unless a message is being written, a sheet is open or a message waits to be sent; a tap on the
  band loads it at once. The worker that keeps the app is also checked again as the app comes to the front.
- Requests from the phone give up after 15 seconds ("No answer"), and an older answer of the session list no longer
  replaces a newer one.
- The broker compresses its JSON answers, and the web app's files are compressed when it is built, so the session list
  and the first load take less over a slow network.
- Back (the phone's edge swipe, the browser's back) goes the way the screens were opened: it closes the sheet or the
  file or photo viewer on top first, then the screen, up to the home screen, where it stops. It no longer walks back
  through the sessions and settings pages passed on the way. The header's back button and Escape do the same. A
  conversation opened from a notification has the home screen under it, and settings opened with /config go back to the
  conversation. The home screen comes back as you left it: tab, filter, folder, how much of the list was shown and where
  it was scrolled.
- Letting go of the conversation no longer sends it down by all that came meanwhile. When a finger or selected text
  held it at the bottom while Claude wrote, it now glides down only to a short addition (under a third of the screen);
  after a longer one it stays where you are reading and the jump-to-bottom button shows its dot. Scrolled up and back
  down, the conversation follows Claude again only once you reach the very bottom.
- The jump-to-bottom button takes no tap while the conversation still moves from your fling, or for a moment after it
  stops: a tap meant to stop the fling no longer pulls the list down.
- On a phone, a pinch or a double tap no longer zooms the app anywhere, so a stray zoom can no longer leave the
  screen enlarged and taps landing beside what they aimed at. The phone's own Zoom (Accessibility) still works.
- On a phone, a long press selects only text there to read or copy: your messages, Claude's replies with their code
  and tables, thinking, a tool's input and output, a subagent's transcript, side questions, command results, a file in
  the viewer and error messages. Headers, lists, buttons, menus and card heads no longer get selected, as when the
  menu a long press opened on a session showed up with its text selected under the finger. Web links keep iOS's link
  menu. The ⋯ menu's working folder and the account page's device name have a copy button. On a computer, text
  selects as before.

### Fixed

- A line from Claude Code of a shape the broker did not expect (a message's content that is not a list, a block that
  is null, a stream event that is not an object) could end the broker, and with it the sessions started from the phone,
  again and again while VS Code sent the line anew. Each line from a wrapper is now handled on its own: one the broker
  fails on is dropped, its kind and the error's first line logged once a minute, and the lines after it go on. The
  conversation is built past such blocks.
- A failed promise nothing waited for ended the broker. It is now logged, once a minute for each error, and the broker
  goes on; an exception nothing catches is logged before the broker stops, and systemd starts it again.
- The app went blank when the file viewer's code could not be loaded (a network that dropped, or a page left open
  across an update). The viewer now says it could not open, with Try again and Close; a screen that fails to draw
  offers Reload and Go to Home, and the rest of the app stays usable.
- The same phone connecting again (after the app was in the background, or on another network) showed "In use in
  another window". It now takes its place at once; another window or device still asks before it takes over.
- A file under `/assets/` that the broker does not have answered with the app's page; it is now a 404, and the
  service worker never keeps a page in place of a file.
- The conversation lost your place when the phone got it again while you read far back (more than 600 items loaded):
  after a reconnect, when the VS Code tab reloaded, or when an earlier page could not load because the conversation had
  changed. The phone now names the items it is reading, and the broker sends the part around them with the latest
  page. If none of them is left (the conversation was compacted or rewound elsewhere), the list stays where it is and
  says "The conversation changed" instead of jumping to the bottom. Turning the phone in the middle of a long reply
  keeps the line at the top of the screen.
- Coming back to the app shortly after a request's notification no longer moves a conversation you are reading away
  from its end: a notice, "A request is waiting for your answer" with View, points to the request instead.
- A tool card with a long name, as an MCP tool's, kept no room for its done or failed mark, and on a short landscape
  screen the new-session screen's title broke into a letter per line beside a long folder path.
- Touching a photo or a sent file opened from the conversation while Claude wrote could leave the conversation below
  no longer following the reply: the viewer's touches counted as touches on the conversation.

## [0.8.2] - 2026-10-23

### Added

- The device setting "Show Thinking expanded" (Settings > Notifications and input > Conversation, off by default). On,
  Thinking starts expanded in the conversation and in a subagent's transcript, and a thought still streaming shows its
  text as it comes. A streaming thought now opens and closes on a tap like the others; a box opened or closed by hand
  stays so, after a reload of the page too, and the rest follow the setting.

### Changed

- A long press on Claude's reply (one still streaming too) or on a message you sent (one still queued too) selects its
  text, with the magnifier and the menu to copy it, as text does elsewhere on the phone; on a computer a right click
  shows the browser's own menu. While text in the conversation is selected, the conversation does not scroll to what
  comes (the jump button marks it) and follows again once nothing is selected; a reply or a thought still streaming
  holds still while text in it is selected and catches up once it is not. A long press on a file link in a reply shows
  no link menu (a tap still opens it in the viewer). The actions of replies and messages (Copy as Markdown, Export
  conversation, Fork from here, Redo from here) open from the ⋯ before the time only, and its 44px target no longer
  reaches into a message's bubble.

### Fixed

- On an iPhone the conversation stuttered as it scrolled up or down while Claude worked or subagents reported progress,
  and as each earlier page came in: the app set the list's position while a finger or a fling moved it. It no longer
  moves the list while you scroll. Safari 27 and other browsers keep what you read in place themselves; on older iOS the
  app does it once the list rests. An earlier page that arrives while you scroll goes in when the list rests, so after a
  fast fling to the top it shows a moment later.
- The jump-to-bottom button, tapped right after touching the conversation (just after a fling up, say), could stop well
  short of the bottom and then stay hidden until the list was touched again. It now goes all the way down, and puts in no
  earlier pages on the way.

## [0.8.1] - 2026-10-23

### Fixed

- On an iPhone, sheets (the session menu, the composer's chips, settings such as Language) showed only their dimmed
  backdrop, with the panel's switches floating alone: the panel's frame hid itself so that iOS's top-edge check would
  pass through it, and iOS then left the panel undrawn. The frame now starts below the backdrop's top strip instead.

## [0.8.0] - 2026-10-23

### Added

- The phone app in English. It shows Korean when the phone's first preferred language is Korean and English otherwise
  (Auto, the default), or the language chosen under Settings > Language (언어 / Language on a phone in Korean): 한국어 or
  English. The choice is kept on the phone, so the login screen follows it as well. Every screen is translated; what
  Claude and Claude Code write shows as written. Notifications are written in each phone's language: the app tells the
  broker when it subscribes and whenever its language changes, which the broker keeps as `lang` in that device's
  notification settings in `~/.config/ccrc/push.json`. A conversation exported from the phone gets the broker's headings
  and lines in the same language.
- `ccrc setup`'s `ssh-keygen` step also checks that it is from OpenSSH 8.2 or newer, which `ccrc update` needs to
  check release signatures: it asks ssh-keygen what git asks it, and one without `-Y find-principals` gets a warning
  that updates will stop at that check, with how to fix it. Setup goes on either way. `ccrc update`, when it stops
  for that reason, now says how to fix it as well.
- Notifications Claude decides to send: when Claude calls its PushNotification tool (after "tell me when the tests
  finish", say) and Claude Code runs the call, ccrc sends it to the phone at once, unless the phone is showing that
  session, and leaves out that turn's "Finished". A call Claude Code refuses or that fails sends nothing. The device
  setting "Notifications from Claude" (on by default) turns them off; with "Show tool names" on, the notification
  carries Claude's text. Claude Code's own call pushes nothing without Remote Control; a PostToolUse hook then makes it
  read "Mobile push requested." when ccrc sent it, Claude Code's "Not sent — this terminal is active" when the phone was
  showing the session, and leaves Claude Code's own answer otherwise. Broker sessions register the hook through the
  Agent SDK. In VS Code sessions a wrapper from this version adds it to the extension's `initialize` and answers it
  itself from what the broker last said (`claude_push` in the hello's `caps`); tabs opened with an older wrapper still
  get the notification, but Claude reads Claude Code's "not sent".
- Unread sessions. A session is unread when a turn ended while the phone was not showing it (any turn of a broker
  session; a VS Code session's turn when the phone sent to, started or answered in it after VS Code's last message,
  within two hours before the turn started) or when a notification about it went out, until the phone opens it or VS
  Code writes to it. The list shows a dot and has an "Unread" filter; the session's ⋯ menu (under More) and a long press
  in the list offer "Mark as unread" (and "Mark as read"). Kept in `~/.local/state/ccrc/unread.json` (0600; session ids
  and times, for a month and 500 sessions at most), so it outlasts a broker restart; `ccrc uninstall --purge` removes
  it.
- Agent map: a subagent's transcript open on the phone now updates as Claude Code writes it. While it is open the
  broker watches the file (the kernel's file watch, or a look at its size twice a second where no watch is left, as an
  editor watching a large tree can use them all), reads only what was added, and sends the new items over the
  WebSocket; the phone reads it every 2 seconds again only when the broker cannot follow the file. A shell's output is
  read by the broker every second while it changes, every 2 seconds while it does not, and once more when the shell
  ends, and sent only when it changed.
- "Run in background" on a Bash or Agent card the turn waits on, once Claude Code lists it as running in the foreground
  (a subagent after 2 seconds), and on the agent map's card of a subagent or shell running in the foreground: Claude
  Code moves it to the background, the card says it runs there, and the turn goes on. Broker sessions use the Agent
  SDK's `backgroundTasks`; VS Code sessions need this release's wrapper (reload the VS Code window), which says so in
  its hello and passes `background_tasks` on only for a call Claude Code runs in the foreground. With an older wrapper
  the card shows how to get it instead of the button.
- The changes sheet has two tabs. "This session" adds the files the session's subagents and workflow agents changed
  (Edit, Write, MultiEdit and NotebookEdit calls in their transcripts), marked as an agent's. "All in git" shows the
  folder's git changes the way Claude Code's diff panel does: since the branch left its base branch when it is ahead of
  it (committed and uncommitted together), else since HEAD, with untracked files the session made. A running session
  asks its own Claude Code (`get_workspace_diff`, under its read rules); for a session without a process, or when Claude
  Code cannot answer, the broker works it out with read-only git commands. Either way the lines of key and token files
  and of files outside the session's folders stay hidden, and the same bounds apply (50 files, 1MB and 400 lines a file,
  2MB in all). Lines can be picked and commented into the composer as before.
- Side questions (`/btw` in the composer, or Side question in the ⋯ menu) ask Claude Code beside the conversation,
  without interrupting a turn or adding to the conversation, and show its progress. The latest 20 questions and answers
  stay in the phone tab's sessionStorage and go with a follow-up as its thread, the latest first up to 256KB. A question
  is cancelled after five minutes or by the user. When the phone's connection drops while it waits, it waits again once
  it is back: the broker keeps how the question ended in memory for ten minutes. A question refused because an earlier
  one is still being answered elsewhere can give that one up and be asked again. A session without a process is started
  first, when the user asks.
- A fork can run in a worktree of its own: the fork sheet has the new-session screen's worktree switch and name, with
  the same checks. Claude Code makes a new worktree from the HEAD of the original session's folder, and the sheet says
  how many uncommitted files stay behind; a session already in a worktree forks into a new one beside it, from that
  worktree's HEAD. A worktree that is already there is not reused. The switch says why it is off outside git and for a
  session in a subfolder of its repository, whose fork would work at the worktree's top.
- A fork from a message, and a rewind to one, put the message's photos and documents back in the composer with its
  text, uploaded again from the transcript. The ones that cannot be (gone from the transcript, of a kind the phone does
  not attach, too large, past the composer's ten) are named.
- Claude's replies can be copied: a long press on a reply, or the ⋯ before its time, shows its Markdown as Claude wrote
  it, to copy whole or to select part of, and `/copy` copies the latest reply, as in VS Code.
- The conversation can be exported as a Markdown file, from the ⋯ menu (Export conversation under More), `/export` or a
  reply's actions: a heading for each turn with its time in the phone's time zone, Claude's text as written and, unless
  turned off, a line for each tool call. The broker makes it from the transcript, so a stopped session exports too. It
  copies whole or downloads through a ticket that lasts a minute, as files do; each export is recorded in the audit log
  without its text.
- The usage sheet (`/usage`) shows, after the plan's limits, what the usage of the last day and week went to, as Claude
  Code reads it from this machine's transcripts for VS Code's Account & usage: the traits over a tenth of it with what
  to do about them (named in the app's language where Claude Code 2.1.301 names them, by Claude Code's key otherwise),
  the subagent, skill, plugin and MCP server it came from most, and tables of each. The Context sheet has "See what's
  contributing to usage". The answer comes from the session's own Claude Code, another running one, or one started for
  the question, and is kept five minutes. A VS Code session answers it itself once its tab runs the wrapper of this
  version.
- Beside the Context ring, as in VS Code's prompt box, the minutes the prompt cache has left after the last reply, or
  that it ran out; the Context sheet says how long the session has been idle and how many tokens the next message
  caches again. It follows the time to live Claude Code asked for (`cache_creation`) from the request of the last
  response, and a stopped session's comes from its transcript.
- A plan's lines take comments: tap a line of the plan to write one, tap it again to change it. "Keep planning" sends
  them after the feedback as `Line n "<the line>": <comment>` (`줄 n "<the line>": <comment>` on a phone in Korean), a
  code block by its first line of code.
- Sessions open in a terminal, in the background, under `claude -p` or in a VS Code tab opened before the wrapper take
  text from the phone through Claude Code's inbox socket for messages from other sessions (Claude Code 2.1.224 or
  later). Claude gets it as a message from another session, "ccrc phone" ("ccrc 휴대폰" from a phone in Korean), and the
  composer says so before sending: what Claude asks again where the session runs, that "/" commands are not run, and,
  from the transcript's last permission mode and the `crossSessionInbound` settings ccrc can read, when the message
  waits for approval in the terminal or in `claude agents` or is not delivered. The message waits under the conversation
  until its transcript shows it. Such sessions no longer read "View only" in the list, and a background session reads as
  open in the background; a session of another inbox format stays view-only.
- On iOS, when the app comes to the front within two minutes of a notification about a request that still waits, it
  goes to that request's card, once per request: iOS can open the app from a notification without going where it
  points. A notification's tap that reaches the app decides instead, and the service worker marks the address it opens
  the app at (`?tap=1`). Other platforms, a new session's draft and answered requests are left alone. The broker says
  which request it was (`GET /api/push/recent`).
- The config key `vscodeArchive` (default `false`, also switched on the phone in Notifications and input > Session
  list): sessions VS Code's Claude Code extension archived, by hand or after its days without use, count as archived in
  ccrc's list, marked "Archived in VS Code". VS Code's state database is only read. Bringing such a session back on the
  phone, or sending it a message, keeps it in the list (`<stateDir>/vscode-unarchived.json`) and leaves it archived in
  VS Code; the mark goes once VS Code shows the session again.
- Claude Code's dialogs can be answered on the phone. When the model refuses a message and Claude Code asks what to do
  (with `switchModelsOnFlag` off), the card offers going on with the fallback model, editing the message (which comes
  back in the composer) or closing it; auto mode's notice that its classifier now runs billed requests offers going on
  or stopping the turn. The buttons take a tap only after the card has shown for half a second. Broker sessions declare
  the refusal dialog to Claude Code, so it asks instead of ending the turn; they leave auto mode's notice undeclared, so
  there Claude Code goes on in auto mode without asking, as before. A dialog nobody answers is closed by Claude Code
  after its `dialogExpiry` (5 minutes by default) with the dialog's default: the refusal stands and the turn ends, and
  auto mode's notice stops the turn. VS Code sessions need this version's wrapper (`user_dialogs` in the hello's
  `caps`), which passes on only an answer the dialog offers and tells VS Code to close its copy. Fable's usage credits
  consent stays with VS Code: the phone shows what it asks and the credits left, read only. The notification of a
  dialog names what it asks.
- Signing in to an MCP server from the phone: the MCP sheet offers Authenticate for an HTTP or SSE server or a claude.ai
  connector that needs it. Claude Code starts the sign-in (`mcp_authenticate`) and the phone opens its page; its last
  page is Claude Code's redirect to the machine's `localhost`, which the phone cannot open, so its address is pasted
  back in the sheet and Claude Code finishes there (`mcp_oauth_callback_url`), then connects the server again. Only a
  redirect to `localhost` with a code goes to Claude Code, and the audit log names the server only. VS Code sessions
  need this version's wrapper (`mcp_auth` in `caps`), which passes on the server's name alone (Claude Code picks the
  redirect) and of its answer only the page and whether a redirect comes back.
- Passkeys (Face ID) confirm remote logins. In Account and security a phone registers one, after its password, for the
  host name it opens ccrc at. From then on every login from a device other than the machine itself is confirmed with a
  passkey when it starts and again after `passkeyHours` (new config key, 18 by default), as Claude's own Remote Control
  does for trusted devices; until then the phone shows only the passkey screen. Another allowed device, a second phone
  or a tablet, registers its own on that screen at its first login, after the password; a device that has registered one
  confirms with it. Removing one asks for the password too; `ccrc passkey [list | remove <id> | reset]` lists and
  removes them on the machine, for a lost phone. Kept in `~/.config/ccrc/passkeys.json` (0600; public keys and when each
  was used), which `ccrc uninstall --purge` removes. The broker checks registrations and confirmations itself with
  Node's crypto; there is no new dependency. `ccrc rollback` to 0.7.x turns the confirmation off: 0.7 does not read
  `passkeys.json`, so the password alone logs in. The passkeys stay, and updating again brings the confirmation back.
- Recent conversations to read while the machine is off. The phone keeps the end of the last five conversations it
  showed (80 items or 160KB each at most) in the browser's IndexedDB: what was said, tool calls by name and summary,
  file names. Tool input and output, diffs, command output, thinking and pictures stay on the machine. When the broker
  cannot be reached (the machine off or asleep, Tailscale down, the broker stopped or answering with an error), the app
  still opens and lists them; a conversation opens read only and says so, and the app goes back to the live ones once
  the broker answers. The copy belongs to the login: logging out, a new password (on the phone, or with `ccrc passwd`,
  which a connected phone hears of at once), a login ended at the machine (`ccrc logout`, idle time, a login on another
  device), the device leaving `allowedDevices`, `leaseIdleMinutes` passing without reaching the broker (also while the
  copy is on screen) and a passkey confirmation coming due all delete it. "Save recent conversations on the phone" under
  Account and security (on by default) turns it off and deletes it, and shows how much it holds. `/api/me` also gives a
  logged-in phone `leaseIdleMinutes`, when the password was set (`loginSetAt`) and, with passkeys, how long until the
  next confirmation (`passkeyLeftMs`); a connected phone asks again when one of them changes while the broker runs.
- A session VS Code opens while another process holds it no longer turns into a copy without a word. When it rests in
  another VS Code tab (nothing running, waiting or queued there, no background task, no job scheduled with CronCreate or
  ScheduleWakeup) under this version's wrapper, it moves to the new tab at once: the old tab's Claude Code ends as when
  the tab closes (input closed, no error), and both tabs say so in a line below the conversation; sending in the old tab
  moves it back. Otherwise the new tab still opens a copy after up to 9 seconds and says which kind of process keeps the
  original (another VS Code tab, a terminal, a background session) and that messages sent there do not reach it, and the
  copy is named "(복사본) <title>" ("(copy) <title>"; a copy of a copy counts on as "(복사본 2)"), which Claude Code writes
  with the copy's first message. The phone is notified once, when the copy takes its first message, and its activity log
  tells "Moved from another VS Code tab" from "Opened as a copy in VS Code". The lines are in the language of the
  phone's notifications, or of the laptop's locale when no phone is subscribed. The wrapper says it can in its hello
  (`hand_over`, `claim_notice`).
- Korean versions of the README, this changelog and the security policy (`README.ko.md`, `CHANGELOG.ko.md`,
  `SECURITY.ko.md`). Each version links to the other at the top.

### Changed

- `install.sh` no longer stops when `ssh-keygen` is the only base tool missing. It still offers to install it, asking
  for sudo as before; when it stays missing (sudo not given, `--no-system`, no package manager, or its install
  failing), the install goes on with a warning that `ccrc update` will stop at the signature check until it is
  installed. Installing never used it: `install.sh` does not check tag signatures.
- The composer's agent chip stays for the whole conversation: dimmed until the conversation uses a subagent or
  workflow, and beside the notice that takes the composer's place in a session the phone can only view (open in VS
  Code or a terminal and taking no messages from here, its folder gone, remote sessions off). Tapping it opens the agent map, which says when no
  agent was used. Its running count has a place two digits wide, empty while no agent runs, so the chip keeps one
  width. The Context ring moved next to the paperclip: one line reads paperclip, Context, model, Effort, agents …
  permission mode, send; when that does not fit, line 1 holds the agent chip and the permission mode, line 2 the rest.
  The new-session screen has neither the ring nor the agent chip.
- Claude Code settings on the phone are saved as soon as they are changed: a switch or choice when it is picked, text on
  Enter or on leaving the field, a rule or folder when it is added or removed. A toast says what was saved and can undo
  it; the save bar, its button that dropped the changes and the confirmation sheet are gone. Saves go one at a time in
  the order made, each against the file the last one left, and a key changed again before its turn is saved once. When
  the file changed meanwhile, the change still goes through if its own key was left alone; otherwise the file's value is
  shown.
- Backups of Claude Code's settings (`settings.json.ccrc-<time>.bak`) are made once per ten minutes of editing instead
  of once per save, and the one from before ccrc first changed the file is kept besides the last ten.
- Effort in the Claude Code settings is set per model (`modelSettings.<model>.effortLevel`, where `/effort` saves it),
  for each model Claude Code offers with effort levels and each the file names. A top-level `effortLevel` (what the
  Effort row of 0.7 saved) still reaches the older models, such as Fable 5.1 and Opus 5, that have no effort of their
  own, but not the 5.5 ones: it is shown on those models' rows and on a row of its own, where it can only be removed.
- The app icon's badge counts the sessions waiting for an answer and the unread sessions, the same sessions the list
  marks. It no longer depends on which device was told, and a turn that starts by itself no longer clears it.
- Notifications that no longer count are closed: the end of a turn, Claude's notification, files sent and a copy's first
  message once the session is read (opened on the phone or written to in VS Code), a request once it is answered, and
  any notification once a newer one of the same session and kind shows (iOS keeps both otherwise). The phone does this
  when the app comes to the front, opens a session or hears that the list changed, closing the notifications of the
  session it shows as well, and when the next notification arrives: every notification now carries when it was made and
  the ids of the sessions left unread or waiting for an answer, and the test notification and the update notice carry
  the badge too. A notification too long with those ids goes without them. While the app is closed nothing else reaches
  the phone, so a session read in VS Code keeps its notification, and the icon its number, until then. Turning
  notifications off and logging out in the settings close all of the app's notifications. iOS 26.5 and later do not
  close a notification within 30 seconds of showing it; the app tries again once that has passed, while it is in front.
- Long sessions open faster on the phone. A conversation opens with its latest 40 items or so, and earlier ones load as
  you scroll up, keeping your place; a search hit or a subagent far back opens with the part around it, and the part
  after it loads as it comes into view. The broker keeps a conversation it has built until its transcript changes, reads
  a compacted transcript from its last compaction only, and compresses what it sends over the WebSocket
  (permessage-deflate).
- The rewind list, the changes sheet, the to-do panel, the agent chip and the agent map cover the whole conversation,
  whatever part of it the phone has loaded.
- The VS Code wrapper also passes on `get_workspace_diff` (nothing else in the request) and `side_question` (the
  question and its thread, text only), the progress of the broker's side questions and their cancelling, and tells the
  broker so in its hello (`workspace_diff`, `side_question`). VS Code tabs opened before the update keep the older
  wrapper until they are opened again: side questions are off there, and git changes are read by the broker.
- A NotebookEdit call shows the cell's change when Claude Code reports the cell's source from before it.
- The session's ⋯ menu keeps its four tiles and the rows used most: Side question, Rewind, Changes, Context and usage
  and Agent map. MCP servers, Output style, Mark as unread, Clean up worktree and Stop running remotely moved under its
  last row, More, which shows them in the same sheet and leads back to the menu where it was; Export conversation is
  there too. The menu has the same rows in every session and, with Stop this turn on top while a turn runs, still fits a
  390×844 screen.
- The "/" list follows the commands Claude Code announces during a session (when a command or skill file is written,
  or plugins or skills reload), in sessions the broker runs and in VS Code, and leaves out the commands Claude Code
  binds to its own terminal (such as `/color` and `/focus`). A broker session's list is known from its start instead
  of its first turn. The wrapper hands the latest list again to a broker that connects anew.
- Sessions run by `claude -p` show as open in "SDK" instead of "sdk-cli".
- With the keyboard up on an iPhone, the session's ⋯ menu lets the keyboard go down and then opens at its full
  height.
- `ccrc status` shows the passkeys, and `ccrc setup` tells about registering one on the phone.

### Fixed

- `ccrc update` checked release signatures with the `gpg.ssh.program` of your git config, if one was set, and under its
  `gpg.minTrustLevel`. A program that only signs, or the trust level `ultimate`, stopped the update at a good
  signature, reported as one that does not check out or as needing OpenSSH 8.2 while `ccrc setup` found `ssh-keygen`
  fine. It now always checks with the `ssh-keygen` on `PATH`, the one setup checks, against `.ccrc-allowed-signers`
  alone.
- The composer no longer moves while typing in a session whose agents start and end: the agent chip coming and going
  changed the number of chip lines, and its running count its width. The input also fits its text again when the
  window's size changes, so the first key after turning the phone no longer grows it by a few pixels.
- Sessions whose transcript starts with a long first message (one typed while Claude worked, with pasted text or
  images) were listed under a folder with no name and could not be opened: their working folder now comes from the
  transcript, or, when it names none, from the other sessions of the same project folder.
- Picking "Default (recommended)" in the phone's model sheet saved `"model": "default"`, which Claude Code takes for a
  model name, so the effort set for the default model did not apply. That entry is now the sheet's "Default", which
  removes the key, and "default" is not saved as a model; one already in the file is shown as it is, with a hint.
- Turning notifications off and on again on a phone keeps the choices made before (VS Code delay, turn end, tool
  names) instead of going back to the defaults.
- The conversation no longer moves while subagents or background tasks report progress. It stays at the bottom only
  while you are at the bottom, keeps what you are reading in place otherwise (Safari has no scroll anchoring of its
  own), and marks new content only when a message, a request or a reply comes. A running subagent's card no longer
  shrinks and grows with each step, and a message that wraps as you type no longer pulls the conversation up.
- `ccrc update` said to reload VS Code windows only when the wrapper protocol changed. Claude tabs opened before an
  update need a reload to get the new wrapper's features too (the names in its hello's `caps`), so it now also says so
  when there are new ones, and names them. The version you update from gives this advice: updating from 0.7 still does
  not, see "Upgrading from 0.7".
- The ⋯ button in a conversation's header took taps on a 36px square; it now takes them on 44px, as the back button
  does.
- Opening the app while the broker could not be reached showed "Safari cannot open the page" or, from the browser's
  cache, a spinner that never ended. The service worker now keeps the app's page and its files (`/assets/`, the current
  and the previous version) and serves them when the network fails, answers with an error or takes more than 3.5
  seconds; it never handles `/api/`. The app then asks the broker again every few seconds and on "Reconnect".
- While the connection is down, requests that fail in the network no longer toast "Failed to fetch" every ten seconds on
  the session list, and the "Disconnected" banner stays up between reconnection attempts.
- On an iPhone, dragging on the dim around an open sheet (the ⋯ menu, say) stretched the page: until the finger
  lifted, a band at the top of the screen was left undimmed, the header went off the screen and the sheet's bottom was
  cut off. The dim now covers the whole page and takes no drags, and the page as a whole no longer stretches past its
  ends (the lists inside still do; in an Android browser tab, pulling down no longer reloads the page). A sheet follows
  the visible part of the page only while the keyboard is up or the page is zoomed in.
- iOS 27 blurs the top of a Home Screen web app. The headers of the app's screens and of the file and photo viewers
  now meet the top edge as sticky boxes with their own background, which iOS draws in the status bar instead; while a
  sheet is open, the dim's colour.

### Security

- The wrapper passed the broker's `get_usage` on to Claude Code with whatever else the request carried. It now takes
  only `skip_behaviors`, and passes back the causes of usage (traits, and the names and shares of subagents, skills,
  plugins and MCP servers) besides the limits and session totals, nothing else of the answer.
- `ccrc setup` offered every iOS and Android machine in the tailnet for `allowedDevices`, and `--yes` allowed all
  the online ones, phones of other people in a shared tailnet included. It now offers only the machines of the
  Tailscale user this machine belongs to, and `--yes` adds one only when there is exactly one; otherwise it adds none
  and says how to add yours (`ccrc setup` in a terminal, or `ccrc config set allowedDevices`). A tagged machine, or a
  Tailscale that does not report users, gets none offered. A list already in config.json is left as it is: to see
  whether an earlier `--yes` let in phones that are not yours, look at `devices` in `ccrc status`.
- `ccrc update` used a copy of the version it updates to that was already in `versions/` without checking its tag: one
  left by `install.sh`, which does not check signatures, or by an update checked against an older
  `.ccrc-allowed-signers`. It now checks such a copy as it checks a download, and fetches the tag again when the copy
  does not pass.
- `ccrc update` took a signed tag of an older release, offered under a newer release's name, for the newer release, as
  `git verify-tag` does not look at the name. It now checks that the tag was signed under the name it was fetched as,
  and that the copy is at the commit the tag names.

### Upgrading from 0.7

- A phone whose first preferred language is not Korean shows the app in English after the update. To keep Korean,
  choose 한국어 under Settings > Language.
- Phones that turned notifications on under 0.7 are written to in Korean until the app is opened once after the
  update, when it tells the broker its language.
- The next notification closes those that no longer count once the phone has the new service worker, which it fetches
  when the app is opened; iOS may keep the old one until the app is closed in the app switcher and opened again.
- After `ccrc update`, reload VS Code windows (Developer: Reload Window): updating from 0.7 does not say so, and a
  Claude tab opened before the update keeps the wrapper of 0.7 until it is opened again. Until then, in that tab's
  session, the side question sheet and the cards and agent map that would offer "Run in background" say to open Claude
  Code again instead, the changes sheet's git view is read by the broker, the usage sheet's causes come from another
  Claude Code, a "/" list Claude Code changed while the broker was away shows from its next change, Claude Code's
  dialogs are answered in VS Code only, the MCP sheet's Authenticate says the wrapper does not know it yet, Claude reads
  Claude Code's "not sent" after a PushNotification call that reached the phone, and the session does not move from that
  tab when another tab opens it: the other tab opens a copy after up to 9 seconds, named and announced as other copies
  are.

## [0.7.3] - 2026-10-18

### Fixed

- A machine without OpenSSH's `ssh-keygen` installed ccrc but stopped at its first `ccrc update`, which checks release
  signatures with it. `install.sh` now counts `ssh-keygen` among the base tools and installs it with them
  (`openssh-client`, `openssh-clients` or `openssh`, asking for sudo as before); `ccrc setup` has an `ssh-keygen` step
  that says why it is needed and how to install it; and `ccrc update` says what to install, or that OpenSSH is older
  than 8.2, instead of reporting a signature that does not check out.

## [0.7.2] - 2026-10-18

### Added

- GitHub Releases: `.github/workflows/release.yml` runs `scripts/sync-releases.sh` when a tag is pushed, which makes a
  Release for each tag from v0.7.0 that has none, with its CHANGELOG section, install and update commands and a
  compare link (`scripts/release-notes.sh`). Tags with a `-` become pre-releases; pushes to `main` and a manual run
  fill in releases a failed run left out.
- CI: `.github/workflows/ci.yml` runs `npm ci`, `npm run typecheck`, `npm test` and `npm run build` on Node.js 22 for
  pushes to `main` and `dev` and for pull requests.

### Security

- Release tags are signed with SSH from 0.7.2, with the keys in `.ccrc-allowed-signers` at the repository root. An
  install of 0.7.2 or newer holds that file, so `ccrc update` checks each tag it updates to with `git verify-tag` and
  stops unless it carries an SSH signature from a key in that file; this needs OpenSSH's `ssh-keygen`. The release
  workflow makes no Release for such a tag either. The update from 0.7.1 or older to 0.7.2 is not checked; the README's
  "Verifying a release" shows how to check a tag by hand.

## [0.7.1] - 2026-10-18

### Changed

- Consent to sudo is no longer taken from `--yes`. In `install.sh` and `ccrc setup`, every use of sudo (base tools,
  Tailscale's installer, `tailscale up`, `tailscale set --operator`, and `sudo loginctl enable-linger` when linger
  needs it) says what it runs and why and asks at the terminal, `--yes` or not. Without a terminal it runs only with
  the new `--allow-sudo` option, which `install.sh` also passes on to setup; otherwise `install.sh` stops before
  installing base tools, and setup leaves the step as "sudo consent needed", goes on with the steps that do not need
  it, and says how to finish. `deploy/install-service.sh` still uses no sudo. When `install.sh` installs an earlier
  version, whose setup takes `--yes` as consent to sudo, it runs that setup without `--yes` (or, without a terminal,
  stops before it) unless `--allow-sudo` is given.

### Fixed

- When looking for a new version fails (the update check, and `ccrc update`), the message now names the line of
  git's output that says why ("Repository not found.", "Could not resolve host", a timeout) instead of git's closing
  advice ("and the repository exists."). A user name or token in the repository URL is still left out.

## [0.7.0] - 2026-10-18

The first public release: an installer, updates, and the changes needed to run on machines other than the author's.

### Breaking

- The VS Code wrapper now needs Node.js 22.18 or newer, as `ccrc` does (its built relay used to run on Node.js 20).
  Without one it runs Claude Code directly and notes it in `wrapper.log`, so VS Code keeps working but the phone cannot
  see or drive its sessions.
- `bin/ccrc` and `bin/ccrc-wrapper` no longer look in `~/.local/opt/node22`. They look in `CCRC_NODE`,
  `<dataDir>/node/bin/node`, the Node.js the install recorded, then `PATH`. A development checkout needs one of these
  before it is updated: see "Upgrading from 0.6".
- `allowedDevices` matches only the first label of a machine's MagicDNS name in your tailnet, no longer the host name
  the machine reports itself, and never machines shared in from another tailnet. An entry that named a host name
  different from the MagicDNS name no longer lets that machine in.

### Added

- `install.sh`: checks the platform, installs missing base tools (asks first, uses sudo), downloads Node.js 22 checked
  against `SHASUMS256.txt` when no Node.js 22.18+ is found, builds ccrc into `~/.local/share/ccrc/versions/<version>`,
  links `current` and `~/.local/bin/ccrc`, then runs `ccrc setup`. Options `--version`, `--ref`, `--from`,
  `--channel stable|rc`, `--yes`, `--dry-run`, `--no-system` and `--uninstall`; other options, and everything after
  `--`, go to `ccrc setup`. Environment `CCRC_REPO_URL`, `CCRC_DATA_DIR`, `CCRC_STATE_DIR`, `CCRC_NODE` and
  `CCRC_NODE_DIST`. It reuses the Node.js an existing install recorded, and logs to `<stateDir>/install.log`.
- `ccrc setup [--yes] [--dry-run] [--only ids] [--skip ids] [--no-system] [--no-vscode] [--no-serve] [--https-port N]`:
  checks each part (Claude Code, Tailscale install, login and operator, MagicDNS and HTTPS, the allowed phone, the ccrc
  login, settings, the service, `tailscale serve`, the VS Code wrapper setting, the phone, the compatibility check) and
  does only what is missing; running it again finishes or repairs. It asks how broker sessions sign in, and changes
  VS Code's `settings.json` in place, keeping comments and layout, after a backup. It keeps settings already in
  config.json (an empty `roots` list too), signs in to Tailscale with a bare `tailscale up` so the machine's other
  Tailscale settings stay, and asks before turning on linger. With `--yes`, steps that use sudo run without asking.
- `ccrc uninstall [--purge] [--yes] [--dry-run]`: removes VS Code's wrapper setting first, then the service,
  `tailscale serve` and the installed versions; `--purge` also removes settings and state, and keeps the copy of VS
  Code's settings next to `settings.json`. `<dataDir>/node` stays while a development checkout the service or VS Code
  runs still needs it.
- `ccrc update [--check] [--to <version>] [--channel stable|rc] [--yes] [--from <repo>[@<ref>]]`: builds a release
  beside the running one, shows its changes, backs up and migrates config and state, switches the `current` link,
  restarts the service and checks `/api/ping`, going back on its own when the new version does not answer (exit code 3;
  4 when the old version cannot be confirmed either). A failed update puts config and state back exactly as they were.
  Ctrl-C is held until a switch is confirmed or undone.
- `ccrc rollback`: returns to the version before the last update and restores the config and state files that update's
  migration reported changing (`ccrc migrate --json`). Exits with code 4 when the service cannot be restarted.
- `ccrc update`, `ccrc rollback`, setup's service step and `ccrc uninstall` refuse to run inside `ccrc.service` (a
  session the broker started, such as one asked from the phone), whose restart would stop them halfway.
- Update and rollback keep their three newest backups and those of the last three history entries, and remove older
  ones.
- `<dataDir>/history.json`, a record of each update and rollback with its backup folder.
- Optional tag signature checks: when an install has `.ccrc-allowed-signers`, `ccrc update` requires
  `git verify-tag` (SSH signatures) to pass.
- A new-release check in the broker, a minute after start and then daily (`git ls-remote` with a time limit), stored in
  `<stateDir>/update-check.json`, with the config keys `updateCheck`, `updateChannel`, `updateRepo` and `updateNotify`.
  An install sends one push notification per new release to subscribed phones.
- The settings status page and `/api/health` show the ccrc version, whether it is an install or a development checkout,
  the newest release with a link to its changes, and when it was last checked.
- `brokerSessions` setting (`off`, `apiKey`, `subscription`) decides whether and how sessions ccrc starts itself through
  the Agent SDK sign in. New installs default to `off`.
- With `apiKey`, broker sessions get the key stored by `ccrc config set-api-key` (`<configDir>/anthropic-api-key`,
  0600), and nothing else sees it.
- When broker sessions are off or have no key, the phone greys the new-session button, shows the reason and how to turn
  them on, and hides the start and fork actions; the status page shows the mode read-only. Storing a key while the
  broker runs tells an open phone right away.
- `ccrc config path | get [key] | set <key> <value> | set-api-key` to read and change config.json from the terminal.
- `ccrc update --from` records where the install looked for releases before (`updateSource` in the install info), so
  trying local work does not move the new-release check off GitHub.
- `ccrc version` (and `--version`): the installed version, `git describe` for a development checkout, else
  package.json's.
- `GET /api/ping` answers `{ ok, version }` without a login, to this machine always and to allowed devices.
- config.json is checked on load: a key of the wrong type stops the broker with the key and what it takes, unknown keys
  are warned about, and broken JSON is reported with its line and column.
- A running broker takes in changes to `allowedDevices`, `allowLocal`, `roots`, `brokerSessions`, `leaseIdleMinutes`,
  `sessionIdleMinutes` and the update keys without a restart, and logs that `host`, `port` and `claudePath` need one.
- config.json has a `schemaVersion`. `ccrc serve` and `ccrc migrate` bring older files up to date after copying them to
  `<stateDir>/backup/`; a file from a newer ccrc is refused with a hint to update or roll back.
- `CCRC_VSCODE_EXTENSIONS_DIR` sets the VS Code extensions folder.
- README for public use, this changelog, a license (MIT) and a security policy.

### Changed

- `ccrc status` also shows the version, the newest release the broker has seen, and the `brokerSessions` mode.
- `deploy/install-service.sh` runs setup's service step: the unit runs `<dataDir>/current/bin/ccrc serve` for an
  install, records `CCRC_NODE`, and checks `/api/ping`; a replaced unit is copied to `<stateDir>/backup/`, and its
  `Environment` lines that setup does not write are carried over. Linger is optional and left as it is with `--yes`.
  It changes only the service, not VS Code's setting.
- package.json carries the version.
- New dependency: `jsonc-parser`.

### Fixed

- Claude Code's folder follows `CLAUDE_CONFIG_DIR` everywhere, not only for its settings file.
- The VS Code wrapper finds an installed Node.js when VS Code was started from a desktop whose `PATH` has none, instead
  of quietly running Claude Code without ccrc.

### Security

- `install.sh`, `ccrc setup` and `ccrc uninstall` refuse to run as root.
- `ccrc uninstall` never touches `/`, your home folder, `~/.config`, `~/.local`, `~/.local/share`, `~/.local/state`,
  `~/.cache` (or the `XDG_*` folders) or a folder holding one, and removes a folder whole only when it is named `ccrc`;
  elsewhere it removes only what ccrc makes.
- Copies of Claude Code's settings that the phone's settings editor keeps (`settings.json.ccrc-<time>.bak`) are secret
  files to the file viewer, attachments and `@` suggestions, as `settings.json` is.
- `install.sh` keeps its log private (state folder 0700, `install.log` 0600) and keeps Node.js downloads from an https
  source on https.
- The API key never reaches logs, the audit log, the screen or API answers; in `apiKey` mode an inherited
  `CLAUDE_CODE_OAUTH_TOKEN` is removed from broker sessions' environment.
- The new-release check runs git without password prompts or credential helpers, and masks a user name or token in a
  repository URL in errors shown on the status page.

### Upgrading from 0.6

- A development checkout must find Node.js 22.18+ **before you update it** (`git pull` or `git merge`), not only before
  restarting the service: VS Code runs the checkout's `bin/ccrc-wrapper` directly, so from the moment the new code is
  in place, new Claude tabs run without ccrc when it finds no Node.js, and the service fails to start at its next
  restart. VS Code started from a desktop and the service often have no Node.js on `PATH`. Make the link first, then
  update, then check that `ccrc` finds Node.js without `PATH`:

  ```bash
  mkdir -p ~/.local/share/ccrc && ln -s /path/to/node-v22 ~/.local/share/ccrc/node
  ~/.local/share/ccrc/node/bin/node --version      # v22.18 or newer
  git pull                                         # or git merge
  env -i HOME=$HOME PATH=/usr/bin:/bin bin/ccrc version
  ```

  The link serves both `ccrc` and the wrapper. `deploy/install-service.sh` (run from a shell that finds Node.js 22.18+)
  writes that Node into the service unit as `CCRC_NODE`, which only the service reads; without the link, the wrapper
  needs `CCRC_NODE` in `claudeCode.environmentVariables` instead.
- 0.6 has no `ccrc update`. Either update the checkout (`git pull`, `npm ci`, `npm run build`, then
  `systemctl --user restart ccrc.service`), or move to an install with `install.sh`, which keeps your settings, login
  and notification subscriptions and points the service and VS Code at the install.
- On its first start, 0.7 moves `config.json` to `schemaVersion: 1` and adds `"brokerSessions": "subscription"`, so
  broker sessions keep working as before. The earlier file is kept in `<stateDir>/backup/migrate-0-1-<time>/`. To turn
  broker sessions off or move them to an API key: `ccrc config set brokerSessions off` (or `apiKey`, after
  `ccrc config set-api-key`).
- Check that each name in `allowedDevices` is the first label of the device's MagicDNS name (`tailscale status`).
- Reload VS Code windows so open tabs use the new wrapper, and fully close and reopen the phone's home screen app.

### Tested with

- Claude Code VS Code extension and CLI 2.1.301, Claude Agent SDK 0.3.296
- Node.js 22.18 or newer; Ubuntu 24.04 with systemd 255; Tailscale 1.104.1
- iOS 16.4 or later (home screen app, for notifications)

## [0.6.0] - 2026-10-16

### Added

- Rename sessions (also seen by VS Code and `claude --resume`) and archive them within ccrc.
- Fork a session from the menu or from any message into a new broker session that can run in the background;
  `/fork` and `/branch` open the fork sheet.
- Rewind the conversation as Claude Code does: conversation and code, conversation only, or code only. Broker sessions
  rewind in place; VS Code sessions continue in a fork from that point.
- Start a new session in a new git worktree, and clean worktrees up from the session menu or when archiving.
- Fast mode and Thinking switches for the current session, with markers on the composer.
- Claude can send files to the phone (`SendUserFile`, Claude Code 2.1.300 or later), opened by reference, with secret
  files blocked and a 50 MB limit. `CCRC_SEND_FILES=0` turns it off.
- Agent map: read a subagent's transcript, and the output of shell and monitor tasks.
- Turn-done notifications in three choices (sessions driven from the phone, all sessions, off), an app icon badge, and
  separate wording and urgency for errors, usage limits and Claude Code exiting unexpectedly. Turn-done notifications
  also survive a broker restart.
- Prompts that only VS Code can answer are marked as such in notifications.

### Changed

- `claudePath` defaults to `"vscode"`: broker sessions use the CLI bundled in the newest VS Code extension.
- Composer chips fit on one line when they can, two otherwise; the session menu puts the four frequent actions first.
- Web Push reuses its VAPID signature for six hours and retries once with a new one on 401 or 403.

## [0.5.0] - 2026-10-15

### Added

- Session search by title and message text, jumping to the message found.
- Output style per session, from the session menu.
- MCP input requests (elicitation) answered on the phone, for broker sessions and for VS Code sessions while the
  phone is reachable.
- Model, effort, ultracode and permission mode can be chosen for an inactive session, and applied when ccrc starts it;
  a "start now" button starts it without a message.
- A context ring next to the model chip, opening Context, plan usage and Compact.
- Dedicated views for AskUserQuestion, plan approval and 19 other tools; a raw view for the rest.
- Queued messages show at the bottom until Claude Code takes them, can be taken back, and stay in step with VS Code.
- Photo thumbnails with a full-screen viewer, a jump-to-bottom button, and timestamps under Claude's replies with date
  separators.
- A new-session screen with the full composer (`@`, `/`, attachments, chips).
- Agent map: subagents, workflows and background tasks of a session.
- Agent reports and messages from other sessions as collapsed cards; `!` commands as shell cards.
- Landscape layout, with notch and home indicator areas kept clear.

### Changed

- Commands that open a window in Claude Code (`/context`, `/usage`, `/mcp`, `/model`, `/config` and others) open a
  sheet on the phone and are not sent into the conversation.
- The attachment button opens the iOS picker in one tap.
- Send and stop are one button; the effort chip shows the value only.
- Broker sessions name their own entrypoint, so VS Code lists them; transcripts written by earlier versions are
  rewritten after a backup.
- Secret file names are left out of `@` suggestions.

## [0.4.0] - 2026-10-14

### Added

- Model, effort and ultracode follow what Claude Code reports, also when changed in VS Code; an ultracode switch in
  the effort sheet.
- Cards for command results: `/usage` with a bar per limit, `/context` with its breakdown, others as Markdown; the
  `/` palette opens sheets for `/context`, `/usage`, `/cost`, `/stats`, `/mcp` and `/model`.
- File link viewer: links in replies open files within the session's folders, with line anchors, rendered Markdown,
  highlighted code, images, PDFs, JSON and CSV tables. Secret files are blocked, and each read is in the audit log.

### Changed

- Settings are grouped into pages; chip and menu names follow VS Code's.
- The wrapper accepts only `effortLevel` and `ultracode` in remote flag settings.

## [0.3.0] - 2026-10-14

### Added

- Attachments (photos resized for upload, PDFs, text files), `@` file mentions and `/` commands in the composer.
- Edit and Write diffs, subagent activity and a to-do bar in the conversation.
- Session menu: changes with line comments, running tasks with stop, context breakdown, MCP servers (status, on and
  off, reconnect), and rewinding files to a message.
- Web Push notifications for prompts waiting for an answer and for turns sent from the phone that finished.
- Settings: edit Claude Code's settings (allowed keys only, with backups), a compatibility check whenever the VS Code
  extension changes, the audit log, and Enter to send.
- The wrapper resumes a turn cut off by a VS Code window reload, and starts new tabs in the permission mode VS Code
  remembered.

### Security

- Plan approval accepts only its four decisions, and the wrapper refuses any remote answer that would switch to
  `bypassPermissions`.
- `@` suggestions use git's file list only when the git worktree holds the session folder.

## [0.2.0] - 2026-10-14

### Added

- VS Code wrapper (`bin/ccrc-wrapper`, for `claudeCode.claudeProcessWrapper`): sessions open in VS Code can be driven
  from the phone (live view, messages, stop, model, mode, effort, context usage).
- Permission prompts show in VS Code and on the phone; the first answer counts.
- A session the broker runs is handed over when VS Code opens it; a session another process holds opens as a fork.
- VS Code keeps working while the broker is down, and the wrapper reconnects when it returns.
- The wrapper and the broker meet on a private socket in `$XDG_RUNTIME_DIR/ccrc/`, never in `/tmp`.

## [0.1.0] - 2026-10-13

### Added

- Broker on `127.0.0.1:8737`, run as a systemd user service, and a phone web app served through `tailscale serve`.
- Every Claude Code session on the machine, by folder, with its state (running in ccrc, open in VS Code or a terminal,
  inactive).
- Inactive sessions resume when you send a message; new sessions start in folders that have sessions or in `roots`.
- Conversation view with live streaming, tool cards and thinking; cards for permission prompts, questions and plan
  approval; model, permission mode and effort; stop; input queued while Claude works.
- Sessions open in VS Code are shown live, read-only.
- Login with an ID and an Argon2id-hashed password, lockout after repeated failures, one remote login at a time,
  logout after 12 hours idle.
- Only allowed tailnet devices get in; Origin checks, strict cookies and a Content Security Policy;
  `bypassPermissions` cannot be chosen remotely.
- Idle broker session processes close after 15 minutes; an audit log without message contents; light and dark themes.
- `ccrc serve | passwd | status | logout` and `deploy/install-service.sh`.

[Unreleased]: https://github.com/rjs0429/ccrc/compare/v0.11.10...HEAD
[0.11.10]: https://github.com/rjs0429/ccrc/compare/v0.11.9...v0.11.10
[0.11.9]: https://github.com/rjs0429/ccrc/compare/v0.11.8...v0.11.9
[0.11.8]: https://github.com/rjs0429/ccrc/compare/v0.11.7...v0.11.8
[0.11.7]: https://github.com/rjs0429/ccrc/compare/v0.11.6...v0.11.7
[0.11.6]: https://github.com/rjs0429/ccrc/compare/v0.11.5...v0.11.6
[0.11.5]: https://github.com/rjs0429/ccrc/compare/v0.11.4...v0.11.5
[0.11.4]: https://github.com/rjs0429/ccrc/compare/v0.11.3...v0.11.4
[0.11.3]: https://github.com/rjs0429/ccrc/compare/v0.11.2...v0.11.3
[0.11.2]: https://github.com/rjs0429/ccrc/compare/v0.11.1...v0.11.2
[0.11.1]: https://github.com/rjs0429/ccrc/compare/v0.11.0...v0.11.1
[0.11.0]: https://github.com/rjs0429/ccrc/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/rjs0429/ccrc/compare/v0.9.1...v0.10.0
[0.9.1]: https://github.com/rjs0429/ccrc/compare/v0.9.0...v0.9.1
[0.9.0]: https://github.com/rjs0429/ccrc/compare/v0.8.6...v0.9.0
[0.8.6]: https://github.com/rjs0429/ccrc/compare/v0.8.5...v0.8.6
[0.8.5]: https://github.com/rjs0429/ccrc/compare/v0.8.4...v0.8.5
[0.8.4]: https://github.com/rjs0429/ccrc/compare/v0.8.3...v0.8.4
[0.8.3]: https://github.com/rjs0429/ccrc/compare/v0.8.2...v0.8.3
[0.8.2]: https://github.com/rjs0429/ccrc/compare/v0.8.1...v0.8.2
[0.8.1]: https://github.com/rjs0429/ccrc/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/rjs0429/ccrc/compare/v0.7.3...v0.8.0
[0.7.3]: https://github.com/rjs0429/ccrc/compare/v0.7.2...v0.7.3
[0.7.2]: https://github.com/rjs0429/ccrc/compare/v0.7.1...v0.7.2
[0.7.1]: https://github.com/rjs0429/ccrc/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/rjs0429/ccrc/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/rjs0429/ccrc/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/rjs0429/ccrc/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/rjs0429/ccrc/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/rjs0429/ccrc/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/rjs0429/ccrc/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/rjs0429/ccrc/releases/tag/v0.1.0
