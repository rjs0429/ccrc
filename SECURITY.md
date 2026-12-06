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
`ccrc uninstall`. For example: getting past the device allowlist, the login or its passkey confirmation, reading files
outside a session's folders and `fileRoots` or secret files, an HTML page in the file viewer reaching the app's cookie,
storage or API, reading outside its own folder (or beyond itself when that folder is or holds the home folder, or is,
lies in or holds Claude Code's folder or one of ccrc's) or opening a window, switching a session to
`bypassPermissions` remotely, or another local user reaching the wrapper socket. A page sending out what it can read in its own folder
(through WebRTC, or a web link it fills in that you tap) is a known limit, described under "HTML pages" in the README.

Temporary sessions are in scope too: a temporary session reading or writing outside its working folders and the
folders given to it, reading a blocked file, your sign-in or your Claude Code folder, changing a tried-out folder other
than through an apply you made, an apply or copy-out writing outside the folder it names or through a link, or what it
leaves on the machine beyond what is listed below. What stays and what it does not prevent (also in the README):

- Conversations go to Anthropic's servers as in any session. A temporary session is about leaving nothing on this
  computer.
- The `usage-cache.json` (usage figures) of the shared sign-in folder is updated.
- The broker's log keeps only the session id, its start and end, and that files were copied out or applied; never
  contents, titles or paths.
- Memory (tmpfs) can go to swap when RAM runs short.
- With the internet allowed, commands can send things out.
- What you paste or attach goes into the conversation.

Claude Code's own sandbox and read and write rules, which temporary sessions rely on, are Anthropic's: a way around them
that ccrc does not cause goes to Anthropic.

Out of scope: Claude Code, the Claude Agent SDK and the VS Code extension (report those to Anthropic, see
<https://code.claude.com/docs/en/legal-and-compliance>), Tailscale, and attacks that need someone who is already
signed in to your machine as you.
