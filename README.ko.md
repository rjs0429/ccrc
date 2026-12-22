# ccrc

[English](README.md) | 한국어

VS Code 에서 돌고 있는 Claude Code 세션을 휴대폰에서 다룬다. 제삼자 중계 서버는 거치지 않는다.

ccrc 는 내 리눅스 컴퓨터에서 작은 브로커를 돌리고, 휴대폰 웹 앱을 내 [Tailscale](https://tailscale.com) 네트워크(tailnet)에 연다. 휴대폰에서는 이 컴퓨터의 모든 Claude Code 세션을 폴더별로 본다. 턴이 도는 모습을 따라 보고, 메시지와 첨부를 보내고, 권한 요청·질문·계획 승인에 답하고, 모델·권한 모드·Effort 를 바꾼다. VS Code 에서 연 세션은 작은 래퍼를 거쳐 다룬다. VS Code 의 Claude Code 확장이 CLI 를 이 래퍼로 띄운다. 쉬고 있는 세션을 다시 잇거나 새 세션을 시작하는 일은 브로커가 직접 한다.

- **개인용 도구.** 각자 자기 컴퓨터에 ccrc 를 설치하고 자기 Claude Code 로그인으로 쓴다. ccrc 서버는 없다. 휴대폰은 tailnet 을 거쳐 내 컴퓨터와 바로 통신하고, 대화 기록은 컴퓨터에 남는다(휴대폰은 컴퓨터가 꺼져 있을 때 읽을 수 있도록 마지막으로 보여 준 대화들의 끝부분만 둔다. [보안 모델](#보안-모델) 참고). Claude Code 자체는 늘 하던 대로 Anthropic API 와 통신한다.
- **Anthropic 제품이 아니다.** ccrc 는 Anthropic 이 만들거나 보증하거나 지원하는 것이 아니다. Claude Code 를 포함하거나 고치지 않는다([라이선스와 Anthropic 약관](#라이선스와-anthropic-약관) 참고).
- **한국어 또는 영어 화면.** 휴대폰 앱은 휴대폰의 첫 번째 언어가 한국어면 한국어로, 아니면 영어로 보인다(자동). 앱 설정에서 한국어나 English 를 고르면 그것을 따른다. 명령줄은 영어이고, 문서는 영어와 한국어로 있다.

### 확인한 환경

| 구성 요소 | 버전 |
|---|---|
| Claude Code VS Code 확장과 CLI | 2.1.337 (Claude 가 휴대폰으로 보내는 파일은 2.1.300 이상) |
| Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`) | 0.3.337 |
| Node.js | 22.18 이상 |
| OS | systemd 가 있는 리눅스(Ubuntu 24.04, systemd 255), x86_64 또는 aarch64 |
| Tailscale | 1.104.1 |
| 휴대폰 | iOS 16.4 이상, Safari, 홈 화면에 추가(알림에 필요) |

`ccrc setup` 과 설정 화면(상태와 점검)은 설치된 확장과 호환되는지 점검한다. 더 새 Claude Code 도 대개 동작하고, 동작하지 않으면 점검이 알려 준다.

### 휴대폰이 띄우는 세션의 로그인 방식 (`brokerSessions`)

세션은 두 가지다.

- **VS Code 세션**은 VS Code 확장이 띄우는 Claude Code 다. 로그인은 Claude Code 를 설정한 방식 그대로다. ccrc 는 중계만 한다. 늘 동작한다.
- **브로커 세션**은 ccrc 가 Claude Agent SDK 로 직접 띄우는 세션이다. 휴대폰에서 연 새 세션, 쉬던 세션 다시 잇기, 갈래, 새 worktree 세션이 여기에 든다. 휴대폰 화면에서는 "원격 세션"이라고 부른다.

Anthropic 의 [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) 페이지는 Agent SDK 로 만든 제품의 개발자에게 API 키 인증을 쓰라고 하고, 사용자를 대신해 Free·Pro·Max 요금제 자격 증명으로 요청을 보내는 것을 허용하지 않는다. 고치지 않은 Claude Code 에 자기 구독으로 로그인하는 것은 막지 않는다. 그래서 ccrc 는 브로커 세션을 `brokerSessions` 설정으로 사용자에게 맡긴다.

| 값 | 브로커 세션 |
|---|---|
| `off` (새 설치의 기본값) | 띄우지 않는다. 휴대폰은 VS Code 세션을 그대로 보고 다루며, 지난 세션도 읽는다. |
| `apiKey` | `ccrc config set-api-key` 로 저장한 Anthropic API 키로 로그인한다. 사용료는 그 키로 청구된다. |
| `subscription` | 이 컴퓨터의 Claude Code 로그인을 쓴다. ccrc 0.6 이하가 이렇게 했다. |

Anthropic 약관을 읽고 내 쓰임에 맞는 것을 고른다. ccrc 가 대신 정하지 않으며, 이 글은 법률 조언이 아니다. 언제든 `ccrc config set brokerSessions <value>` 로 바꿀 수 있고, 돌고 있는 브로커가 바로 반영한다.

## 필요한 것

- systemd 사용자 세션이 있는 리눅스(데스크톱 로그인, 또는 systemd 컴퓨터에 SSH 로 접속), x86_64 또는 aarch64. macOS, WSL, VS Code Remote-SSH 는 지원하지 않는다.
- Anthropic 의 Claude Code 확장이 있는 VS Code, 또는 Claude Code CLI. 로그인돼 있어야 한다.
- Tailscale 계정. 설치 프로그램이 컴퓨터에 Tailscale 을 설치한다. tailnet 에서 MagicDNS 와 HTTPS 인증서를 켜야 한다(어디서 켜는지 setup 이 알려 준다).
- 휴대폰의 Tailscale 앱. 컴퓨터와 같은 Tailscale 계정으로 로그인한다. setup 은 그 계정의 휴대폰만 후보로 보여 준다(다른 기기는 이름으로 허용할 수 있다).
- Node.js 22.18 이상과 npm, git, curl, tar, xz, sha256sum, OpenSSH 의 `ssh-keygen`.
  - `ssh-keygen` 은 SSH 클라이언트에 들어 있다. Debian·Ubuntu 는 `openssh-client`, Fedora·RHEL·openSUSE 는 `openssh-clients`, Arch 는 `openssh` 패키지다. `ccrc update` 가 0.7.2 부터 릴리스 태그의 서명을 확인할 때 쓰며, OpenSSH 8.2 이상이어야 한다(RHEL 8 은 8.0). 없어도 ccrc 는 설치되고 돈다. `ccrc update` 만 멈춘다.
  - 설치 프로그램은 빠진 기본 도구를 설치할지 묻고, Node.js 가 없으면 Node.js 22(npm 포함)를 ccrc 폴더에 내려받는다. 배포판에 따라 npm 은 Node.js 와 다른 패키지다.
  - root 가 필요한 것은 기본 도구, Tailscale, 그리고 시스템이 요구할 때의 `loginctl enable-linger` 뿐이다.
- 임시 세션을 쓰려면(선택): Claude Code 명령 샌드박스가 쓰는 bubblewrap(`bwrap`)과 `socat`. bwrap 이 사용자 네임스페이스를 만들 수 있어야 한다(Ubuntu 24.04 이후처럼 AppArmor 가 막는 곳에서는 bubblewrap 패키지의 프로필이 허용한다). 폴더를 격리 수정하려면 사용자 네임스페이스 안의 overlay 와 util-linux `unshare` 2.38 이상도 필요하다. 앞의 것은 `ccrc setup` 의 `sandbox` 단계가 확인하고 설치법을 알려 주고, 폴더를 격리 수정할 수 있는지는 setup 의 `doctor` 단계와 휴대폰의 설정 > 상태와 점검이 알려 준다.

## 설치

평소 쓰는 사용자로 실행한다(root 나 sudo 로 실행하지 않는다).

```bash
curl -fsSL https://raw.githubusercontent.com/rjs0429/ccrc/main/install.sh | bash
```

실행하기 전에 스크립트를 읽어 보거나 버전을 고르려면 이렇게 한다.

```bash
curl -fsSLO https://raw.githubusercontent.com/rjs0429/ccrc/v0.7.0/install.sh
less install.sh
bash install.sh --version v0.7.0
```

`install.sh` 는 준비만 하고 나머지는 `ccrc setup` 에 넘긴다.

1. 플랫폼(리눅스, x86_64 또는 aarch64, systemd 사용자 세션)을 확인한다. root 로 실행하면 멈춘다.
2. 빠진 기본 도구(git, curl, tar, xz, sha256sum, ssh-keygen)를 apt, dnf, pacman, zypper 로 설치한다. sudo 를 쓰므로 이유를 말하고 먼저 묻는다. `--yes` 를 줘도 묻는다([sudo](#sudo) 참고). `ssh-keygen` 만 빠졌고 끝내 설치되지 않으면(sudo 를 허락하지 않음, `--no-system`, 패키지 관리자 없음, 설치 실패) 경고하고 설치를 계속한다. 설치에는 쓰지 않기 때문이다. 대신 `ccrc update` 는 `ssh-keygen` 이 설치될 때까지 서명 확인에서 이유를 말하고 멈춘다.
3. Node.js 22.18 이상을 찾는다(`CCRC_NODE`, ccrc 폴더의 Node, 이전 설치가 기록한 Node, `PATH` 순서). 없으면 nodejs.org 에서 최신 Node.js 22 를 내려받아 그곳의 `SHASUMS256.txt` 로 확인하고, `~/.local/share/ccrc/node-v22.x.y-linux-<arch>` 에 풀어 `~/.local/share/ccrc/node` 로 링크한다. 체크섬은 망가지거나 잘린 내려받기를 잡아낸다. 파일이 Node.js 의 것인지는 출처와의 HTTPS 연결에 기댄다(`SHASUMS256.txt` 의 서명은 확인하지 않는다).
4. 릴리스를 `~/.local/share/ccrc/versions/<version>` 에 clone 하고 거기서 `npm ci` 와 `npm run build` 를 돌린다. 설치 내용을 `.ccrc-install.json` 에 기록하고 `~/.local/share/ccrc/current` 와 `~/.local/bin/ccrc` 를 링크한다. 여기서는 태그 서명을 확인하지 않는다(손으로 확인하려면 [릴리스 확인하기](#릴리스-확인하기) 참고). `ccrc update` 는 올라가는 태그마다 서명을 확인하고, 그 버전이 이미 `versions/` 에 있어도 확인한다.
5. `ccrc setup` 을 돌린다. `curl | bash` 로 실행하면 질문은 터미널(`/dev/tty`)에서 읽는다.

기록은 `~/.local/state/ccrc/install.log` 에 남는다. 단계가 실패하면 안내대로 고치고 스크립트를 다시 돌린다. 끝난 단계는 그대로 둔다. 이미 설치된 곳에서 다시 돌리면 설치된 버전을 그대로 두고(버전을 바꾸려면 `ccrc update`) setup 만 다시 돌린다.

| `install.sh` 옵션 | 뜻 |
|---|---|
| `--version <tag>` | 최신 릴리스 대신 이 릴리스를 설치한다(`0.7.0` 과 `v0.7.0` 모두 태그 `v0.7.0` 을 가리킨다) |
| `--channel stable\|rc` | `rc` 면 최신 릴리스를 찾을 때 릴리스 후보도 센다 |
| `--yes` | sudo 를 쓸지 묻는 질문 말고는 모든 질문에 기본 답을 고른다. 사용자가 해야 하는 단계는 그래도 기다린다. 단 `devices` 는 휴대폰이 정확히 하나일 때만 그것을 추가하고, 휴대폰을 기다리지 않는다 |
| `--allow-sudo` | 터미널이 없을 때 sudo 가 필요한 단계를 돌게 한다. 이때 sudo 는 비밀번호를 묻지 않고 동작해야 한다. 터미널이 있으면 그래도 하나하나 묻는다. `ccrc setup` 에도 넘긴다 |
| `--dry-run` | 무엇을 할지 보여 주기만 하고 아무것도 바꾸지 않는다. 설치된 것이 있으면 setup 부분도 보여 준다 |
| `--no-system` | sudo 를 쓰거나 시스템을 바꾸지 않는다(시험용) |
| `--uninstall` | 설치된 ccrc 의 `ccrc uninstall` 을 돌린다 |
| `--ref <git ref>`, `--from <path>` | 브랜치나 커밋, 또는 로컬 저장소에서 설치한다(시험용) |
| 그 밖의 옵션과 `--` 뒤의 모든 것 | `ccrc setup` 에 넘긴다. 예: `bash install.sh -- --https-port 8444 --no-vscode` |

`install.sh` 가 읽는 환경 변수는 `CCRC_REPO_URL`(설치할 저장소), `CCRC_DATA_DIR`, `CCRC_STATE_DIR`, `CCRC_NODE`(찾는 대신 쓸 Node.js 22.18 이상), `CCRC_NODE_DIST`(Node.js 를 내려받을 곳, 미러용)다.

### `ccrc setup` 이 하는 일

setup 은 단계마다 확인하고 빠진 것만 한다. 그래서 다시 돌리면 설치를 마저 끝내거나 고친다. 사용자가 해야 하는 단계는 할 일을 보여 주고 끝날 때까지 기다린다(`--yes` 면 `devices` 는 기다리지 않는다. 그 행 참고). VS Code 설정을 바꾸는 것은 맨 먼저 묻는다. `--yes` 는 이 질문과 다른 질문에 기본 답을 고른다. sudo 가 필요한 단계는 따로 묻는다([sudo](#sudo) 참고).

| 단계 id | 확인하고 하는 일 |
|---|---|
| `ssh-keygen` | OpenSSH 의 `ssh-keygen` 이 `PATH` 에 있고 OpenSSH 8.2 이상인지 본다. `ccrc update` 가 릴리스 서명을 확인할 때 필요하다. git 이 `ssh-keygen` 에 묻는 것을 setup 도 똑같이 묻고, `-Y find-principals` 가 없으면 더 옛 버전으로 본다. 없거나 옛 버전이면 업데이트가 그 확인에서 멈춘다고 경고하고 고치는 법을 보여 준다: 찾은 패키지 관리자로 설치하는 명령, 또는 더 새 OpenSSH. 아무것도 설치하지 않고(sudo 없음) 다음 단계로 넘어간다. ccrc 를 체크아웃에서 돌리면 건너뛴다 |
| `claude` | Claude Code 확장이나 CLI 가 설치되고 로그인돼 있는지 본다(`claude auth status`). 아니면 `code --install-extension` 으로 확장을 설치할지 묻거나 방법을 보여 주고, 로그인을 기다린다 |
| `tailscale-install` | Tailscale 이 설치되고 돌고 있는지 본다. 아니면 Tailscale 설치 스크립트를 돌린다(sudo) |
| `tailscale-login` | 이 컴퓨터가 로그인돼 있는지 본다. 아니면 옵션 없이 `sudo tailscale up` 을 돌린다. 그래서 컴퓨터에 있던 Tailscale 설정이 그대로 남는다. 보여 주는 로그인 링크를 사용자가 여는 동안 기다린다 |
| `tailscale-operator` | `tailscale serve` 가 sudo 없이 되는지 본다. 아니면 `sudo tailscale set --operator=$USER` |
| `https` | MagicDNS 와 HTTPS 인증서가 켜져 있는지 본다. 아니면 그것을 켜는 Tailscale 관리 페이지를 보여 주고 기다린다. 켜면 컴퓨터 이름이 공개 인증서 로그에 남는다 |
| `devices` | 이 컴퓨터가 속한 Tailscale 사용자(`tailscale status --json` 의 `UserID`)의 iOS·Android 기기를 `allowedDevices` 후보로 보여 준다. tailnet 의 다른 사용자 휴대폰은 보여 주지 않는다. `--yes` 면 내 휴대폰이 정확히 하나일 때만 그것을 추가하고, 아니면 아무것도 추가하지 않고 내 휴대폰을 추가하는 법을 알려 준다. 태그가 붙은 컴퓨터나 사용자를 알려 주지 않는 Tailscale 에서는 후보가 없다. 이때는 `ccrc config set allowedDevices '["phone"]'` 처럼 이름을 적는다. config.json 에 이미 목록이 있으면 그대로 둔다 |
| `account` | ccrc 로그인 ID 와 비밀번호를 정한다(`ccrc passwd`) |
| `config` | 새 세션을 시작할 수 있는 폴더를 묻고(기본은 홈. `none` 이면 이미 세션이 있는 폴더만), `claudePath` 를 정하고, 브로커 세션의 로그인 방식을 묻는다(`off`, 키를 가려서 입력하는 `apiKey`, `subscription`). config.json 에 이미 있는 설정은 그대로 둔다. 빈 `roots` 목록도 그대로 둔다 |
| `service` | `~/.config/systemd/user/ccrc.service` 를 쓰고(찾은 Node 로 `<dataDir>/current/bin/ccrc serve` 를 돌린다. `OOMPolicy=continue` 라서 브로커 세션의 프로세스 하나가 메모리가 모자라 끝나도 그것만 끝난다), 켜서 시작한 뒤 `/api/ping` 을 확인한다. 바꾸는 유닛은 먼저 백업하고, setup 이 직접 쓰지 않는 `Environment` 줄(프록시 등)은 그대로 둔다. linger 는 선택이다. 꺼져 있으면 로그아웃한 동안에도 브로커가 돌도록 켤지 묻는다(`--yes` 면 꺼 둔다). 브로커 세션 안에서는 돌지 않는다([업데이트와 되돌리기](#업데이트와-되돌리기) 참고) |
| `serve` | `tailscale serve --bg --https=8443 http://127.0.0.1:8737` 을 걸고(다시 시작해도 남는다) 휴대폰에서 열 주소를 보여 준다 |
| `vscode` | 묻고, 백업한 뒤 VS Code 의 `settings.json` 에 `claudeCode.claudeProcessWrapper` 를 넣는다. 주석과 배치는 그대로 둔다 |
| `phone` | 주소(`qrencode` 가 있으면 터미널 QR 코드도)와 휴대폰에서 할 일을 보여 준다 |
| `sandbox` | 임시 세션에 필요한 bubblewrap 과 `socat` 이 `PATH` 에 있고 bwrap 이 샌드박스를 만들 수 있는지 본다. 아니면 설치하는 법을 보여 준다. 아무것도 설치하지 않고 다음 단계로 간다. Linux 가 아니면 건너뛴다 |
| `doctor` | 모델을 부르지 않고 VS Code 의 Claude Code 와 호환되는지 점검하고, 여기서 임시 세션을 시작하고 폴더를 격리 수정할 수 있는지 알려 준다 |

```
ccrc setup [--yes] [--allow-sudo] [--dry-run] [--only ids] [--skip ids] [--no-system] [--no-vscode] [--no-serve] [--https-port N]
```

`--only` 와 `--skip` 은 쉼표로 나눈 단계 id 를 받는다. `--no-system` 은 sudo 를 쓰거나 시스템을 바꾸는 단계(Tailscale, 서비스, `tailscale serve`)를 뺀다. `--allow-sudo` 는 터미널 없이도 sudo 가 필요한 단계를 돌게 한다([sudo](#sudo) 참고). `--https-port` 는 tailnet HTTPS 포트를 정한다(기본 8443).

`ccrc update` 가 부르는 `ccrc migrate` 는 0.5 전 브로커 세션이 `~/.claude/projects` 아래에 쓴 대화 기록의 `entrypoint` 필드를 고쳐 쓴다. 그래야 VS Code 가 그 세션을 목록에 보여 준다. 고치기 전에 파일마다 `~/.local/state/ccrc/backup/` 에 복사해 둔다. 다른 기록은 앞과 끝만 읽는다. 새로 설치했다면 고칠 것이 없다.

#### sudo

`install.sh` 와 `ccrc setup` 은 기본 도구, Tailscale(`tailscale-install`, `tailscale-login`, `tailscale-operator`), 그리고 시스템이 sudo 없이는 거부할 때의 `loginctl enable-linger` 에만 sudo 를 쓴다. sudo 동의는 `--yes` 로 대신하지 않는다.

- 터미널이 있으면 쓸 때마다 무엇을 왜 실행하는지 말하고 묻는다. `--allow-sudo` 가 있어도 같다.
- 터미널이 없으면(스크립트에서 돌릴 때 등) `--allow-sudo` 가 있을 때만 돌린다. 이때 sudo 는 비밀번호를 묻지 않고 동작해야 한다(예: `NOPASSWD` 규칙). 아니면 그 sudo 가 실패하고 단계도 실패한다. `--allow-sudo` 가 없으면 `install.sh` 는 기본 도구를 설치하기 전에 멈춘다. setup 은 그 단계를 "sudo consent needed" 로 남기고, 그 단계와 상관없는 단계를 계속한 뒤 마무리하는 법을 알려 준다: 터미널에서 `ccrc setup` 을 돌리거나, `--allow-sudo` 를 붙여 다시 돌린다.
- 0.7.1 전에는 setup 이 `--yes` 를 sudo 동의로 받았고 `--allow-sudo` 가 없었다. `install.sh` 가 그런 버전(`--version v0.7.0`)을 `--yes` 와 함께, `--allow-sudo` 없이 설치하면 그 setup 을 `--yes` 없이 돌린다. 그래서 질문마다 묻고, 터미널이 없으면 코드를 설치한 뒤 멈춘다.
- `--no-system` 은 이 단계들을 아예 뺀다. `deploy/install-service.sh`(`ccrc setup --only service --yes`)는 sudo 를 쓰지 않는다. `--yes` 이므로 linger 는 있는 그대로 둔다.

### 휴대폰에서

1. Tailscale 앱을 설치하고 컴퓨터와 같은 Tailscale 계정으로 로그인한다.
2. setup 이 보여 준 주소(`https://<machine>.<tailnet>.ts.net:8443`)를 Safari 로 열고 ccrc ID 와 비밀번호로 로그인한다.
3. 공유 > 홈 화면에 추가를 누른 뒤, 홈 화면의 ccrc 를 연다.
4. ccrc 의 설정 > 알림과 입력에서 "알림 켜기"를 누르고 "테스트 알림 보내기"로 확인한다(iOS 16.4 이상. iOS 는 홈 화면 앱에서만 웹 푸시를 허용한다).
5. 원하면 계정과 보안에서 패스키를 등록한다. 그러면 원격 로그인을 시작할 때와 `passkeyHours`(기본 18시간)마다 Face ID(또는 휴대폰 암호)로 확인한다. 다른 휴대폰이나 태블릿은 처음 로그인할 때 자기 패스키를 등록한다. [보안 모델](#보안-모델) 참고.

앱은 휴대폰 언어를 따른다. 휴대폰의 첫 번째 언어가 한국어면 한국어, 아니면 영어다. 설정 > 언어 / Language(영어 화면에서는 Settings > Language)에서 자동, 한국어, English 가운데 고를 수 있다. 고른 언어는 휴대폰에 저장되므로 로그인 화면도 따른다. 휴대폰으로 오는 알림, 휴대폰에서 내보낸 대화, 다른 곳에서 연 세션에 보내는 메시지의 보낸 이 이름도 같은 언어로 쓴다.

iOS 는 알림으로 앱을 열면서 알림이 가리키는 곳으로 가지 않을 때가 있다. 아직 답을 기다리는 요청의 알림(다른 곳에서 연 세션이 그쪽에서 아직 기다리는 알림도)이 온 지 2분 안에 앱이 앞으로 나왔는데 알림 탭이 앱에 닿지 않았다면, 앱이 스스로 그 요청으로 간다. 요청마다 한 번만 그렇게 하고, 새 세션 초안에서는 하지 않는다. 알림 탭이 앱에 닿으면 그 탭이 갈 곳을 정한다.

알림은 앱 아이콘이 그 세션을 아직 셀 때만 남는다. 턴 끝, Claude 가 보낸 알림, 보낸 파일, 복사본의 첫 메시지 알림은 세션을 읽을 때까지(휴대폰에서 열거나 VS Code 에서 그 세션에 메시지를 보낼 때까지), 요청 알림은 답할 때까지 남는다. 나머지 알림은 휴대폰이 닫는다. 앱이 앞으로 나올 때, 세션을 열 때, 목록이 바뀌었다고 들을 때, 다음 알림이 올 때 닫는다. 같은 세션의 같은 종류 알림은 새것이 옛것을 대신한다. 앱이 닫혀 있는 동안에는 휴대폰에 다른 신호가 가지 않는다. 그래서 VS Code 에서 읽은 세션도 그때까지 알림이 남고, 아이콘 숫자도 남는다. 설정의 "알림 끄기"와 로그아웃은 앱의 알림을 모두 닫는다. iOS 26.5 이상은 알림이 보인 지 30초 안에는 닫지 않는다. 그래서 앱이 앞에 있는 동안 30초가 지나면 다시 닫아 본다.

세션마다 알림을 끌 수 있다(목록에서 길게 누르거나, 대화의 ⋯ 메뉴 > 더 보기). 답을 기다리는 요청과 복사본의 첫 메시지는 계속 알린다. 폴더의 알림도 끌 수 있고(폴더 탭에서 길게 누름), 그 폴더의 세션은 앞으로 생길 것까지 같은 규칙을 따른다. 끈 세션과 폴더는 설정 > 알림과 입력에 모인다. 세션이나 폴더를 숨기면(목록이나 폴더 탭에서 길게 누름) 목록 맨 아래 "숨김"으로 옮겨 갈 뿐 알림은 그대로 온다.

ccrc 가 쥐지 않은 세션(터미널의 `claude`, 백그라운드 세션, 래퍼 없는 VS Code 탭)이 그쪽에서 답을 기다리면 알린다. Claude Code 는 무엇을 기다리는지(권한 요청, 질문, 그 밖의 요청)를 `sessions` 폴더에 그 세션마다 두는 파일에 적는다. 그쪽에서 연 메뉴(`/model` 같은)는 알리지 않는다. Claude Code 가 그 메뉴를 턴을 멈춘 확인 창(사용량 한도에서 고르는 창 같은)과 똑같이 적어서 둘 다 알리지 않는다. 휴대폰에서는 답할 수 없고, 알림이 어디서 답할지(터미널, 백그라운드 세션이면 `claude agents`, VS Code) 알려 준다. 터미널·VS Code 세션은 그 화면 앞에 있을 수 있으니 휴대폰의 "VS Code 세션 알림" 설정만큼 기다린 뒤, 백그라운드 세션은 바로 알린다. 알림을 끈 세션에도 알린다. 기다리는 동안 앱 아이콘 숫자에 센다. 이 필드는 Claude Code 문서에 없어서, 다르게 적는 판에서는 이 알림이 가지 않는다.

새 세션을 임시 세션으로 열 수 있다([보안 모델](#보안-모델) 참고). 새 세션 화면에서 "임시 세션"을 켜고 규칙을 고른다. "완전 격리"는 빈 폴더에서 시작해 끝내면 지운다. "기억 읽기 전용"은 내 지침과 고른 폴더를 읽고, 바뀔 수 있는 것은 복사본으로 읽는다. "격리 수정"은 폴더 하나를 세션만의 층에서 고치고 원래 폴더는 그대로 둔다. "직접 선택"은 읽을 곳과 격리 수정할 폴더, 기억, MCP, 명령의 인터넷, 삭제 시점, 저장 위치, 막을 경로나 이름을 정한다. "기억 읽기 전용"과 "격리 수정"은 다음 재부팅 때 지우고, "직접 선택"은 고른 때 지운다. 이 컴퓨터가 못 하는 것은 흐리게 까닭과 함께 보인다. "다음에도 이 설정 사용"은 규칙만 휴대폰에 남기고 대화는 남기지 않는다. 임시 세션은 홈 목록 맨 위에 따로 모이고 폴더, 검색, 보관, 숨김, 오프라인 사본 어디에도 들어가지 않는다. 대화 화면의 "임시" 표를 누르면 규칙(읽는 곳, 차단 대상, 사용 공간, 명령이 보는 도구 폴더)이 열리고, 규칙이 막은 도구 호출은 도구 아래에 그렇다고 적힌다. 명령이 내 네트워크의 호스트나 숫자로 쓴 주소에 접속하려 하면 경고와 함께 거부를 먼저 보인다. 종료는 대화의 ⋯ 메뉴, 규칙 시트, 목록에서 길게 누른 메뉴에 있다. 끝내면 지우는 세션은 폴더와 대화 기록째 지우고, 재부팅 때 지우는 세션은 멈추거나(메시지를 보내면 같은 규칙과 마지막 모델·모드·effort 로 이어 간다) 지금 지운다. "파일 꺼내기"는 먼저 세션을 멈추고, 임시 폴더의 파일을 새 세션을 시작하는 폴더나 파일 뷰어가 여는 폴더로 복사하거나 뷰어로 열어 내려받게 하고, 격리 수정한 폴더마다 바뀐 파일을 diff 와 함께 보여 주어 원본에 적용하거나 패치로 복사하게 한다. 그사이 원본에서 바뀐 파일은 덮어쓰기를 골라야 적용한다. 적용이 덮어쓴 파일은 편집기가 여는 글이면 그 파일의 기록에, 지운 파일은 휴지통에 남는다. 지운 세션은 휴대폰에도 아무것도 남지 않는다.

Claude 가 Claude Code 의 차트 도구(Easel)로 그린 차트는 대화에 그림으로 보인다. 선, 세로 막대, 가로 막대, 비율 막대, 작은 선 차트를 앱의 색으로 그린다. 시간에 따른 차트를 누르면 그 시점의 값이 보이고, 카드를 펼치면 호출과 결과 글이 보인다. Claude Code 는 그림을 자기 화면에만 주므로 ccrc 는 호출과 결과로 차트를 다시 그리고, 시간에 따른 차트는 둘이 맞을 때만 그린다. 읽지 못하는 자료(Prometheus 나 Grafana 의 답 같은)로 그린 것은 글로 보인다. 압축하기 전의 결과로 그린 시간에 따른 차트도 대화를 다시 열면 글로 보인다.

대화의 파일 단추(머리의 폴더)는 파일 탭을 연다. 세션의 폴더, `fileRoots` 가 더한 폴더, 지금 터미널을 열 수 있는 기기에서는 홈 폴더가 보이고([보안 모델](#보안-모델)의 "파일" 참고), 그 위에 거기서 연 파일이 모인다. 폴더는 폴더부터 보이고 git 표시(M 변경됨, A 추가됨, U git 추적 안 함)를 달며 `.gitignore` 가 빼는 것은 흐리게 보인다. 찾기 단추는 그 폴더 아래 파일을 이름이나 글 한 줄로 찾고, 찾은 것을 누르면 그 줄에서 열린다. 대화 속 파일·폴더 링크도 이 탭에서 열리고, 뒤로 단추와 쓸기는 한 쪽씩 돌아가 대화로 간다. 넓은 화면에서는 탭이 대화 옆에 머물고 연 파일마다 탭이 생긴다. 세션 목록에도 같은 탭이 있어 새 세션을 시작하는 폴더를 연다.

휴대폰이 쓸 수 있는 글 파일([보안 모델](#보안-모델)의 "파일 편집" 참고)은 머리에 편집 단추가 있다. 편집기는 처음 쓸 때 받아 오고, 파일의 언어에 맞게 색을 입히며, 휴대폰 키보드 위에 tab·화살표·기호 한 줄을, 머리 아래에 실행 취소와 다시 실행을 둔다. 편집기가 맞지 않는 키보드에서는 ⋯ 메뉴의 간단 편집(평범한 글 상자)으로 바꾼다. 저장은 파일이 편집기가 열었을 때 그대로일 때만 쓴다. 그사이 파일이 바뀌었으면 겹치지 않는 바뀜은 둘 다 유지하고 저장하고, 겹친 곳은 한 곳씩 내 것·컴퓨터 것·둘 다 가운데 고른다. 저장한 뒤에는 머리 아래 줄에서 그 저장을 되돌릴 수 있다. 파일을 연 동안 Claude 나 다른 무엇이 파일을 바꾸면 띠가 알리고 다시 불러오기를, 저장하지 않은 편집이 있으면 병합을 준다. 편집기를 떠나거나 탭을 바꾸거나 페이지를 새로 고쳐도 저장하지 않은 편집은 저장하거나 버릴 때까지 남고 파일에 점이 붙는다. 편집은 그 탭에 남는다. 새로 고침 뒤에는 마지막 여덟 파일의 편집만 남고, 앱을 닫으면 잃을 수 있다. 컴퓨터에서는 Ctrl+S(⌘S)로 저장한다.

탐색기의 새 항목 단추는 보고 있는 폴더에 빈 파일(편집기에서 열린다)이나 폴더를 만들고, 이미 있는 것을 덮어쓰지 않는다. 파일이나 폴더를 길게 누르면(컴퓨터에서는 오른쪽 클릭) 메뉴가 열린다. 같은 폴더 안에서 이름 변경, 삭제, 파일이면 기록, 경로 복사가 있다. 삭제는 파일은 바로, 폴더는 안에 든 것을 센 시트를 거쳐 ccrc 휴지통으로 옮기고, 이름을 바꿨을 때처럼 그 줄에 되돌리기가 붙는다. 폴더의 ⋯ 메뉴에 있는 휴지통은 이 탭이 지금 여는 곳에서 지운 것을 보이고, 7일 동안 하나씩 되살린다. 그사이 이름이 쓰였으면 `a (2).txt` 처럼 비어 있는 이름으로 되살린다. ccrc 가 파일을 쓸 때마다(저장, 저장 되돌리기, 합친 저장, 기록에서 되돌리기, 임시 세션의 적용) 그 전 내용이 남는다. 보기와 편집기의 ⋯ 메뉴에 있는 기록은 이 판들을 파일마다 20개, 30일까지 보이고, 판마다 무엇 앞이었는지와 지금과 몇 줄 다른지를 적는다. git 이 담는 파일이면 커밋한 판(HEAD)도 보인다. 판은 읽기 전용으로 열리고 이 판으로 되돌리기가 있다. 휴대폰이 바꿀 수 있는 곳은 [보안 모델](#보안-모델)의 "파일 관리"에 적었다.

대화의 도구에는 Git 탭이 있다. 폴더가 속한 git 저장소나 그 폴더 아래에서 찾은 저장소의 커밋 그래프를 읽기만 한다(바꾸는 일은 터미널에서 한다). 탭은 폴더 아래 4단계까지 서브모듈, 저장소 안의 저장소, linked worktree 를 찾는다(점 폴더, `node_modules`, 비밀 폴더, 링크, 마운트 지점에는 들어가지 않는다). 저장소가 둘 이상이면 그래프 위의 이름을 눌러 목록에서 고르고, 폴더가 어느 저장소에도 속하지 않으면 그 목록에서 시작한다. 고른 저장소는 세션마다 기억한다. 지역 브랜치, 모든 worktree 의 HEAD, 지역 브랜치마다의 upstream 을 보인 커밋의 태그와 함께 200개씩 보이고, "원격 브랜치"를 켜면 원격에만 있는 브랜치도 보이며, ↑·↓ 는 브랜치가 upstream 보다 앞서거나 뒤처진 커밋 수다. 커밋을 누르면 전체 메시지, 작성자, 전체 SHA(복사 단추), 부모 커밋, 이름표와 바뀐 파일(병합은 첫 부모와, 첫 커밋은 빈 저장소와 비교)이 열리고, 파일을 누르면 diff 가 열린다. 키·토큰 파일은 빼고, 세션 폴더 안 파일만 줄을 보여 준다. 맨 위의 "커밋하지 않은 변경 사항"은 그 저장소의 변경 사항 시트 "git 전체"를 연다. 둘 다 저장소 안에서 추적하는 파일이 없는 폴더 위에 붙인 네트워크·FUSE 마운트는 보지 않는다. 탭이 보일 때와 탭이 보이는 동안 턴이 끝날 때, 브랜치·태그·HEAD 가 움직였으면 그래프를 다시 읽는다. 아주 큰 저장소를 시간 안에 읽지 못하면 그 저장소에서 `git commit-graph write --reachable` 을 실행하라고 알린다.

Android 의 Chrome 도 같은 방식으로 될 것이지만 시험하지 않았다.

### VS Code

setup 은 VS Code 사용자 설정에 한 줄을 넣는다.

```json
"claudeCode.claudeProcessWrapper": "/home/user/.local/share/ccrc/current/bin/ccrc-wrapper"
```

그 뒤에 연 Claude Code 탭은 ccrc 를 거친다. 이미 열린 탭은 닫았다 다시 열 때까지(또는 창을 다시 불러올 때까지) ccrc 없이 돈다. 래퍼는 대화 프로세스만 중계한다. 그 밖의 것(설정 조회, `auth status`, worktree 정리)은 Claude Code 를 바로 돌린다. 브로커가 꺼져 있어도 VS Code 는 똑같이 동작하고, 브로커가 돌아오면 래퍼가 다시 연결한다.

- 권한 요청은 VS Code 와 휴대폰에 함께 뜬다. 먼저 한 답이 쓰인다.
- 브로커가 돌리는 세션을 VS Code 에서 열면 VS Code 로 넘어가고, 하던 턴은 거기서 이어 간다. 넘길 때 도구 호출을 도중에 끊지 않는다. 돌고 있는 호출은 끝나기를 15초까지 기다리고, 다음 호출은 VS Code 에서 시작한다. 휴대폰에서 기다리던 권한 요청은 VS Code 에서 다시 묻는다. Claude Code 가 아직 받아들이지 않은 휴대폰 메시지는 휴대폰 대화에 안 보낸 메시지로 남고, VS Code 가 세션을 받을 때까지 휴대폰에서는 더 보내지 않는다. VS Code 는 대화 아래 한 줄로 작업을 이어 간다고 알린다. 휴대폰 세션이 서브에이전트나 백그라운드 작업, 기다리는 동안 끝나지 않은 호출을 돌리는 동안에는 VS Code 가 대신 복사본으로 열고 그 까닭을 알린다. 옛 래퍼를 쓰는 탭은 예전처럼 10초 뒤 턴을 멈추고 넘겨받는다.
- VS Code 의 탭이나 창이 턴 도중에 닫혀도 턴은 이어 간다. 20초 안에 VS Code 가 그 세션을 다시 열면(창을 다시 불러올 때처럼) VS Code 에서, 아니면 브로커에서 이어 가고 휴대폰에 알린다("VS Code가 닫혀 하던 턴을 여기서 계속합니다"). 닫기 전에 멈춘 턴은 이어 가지 않는다. `continueAfterVscode: false`(휴대폰에서는 설정 > 알림과 입력 > VS Code)로 두면 창을 다시 불러올 때 VS Code 가 이어 가는 것만 남는다.
- 다른 VS Code 탭에서 쉬고 있는 세션은 새 탭으로 옮겨 간다. 그 탭의 Claude Code 는 탭을 닫을 때처럼 끝나고, 두 탭 모두 대화 아래 한 줄로 이를 알린다. 옛 탭에서 메시지를 보내면 세션이 다시 그쪽으로 옮겨 간다. 탭이 답하는 중이거나, 사용자를 기다리거나, 아직 받아들이지 않은 메시지가 있거나, 백그라운드 작업을 돌리거나, 그 탭에 예약된 작업(CronCreate, ScheduleWakeup)이 있는 동안에는 탭이 세션을 내주지 않는다.
- 다른 프로세스가 아직 쥐고 있는 세션(그런 탭, 터미널, 백그라운드 세션, ccrc 래퍼가 없거나 옛 래퍼인 탭)은 최대 9초 기다린 뒤 VS Code 에서 복사본으로 열린다. 두 프로세스가 한 대화 기록에 같이 쓰지 않게 하려는 것이다. 탭은 어떤 종류의 프로세스가 원본을 쥐고 있는지, 여기서 보낸 메시지는 원본에 닿지 않는다는 것을 알린다. 복사본 이름은 "(복사본) <제목>" 이다(영어로는 "(copy)". 복사본의 복사본은 "(복사본 2)" 처럼 이어서 센다). 휴대폰은 복사본이 첫 메시지를 받을 때 한 번 알림을 받고, 활동 기록은 옮겨 간 것과 복사본을 구별한다. 이 안내 줄은 휴대폰 알림의 언어로 쓴다. 알림을 구독한 휴대폰이 없으면 컴퓨터 로캘의 언어로 쓴다.
- 래퍼를 설정하면 확장은 두 가지 기능을 끈다. 래퍼가 그 둘을 대신 한다. 창을 다시 불러와 끊긴 턴을 이어 가고(한 시간 안에 두 번까지. `claudeCode.continueAfterReload: false` 로 끈다), 새 탭을 VS Code 가 기억한 권한 모드로 시작한다.
- Claude 가 알림을 보내면(PushNotification 도구) ccrc 가 휴대폰으로 보낸다. 래퍼는 확장의 `initialize` 에 PostToolUse 훅 하나를 더하고, 그 훅에는 직접 답한다. 이 알림을 받는 휴대폰이 있으면 Claude 는 Claude Code 의 "not sent" 대신 "Mobile push requested." 를 읽고, 휴대폰이 그 세션을 보고 있으면 알림이 필요 없었다는 답을 읽는다. 그 호출의 다른 것은 바뀌지 않고, VS Code 자신의 훅도 전처럼 VS Code 에 닿는다. 옛 래퍼로 연 탭도 알림은 보내지만, Claude 는 Claude Code 의 원래 답을 읽는다.
- VS Code 에서 ccrc 를 끄려면 설정을 지우거나 `claudeCode.environmentVariables` 에 `CCRC_WRAPPER=off` 를 넣는다.
- VS Code 는 이 설정을 Remote-SSH 창에도 넘길 수 있다. 원격에는 래퍼 경로가 없어서 Claude Code 가 뜨지 않는다(file not found). ccrc 는 원격 설정을 고치지 않는다. 원격 창마다 "Preferences: Open Remote Settings (JSON)" 을 열고 `"claudeCode.claudeProcessWrapper": ""` 를 넣는다. 그러면 그 원격의 Claude Code 는 ccrc 없이 돈다. 래퍼가 켜져 있고 Remote-SSH 확장이 깔려 있으면 호환성 점검이 이것을 경고한다.
- `vscodeArchive` 를 켜면(휴대폰에서는 설정 > 알림과 입력 > 세션 목록의 "VS Code에서 보관한 세션도 보관으로 표시"), 확장이 보관한 세션을 ccrc 목록에서도 보관으로 세고 "VS Code 보관" 표시를 붙인다. 손으로 보관한 세션과, `claudeCode.archiveInactiveSessions` 일(기본 14일) 동안 쓰지 않아 보관된 세션이 모두 들어간다. ccrc 는 확장의 목록을 VS Code 상태 데이터베이스(`~/.config/Code/User/globalStorage/state.vscdb`, 기본 프로필만)에서 읽기만 하고 쓰지 않는다. 그래서 그런 세션을 휴대폰에서 다시 꺼내도 VS Code 에서는 보관된 채로 남는다.
- 휴대폰의 Context 링은 문맥을 `claudeCode.contextUsageThreshold` 퍼센트(기본 50, 0 이면 첫 답부터)보다 많이 쓴 뒤에 찬다. VS Code 의 메시지 상자가 사용량을 보이는 기준과 같다. auto-compact 가 가까우면 기준과 상관없이 찬다. 기준 아래에서는 빈 채로 남고 눌러서 Context 시트를 연다. ccrc 는 앱이 선택지를 불러올 때마다 VS Code 사용자 `settings.json` 에서 이 설정을 읽는다.
- 턴이 끝나면 Claude Code 가 제안한 다음 메시지가 빈 입력창 위 칩으로 보인다. 누르면 입력창에 채워 보내거나 고치게 하고, 보내지는 않는다. 브로커가 시작하는 세션은 `claudeCode.promptSuggestions` 가 false 가 아니면(세션을 시작할 때 읽음) 제안을 받는다. VS Code 세션은 그 세션의 Claude Code 탭이나 패널이 VS Code 에서 보일 때만 받는다. 확장이 그때만 제안을 청하기 때문이다. Claude Code 자체 설정 `promptSuggestionEnabled: false` 는 모든 곳에서 제안을 끈다. 제안은 사용량을 조금 더 쓴다.
- Claude 의 답을 스크롤하는 동안 그 답을 부른 메시지가 대화 위에 고정되어 보인다(`claudeCode.pinPrompt` 와 같다). 누르면 그 메시지로 간다. 휴대폰에서는 설정 > 알림과 입력 > 대화의 "내 메시지를 맨 위에 고정"으로 켜고 끈다. 바꾸기 전에는 `claudeCode.pinPrompt`(false 가 아니면 켜짐)를 따른다.

### 다른 곳에서 연 세션

터미널, 백그라운드(`claude --bg`), `claude -p` 나 다른 프로그램, 래퍼를 설정하기 전에 연 VS Code 탭에서 연 세션은 대화 기록이 늘어나는 대로 휴대폰에 보인다. Claude Code 2.1.224 이상은 이런 세션마다 내 다른 세션의 메시지를 받는 수신 소켓을 두고, 휴대폰은 거기로 글을 보낸다.

- Claude 는 이 글을 사용자가 아닌 다른 세션("ccrc 휴대폰", 영어 화면이면 "ccrc phone")이 보낸 메시지로 받는다. 그 세션 자신의 권한 안에서 움직이고, 중요한 일 앞에서는 그 세션에서 묻는다. 글 안의 "/" 명령은 실행하지 않고, 기다리는 요청에 답하지도 않는다.
- 권한 요청을 건너뛰는 세션은 메시지를 보류한다. 터미널은 그 터미널에서 묻는다. 백그라운드 세션도 `claude agents` 에서 열면 묻는다(목록에 권한 요청을 기다리는 것으로 나온다). 그 밖의 곳에서는 5분 안에 모드가 바뀌지 않으면 버린다. 사용자 설정이나 프로젝트 설정에 `crossSessionInbound` 가 있으면 그 설정이 대신 정한다. 휴대폰은 대화 기록의 마지막 권한 모드와 그 설정으로 알 수 있는 만큼을 보내기 전에 알려 준다.
- 첨부, 모델과 모드 바꾸기, 턴 중지, 그 세션의 요청에 답하기는 그 세션을 돌리는 프로그램에 남는다. 등록 정보에 ccrc 가 아는 것(`peerProtocol` 1)과 다른 수신 형식을 적은 세션은 보기 전용이 된다.
- 이런 세션이 그쪽에서 답을 기다리면(권한 요청, 질문, 그 밖의 요청) 목록은 그 세션을 "입력 필요"로 보이고, 대화 끝에는 무엇을 기다리는지와 어디서 답할지 알리는 카드가 붙는다.

## 터미널

`terminal` 을 켜면 창에서 이 컴퓨터의 터미널을 열 수 있다. 터미널마다 내 로그인 셸(`$SHELL -l`)이 내 권한 전부를 갖고, 창 크기의 의사 터미널에서 돈다. 터미널은 이 컴퓨터에서 켜기 전까지 꺼져 있고, 휴대폰 API 로는 켜지지 않는다.

```bash
ccrc config set terminal on    # 또는 ccrc setup 에서 예라고 답한다. off 는 모든 터미널을 끊는다
```

`terminalDevices` 는 터미널을 쓸 기기를 좁힌다(이 컴퓨터는 늘 쓴다). 좁히지 않으려면 `config.json`(`ccrc config path`)에서 이 키를 지운다. `ccrc config set` 으로는 지울 수 없고, `[]` 은 이 컴퓨터만이라는 뜻이다. 원격 기기는 패스키로 로그인을 확인하고 `stepUpMinutes` 안에만 터미널을 열거나, 셸을 다시 시작하거나, 터미널에 연결한다. 닫기와 이름 변경은 아무것도 묻지 않는다. 한 번 맺은 연결은 닫힐 때까지 어느 터미널에나 붙는다. 앱은 화면에 보이는 동안 연결을 열어 두고, 새로 연결할 때만 다시 확인한다. 자기 패스키가 없는 허용 기기는 비밀번호 뒤 패스키를 등록하는 것으로 확인하므로(보안 모델의 패스키), 그 기기에서는 비밀번호만으로 터미널이 열린다. `terminalDevices` 에는 패스키를 등록한 기기만 적는다.

홈 화면의 머리, 그리고 대화의 머리에 있는 터미널 단추가 터미널을 연다. 대화의 단추에는 그 대화의 터미널(거기서 열었거나 그 폴더에서 연 것) 가운데 돌고 있는 수가 붙는다. 휴대폰에서는 화면 위에, 컴퓨터에서는 옆 판에 열린다. 새 터미널은 홈에서는 홈 폴더에서, 대화에서는 대화의 폴더에서 시작한다.

- 휴대폰에서는 입력한 글이 입력 줄에 모이고 Enter 로 터미널에 간다(빈 줄은 Enter 를 보낸다). Tab 은 셸이 채우도록 줄을 탭과 함께 보내고, Escape 와 빈 줄에서 누른 Backspace 는 바로 터미널로 간다. 키보드 위 키 막대에는 esc, tab, ctrl, alt(한 번 누르면 다음 키 하나에, 두 번 누르면 계속 붙는다), 화살표, `| ~ / -`, PgUp, PgDn, Home, End, 붙여넣기, 키보드 내리기가 있다. 직접 입력은 누르는 키를 바로 보내고, 전체 화면 프로그램(vim, less)이 도는 동안에는 저절로 켜진다. 암호를 묻는 줄에서는 입력 줄이 글을 가리고 기록에 남기지 않는다.
- 컴퓨터에서는 화면이 키보드를 바로 받고, 터미널은 탭으로 나뉜다.
- 출력 기록 보기는 노트북이 남긴 출력을 글로 보여 주어 고르고 복사할 수 있게 하고, 마지막 명령의 출력을 복사한다. ⋯ 메뉴에서 그 기기의 글자 크기와 늘 어두운 터미널을 정한다.
- 출력의 웹 주소는 새 탭에서 열린다. 파일 경로는 터미널의 폴더를 기준으로 파일 탭에서 그 줄에 열리고, 휴대폰에서는 뒤로 가면 터미널로 돌아온다. 프로그램이 클립보드에 넣으라고 보낸 글(OSC 52)은 띠에서 기다리다가 복사를 눌러야 들어가고, 클립보드를 읽으려는 프로그램은 아무것도 받지 못한다.
- ccrc 터미널에서 답을 기다리는 세션은 카드에 그 터미널을 여는 단추가 있다.

브로커는 창이 처음 터미널을 열 때 터미널 호스트(`ccrc term-host`)를 자기 systemd scope(`systemd-run --user --scope`)에서 띄운다. 그래서 창이 닫히거나 다른 창이 자리를 가져가도, 로그인이 끝나도, `ccrc update` 처럼 `ccrc.service` 가 다시 시작해도 터미널은 산다. 터미널에서 돌린 업데이트도 끝까지 간다. 호스트는 끝날 때까지 처음 시작한 버전으로 돈다. 그 버전이 ccrc 의 버전과 다르면 `ccrc update`, 상태 화면, 터미널 목록이 알리고, 목록과 상태 화면에서 다시 시작할 수 있다(열린 터미널은 닫힌다). scope 에는 `OOMPolicy=continue` 를 주므로, 한 터미널의 프로그램이 메모리가 모자라 커널에 끝나도 다른 터미널은 산다. 다시 온 창은 화면을 그대로, 그 위 500줄과 함께 받고, 거슬러 볼 줄은 5,000줄까지 남는다. 보는 창이 없는 터미널은 입력도 출력도 없이 `terminalIdleHours` 가 지나면 끝난다. 셸이 끝난 터미널은 출력과 함께 1시간 목록에 남고, 호스트는 마지막 터미널이 없어지고 1분 뒤 끝난다. 터미널은 끝난 것까지 세어 8개까지 둔다. 하나를 더 열면 가장 오래전에 끝난 것을 지우되, 창이 보고 있는 것은 맨 나중에 지운다. 8개가 모두 돌고 있으면 열지 않는다. `systemd-run` 이 실패하면 호스트는 브로커 자신의 그룹에서 돌고, 터미널은 브로커와 함께 끝난다(`term-host.log` 에 남는다).

터미널의 셸은 ccrc·Claude Code·Anthropic·VS Code 의 변수(`CCRC_*`, `CLAUDE*`, `ANTHROPIC_*`, `VSCODE_*`)도, systemd 가 서비스에 넣는 변수도 받지 않는다. 그런 변수도 셸 프로필에 두면 로그인 셸이 읽으므로 받는다. 서비스 환경(`environment.d`)에서 온 것은 받지 않는다. `XDG_RUNTIME_DIR` 와 `DBUS_SESSION_BUS_ADDRESS` 는 받아서 그 안에서 `systemctl --user` 가 되고, `CCRC_TERMINAL` 에는 터미널 id 가 들어 있다. 그 밖의 서비스 환경은 받는다. 서비스에 데스크톱 세션의 변수(`SSH_AUTH_SOCK`, `DISPLAY`, `WAYLAND_DISPLAY`)가 있으면 그것도 받아, 이 컴퓨터의 터미널처럼 ssh 에이전트의 키를 쓰고 데스크톱 세션에 닿는다.

## 업데이트와 되돌리기

브로커는 시작하고 1분 뒤, 그 뒤로는 하루 한 번 새 릴리스를 찾는다(`git ls-remote`. GitHub API 는 쓰지 않는다). 새 버전은 휴대폰 설정(상태와 점검)과 `ccrc status` 에 보인다. 설치본(개발용 체크아웃이 아닌 것)에서는 알림을 켠 휴대폰이 새 릴리스마다 알림을 한 번 받는다. 업데이트는 컴퓨터의 터미널이나 VS Code 터미널에서 적용한다.

```bash
ccrc update --check        # 알리기만 한다
ccrc update                # 내 채널의 최신 릴리스
ccrc update --to v0.7.1    # 정한 버전, 더 새것이든 옛것이든
ccrc rollback              # 마지막 업데이트 전 버전으로
```

`ccrc update [--check] [--to <version>] [--channel stable|rc] [--yes] [--from <repository>[@<ref>]]`:

1. 최신 릴리스 태그를 찾는다(릴리스 후보는 `--channel rc` 나 `updateChannel: "rc"` 일 때만 센다).
2. 그 태그를 `versions/<version>` 에 받고, `CHANGELOG.md` 의 그 버전 절을 보여 준 뒤(호환성이 깨지는 변경은 따로) 진행할지 묻는다. 0.7.2 부터 설치본에는 `.ccrc-allowed-signers` 가 있고, 태그의 SSH 서명이 그 파일과 맞아야 하고(`git verify-tag`), 태그의 파일은 그 확인을 통과한 뒤에 꺼낸다. 설치본에서 그 파일이 없어졌거나 비었거나 읽을 수 없으면 받기 전에 멈춘다. [릴리스 확인하기](#릴리스-확인하기) 참고. `versions/<version>` 에 이미 있는 사본(`install.sh` 나 이전 업데이트가 남긴 것)은 같은 확인을 통과할 때만 쓰고, 아니면 다시 받는다.
3. 돌고 있는 버전 옆에서 빌드한다(`npm ci`, `npm run build`). 그동안 서비스는 계속 돈다.
4. 돌고 있는 브로커에 래퍼 소켓으로 일하는 세션(턴이 도는 중, 답을 기다리는 요청, 백그라운드에서 도는 작업)을 묻는다. 서비스를 다시 시작하면 그 세션들이 멈춘다. 있으면 폴더와 함께 보여 주고 계속할지 묻는다. `--yes` 면 보여 주고 계속한다. 아니라고 답하면 아무것도 바꾸지 않고, 새 버전은 다음 실행을 위해 `versions/` 에 남긴다. 0.8.3 전 브로커는 답하지 않는다. 그때는 그렇다고 알리고 계속한다.
5. 설정과 상태를 `~/.local/state/ccrc/backup/update-<old>-<new>-<time>/` 에 백업하고, 새 버전의 코드로 옮긴다(migrate).
6. 전환을 `~/.local/share/ccrc/history.json` 에 기록하고, `current` 링크를 옮기고, `ccrc.service` 를 다시 시작한 뒤 `/api/ping` 이 새 버전을 알릴 때까지 최대 30초 기다린다.
7. 알리지 않으면 링크를 되돌리고, 백업을 복원하고, 옛 버전을 다시 시작한 뒤 종료 코드 3 으로 끝난다.
8. 이전 버전과 돌고 있는 터미널 호스트가 쓰는 버전은 남기고(열린 VS Code 탭이 아직 그 래퍼를 쓸 수 있다) 더 오래된 버전은 지운다. 터미널은 호스트가 끝날 때까지 호스트를 띄운 버전에 머문다.
9. 더 할 일을 알려 준다. 래퍼 프로토콜이 바뀌었거나 새 래퍼에 새 기능이 있으면(기능 이름을 알려 준다) VS Code 창을 다시 불러오고, 휴대폰의 홈 화면 앱을 완전히 닫았다 다시 연다. 이 안내는 업데이트하기 전 버전이 한다. 0.7 은 프로토콜 변경만 알려 주므로 [변경 기록](CHANGELOG.ko.md#07-에서-업데이트할-때)의 "0.7 에서 업데이트할 때"를 본다.

`ccrc update`, `ccrc rollback`, setup 의 `service` 단계, `ccrc uninstall` 은 브로커 세션 안에서는 돌지 않는다(예: 휴대폰에서 Claude 에게 실행을 시킬 때). 그런 세션은 `ccrc.service` 안에서 돌기 때문에, 서비스를 다시 시작하면 명령이 새 버전을 확인하거나 되돌리기 전에 중간에서 멈춘다. ccrc 의 [터미널](#터미널)에서는 터미널 호스트가 서비스 밖에서 돌므로 끝까지 간다. 호스트를 끝내는 `ccrc uninstall` 만 거기서 돌지 않는다.

종료 코드: 0 끝남 또는 할 일 없음, 1 아무것도 바꾸기 전에 멈춤, 3 업데이트가 실패해 옛 버전으로 돌아감, 4 되돌린 뒤 옛 버전을 확인하지 못함(`systemctl --user status ccrc.service` 를 확인한다). `ccrc rollback` 은 서비스를 다시 시작하지 못하면 4 로 끝난다.

`ccrc rollback` 은 마지막 업데이트 전 버전으로 돌아가고, 그 업데이트의 migrate 가 바꿨다고 알린 설정·상태 파일만 되돌린다(지금 파일은 먼저 백업한다). 그래서 그 뒤에 바꾼 비밀번호와 알림 구독은 남는다. `ccrc update` 처럼 다시 시작하기 전에 일하는 브로커 세션을 보여 주고 묻는다. 전환을 확인하는 동안에는 Ctrl-C 를 미뤄 두므로, 중간에 끊긴 실행도 되돌릴 수 있다. 0.7.x 로 돌아가면 패스키 확인이 꺼진다. 0.7 은 `passkeys.json` 을 읽지 않아 비밀번호만으로 로그인된다. 패스키는 남아 있으므로 다시 업데이트하면 확인이 돌아온다.

버전은 `install.sh --version` 이 아니라 `ccrc update` 로 바꾼다. `install.sh` 는 전환을 `history.json` 에 기록하지 않아 `ccrc rollback` 으로 되돌릴 수 없다.

`ccrc update --from <repository>[@<ref>]` 는 로컬 저장소의 커밋을 같은 방식으로 한 버전(이름은 `git describe`)으로 설치한다. 릴리스 전에 바뀐 것을 시험할 때 쓴다. 설치본은 그 뒤에도 전에 찾던 곳에서 릴리스를 찾는다. 개발용 체크아웃에서 `ccrc update` 는 이 방법을 설명만 한다. `--check` 는 거기서도 된다.

## 제거

```bash
ccrc uninstall [--purge] [--yes] [--dry-run]
```

이 순서로 지운다. VS Code 설정에서 `claudeCode.claudeProcessWrapper` 를 지우고(백업한 뒤. 래퍼가 먼저 사라지면 VS Code 가 Claude Code 를 띄우지 못한다), `ccrc.service` 를 멈추고 지우고, 그 `tailscale serve` 를 끄고, 터미널 호스트를 그 터미널과 함께 끝내고, 임시 세션 폴더(`$XDG_RUNTIME_DIR/ccrc/temp`, `/tmp/ccrc-<uid>/temp`)와 검색 색인(`~/.local/state/ccrc/search`)을 지우고, 설치된 버전이 든 `~/.local/share/ccrc` 와 `~/.local/bin/ccrc` 링크를 지운다. `--purge` 는 설정(`~/.config/ccrc`)과 상태(`~/.local/state/ccrc`, 백업·휴지통·파일 기록 포함)도 지운다. 이때 VS Code 설정의 백업은 `settings.json` 옆에 남긴다. `--purge` 가 없으면 휴대폰에서 지운 것과 파일의 이전 판이 있을 때 어디에 남는지 알린다. Tailscale, 시스템의 Node.js, Claude Code 는 건드리지 않는다.

- 설치본을 가리키는 VS Code 설정이나 서비스만 지운다. 개발용 체크아웃을 돌리고 있어서 남긴 것이 있으면 `~/.local/share/ccrc/node` 도 남긴다. 그 체크아웃이 거기서 Node.js 를 찾기 때문이다.
- `/`, 홈 폴더, `~/.config`, `~/.local`, `~/.local/share`, `~/.local/state`, `~/.cache`(또는 대신 정한 `XDG_*` 폴더), 이 중 하나를 품은 폴더는 절대 건드리지 않는다.
- 폴더를 통째로 지우는 것은 이름이 `ccrc` 일 때뿐이다. 다른 이름의 폴더(`CCRC_DATA_DIR`, `CCRC_CONFIG_DIR`, `CCRC_STATE_DIR` 를 그곳으로 정한 경우)에서는 ccrc 가 만드는 파일과 폴더만 지운다.

## 명령

| 명령 | 하는 일 |
|---|---|
| `ccrc serve` | 브로커를 돌린다(서비스가 돌리는 것) |
| `ccrc setup [options]` | 설정의 각 부분을 확인하고 빠진 것을 한다(`ccrc setup --help`) |
| `ccrc passwd` | 로그인 ID 와 비밀번호를 정하고, 지금 원격 로그인을 끝낸다 |
| `ccrc status` | 버전, 설정 파일, 듣는 주소, 래퍼 소켓, 허용 기기, 최신 릴리스, 브로커 세션, 로그인, 현재 원격 사용, 패스키, 파일 루트, 터미널 |
| `ccrc logout` | 현재 원격 로그인을 끝낸다 |
| `ccrc passkey [list \| remove <id> \| reset [--yes]]` | 휴대폰들의 패스키를 보여 주거나, id 앞부분으로 하나를 지우거나, 모두 지운다(휴대폰의 패스키를 잃었을 때). 모두 지우면 휴대폰이 다시 등록할 때까지 원격 로그인은 비밀번호만으로 확인한다. 모두 지우면 지금 원격 로그인도 끝나고, 하나를 지우면 그 패스키의 기기가 로그인했거나 로그인을 확인했을 때, 또는 그 패스키로 로그인을 마지막으로 확인했을 때 끝난다 |
| `ccrc version`, `ccrc --version` | 버전. 설치된 릴리스, 체크아웃이면 `git describe`, 아니면 package.json 의 버전 |
| `ccrc config path` | config.json 의 위치 |
| `ccrc config get [key]` | 설정 전체, 또는 키 하나 |
| `ccrc config set <key> <value>` | 키를 바꾼다. JSON 이 아닌 값은 문자열로 받고, 참·거짓을 받는 키에는 `on`·`off` 를 `true`·`false` 로 받는다. 모르는 키는 거부한다 |
| `ccrc config set-api-key` | `brokerSessions: "apiKey"` 에 쓸 Anthropic API 키를 저장한다(가려서 입력하거나 stdin 으로) |
| `ccrc migrate` | config.json 을 이 버전의 형식으로 바꾸고(`serve` 도 한다), 0.5 전 브로커 세션을 VS Code 가 목록에 보이게 한다([위](#ccrc-setup-이-하는-일) 참고). `ccrc update` 가 부른다 |
| `ccrc update [...]`, `ccrc rollback [--yes]` | [업데이트와 되돌리기](#업데이트와-되돌리기) 참고 |
| `ccrc uninstall [...]` | [제거](#제거) 참고 |
| `ccrc term-host` | 창이 터미널을 열 때 브로커가 띄우는 터미널 호스트([터미널](#터미널) 참고). 손으로 돌리지 않는다 |
| `ccrc-wrapper` | VS Code `claudeCode.claudeProcessWrapper` 의 값. 손으로 돌리지 않는다 |

`GET /api/ping` 은 로그인 없이 `{ "ok": true, "version": "..." }` 로 답한다. 이 컴퓨터와 허용된 기기에만 답한다.

## 설정

설정 파일은 `~/.config/ccrc/config.json` 이다. `ccrc config set` 으로 바꾸거나 파일을 직접 고친다. 파일은 읽을 때 검사한다. 키의 형식이 틀리면 그 키와 받는 형식을 알리고 브로커가 멈춘다. 깨진 JSON 은 줄과 열을 알린다. 모르는 키는 경고만 한다. 돌고 있는 브로커는 바뀐 것을 바로 반영한다. 단 `host`, `port`, `claudePath` 는 다시 시작해야 한다(`systemctl --user restart ccrc.service`). `port` 를 바꿨으면 휴대폰 주소가 새 포트로 이어지도록 `ccrc setup --only serve` 도 돌린다(`--https-port` 를 골랐으면 같은 값을 준다). `tailscale serve` 가 그 주소를 아직 옛 포트로 넘기고 있으면 이 단계는 멈추고, 그 연결을 푸는 명령을 알려 준다.

| 키 | 기본값 | 뜻 |
|---|---|---|
| `schemaVersion` | `1` | 파일 형식. ccrc 가 쓴다. 옛 파일은 `~/.local/state/ccrc/backup/migrate-<from>-<to>-<time>/` 에 백업한 뒤 옮긴다. 더 새 ccrc 가 쓴 파일은 거부하고, 업데이트하거나 되돌리라고 알린다 |
| `brokerSessions` | `"off"` | ccrc 가 직접 띄우는 세션의 로그인 방식: `"off"`, `"apiKey"`, `"subscription"`([위](#휴대폰이-띄우는-세션의-로그인-방식-brokersessions) 참고). 0.6 이하의 설정은 `"subscription"` 이 된다 |
| `allowedDevices` | `[]` | `tailscale serve` 로 들어올 수 있는 tailnet 기기. 내 tailnet 의 MagicDNS 이름 첫 부분으로 적는다(`phone.<tailnet>.ts.net` 이면 `"phone"`. 기기가 알리는 호스트 이름이 아니다) |
| `allowLocal` | `true` | 이 컴퓨터 자신의 요청을 허용한다 |
| `roots` | `[]` | 이미 세션이 있는 폴더 말고도 새 세션을 시작할 수 있는 폴더(하위 폴더 포함) |
| `claudePath` | `"vscode"` | 브로커 세션에 쓸 Claude Code CLI. 경로, 또는 `"vscode"`(가장 새 VS Code 확장에 든 CLI. 세션을 시작할 때마다 다시 고른다). 그것이 없으면 `~/.local/bin/claude`, 그것도 없으면 Agent SDK 에 딸린 CLI |
| `leaseIdleMinutes` | `720` | 이만큼 활동이 없으면 원격 로그인이 끝난다 |
| `sessionIdleMinutes` | `15` | 아무도 보지 않고, 할 일도 열린 요청도 예약된 작업(CronCreate, ScheduleWakeup)도 없는 브로커 세션 프로세스는 이만큼 지나면 닫는다 |
| `host` | `"127.0.0.1"` | 브로커가 듣는 주소(루프백으로 둔다. 휴대폰은 `tailscale serve` 를 거쳐 들어온다) |
| `port` | `8737` | 브로커가 듣는 포트 |
| `updateCheck` | `true` | 시작하고 1분 뒤, 그 뒤로 하루 한 번 새 릴리스를 찾는다 |
| `updateChannel` | `"stable"` | `"stable"`, 또는 릴리스 후보도 포함하는 `"rc"` |
| `updateRepo` | (없음) | 설치본이 출처를 적지 않았을 때 찾아볼 저장소. 없으면 `https://github.com/rjs0429/ccrc.git` |
| `updateNotify` | `true` | 새 릴리스마다 구독한 휴대폰에 푸시 알림을 한 번 보낸다 |
| `vscodeArchive` | `false` | VS Code 의 Claude Code 확장이 보관한 세션을 ccrc 목록에서도 보관으로 센다([VS Code](#vs-code) 참고). 휴대폰에서도 바꿀 수 있다 |
| `continueAfterVscode` | `true` | VS Code 가 턴 도중에 닫고 20초 안에 그 세션을 다시 열지 않으면 브로커가 그 턴을 이어 간다([VS Code](#vs-code) 참고). 휴대폰에서도 바꿀 수 있다 |
| `passkeyHours` | `18` | 휴대폰이 패스키를 등록하면, 원격 로그인을 시작할 때와 이 시간이 지날 때마다 패스키로 확인한다. 이 컴퓨터에서 하는 로그인은 묻지 않는다 |
| `fileRoots` | `[]` | 세션 자신의 폴더와 Claude Code 의 `additionalDirectories` 말고도, 모든 세션과 세션 목록에서 휴대폰 파일 뷰어와 탐색기가 파일을 여는 폴더(와 그 아래). 산출물 폴더 같은 것이다. 절대 경로나 `~/...` 로 적고, `/`, 홈 폴더, 홈 폴더를 담은 폴더는 넣지 못한다(파일에서 거절). 적힌 경로나 실제 폴더가 Claude Code 폴더나 ccrc 의 설정·상태·데이터 폴더이거나 그 안이거나 그것을 담은 폴더, 또는 비밀 폴더(`.ssh` 등)인 항목은 쓰지 않는다(`ccrc status` 가 까닭을 보인다). 이 컴퓨터에서 바꾸거나(`ccrc config set fileRoots '["~/work/outputs"]'`) 휴대폰 설정(계정과 보안)에서 넣고 뺀다. 휴대폰의 규칙은 [보안 모델](#보안-모델)에 있다 |
| `stepUpMinutes` | `15` | 원격 기기는 패스키로 로그인을 확인한 뒤 이 시간(분) 안에만 `fileRoots` 폴더나 Claude Code 의 `additionalDirectories` 폴더를 넣거나, 터미널을 열거나, 셸을 다시 시작하거나, 터미널에 연결하거나, 파일 탐색기에서 홈 폴더 전체를 연다. 지났으면 먼저 다시 확인한다. 이 컴퓨터는 묻지 않는다 |
| `terminal` | `false` | 창에서 이 컴퓨터의 터미널을 열 수 있다([터미널](#터미널) 참고). 터미널을 쓸 수 있는 기기의 파일 뷰어와 탐색기는 홈 폴더 전체를 연다([보안 모델](#보안-모델)의 "파일" 참고). 이 컴퓨터에서만 바꾼다. 휴대폰 API 로는 바뀌지 않는다. 끄면 모든 터미널을 끊는다 |
| `terminalDevices` | (없음) | `allowedDevices` 가운데 터미널을 쓸 기기. 없으면 모두 쓴다. 이 컴퓨터는 늘 쓴다 |
| `terminalIdleHours` | `24` | 보는 창이 없는 터미널은 입력도 출력도 없이 이 시간이 지나면 끝난다. 이 컴퓨터가 잠든 시간은 세지 않는다 |

그 밖의 설정(알림, Enter로 보내기, Thinking 펼쳐서 표시, 앱 언어, 휴대폰에 저장하는 대화와 그 개수, Claude Code 자체 설정)은 휴대폰 설정 화면에서 바꾼다.

### 환경 변수

| 변수 | 뜻 |
|---|---|
| `CCRC_CONFIG_DIR` | 설정 폴더(기본 `$XDG_CONFIG_HOME/ccrc`, 곧 `~/.config/ccrc`) |
| `CCRC_STATE_DIR` | 상태 폴더(기본 `$XDG_STATE_HOME/ccrc`, 곧 `~/.local/state/ccrc`) |
| `CCRC_DATA_DIR` | 설치 폴더(기본 `$XDG_DATA_HOME/ccrc`, 곧 `~/.local/share/ccrc`) |
| `CCRC_NODE` | `ccrc` 와 래퍼가 쓸 Node.js 22.18 이상. `<dataDir>/node/bin/node`, 설치본이 기록한 Node, `PATH` 보다 먼저 본다. setup 은 이 값을 서비스 유닛에 써 두는데, 그 값은 서비스만 읽는다. 래퍼는 VS Code 자신의 환경(또는 `claudeCode.environmentVariables`)에 있을 때만 본다 |
| `CCRC_VSCODE_EXTENSIONS_DIR` | VS Code 확장 폴더(기본 `~/.vscode/extensions`) |
| `CLAUDE_CONFIG_DIR` | Claude Code 폴더(기본 `~/.claude`). ccrc 는 모든 곳에서 이것을 따른다 |
| `CCRC_WRAPPER=off` | `claudeCode.environmentVariables` 에 넣으면 VS Code 가 ccrc 없이 Claude Code 를 돌린다 |
| `CCRC_SEND_FILES=0` | ccrc 의 세션에서 Claude Code 의 파일 보내기(`CLAUDE_CODE_ATTACHMENTS_BY_PATH`)를 켜지 않는다 |
| `CCRC_LINK_SOCKET` | 래퍼와 브로커가 만나는 소켓(기본 `$XDG_RUNTIME_DIR/ccrc/link.sock`) |
| `CCRC_WRAPPER_LOG` | 래퍼 로그 파일(기본 `<stateDir>/wrapper.log`) |
| `CCRC_TERM_SOCKET` | 브로커가 터미널 호스트에 닿는 소켓(기본 `$XDG_RUNTIME_DIR/ccrc/term.sock`) |
| `CCRC_TERM_UNIT` | 터미널 호스트의 systemd scope 이름 앞부분(기본 `ccrc-term`, `ccrc-term-<suffix>.scope` 처럼) |
| `CCRC_TERMINAL` | ccrc 가 터미널의 셸에 넣는 터미널 id |
| `CCRC_LOG_LEVEL` | 브로커 요청 로그 수준(기본 `info`. 서비스 유닛은 `warn` 으로 둔다) |
| `UV_THREADPOOL_SIZE` | `ccrc` 가 쓰는 Node 의 파일 스레드 수(기본 `16`). 응답하지 않는 네트워크·FUSE 마운트는 답할 때까지 하나씩 붙잡는다 |
| `CCRC_REPO_URL`, `CCRC_NODE_DIST` | `install.sh` 전용: 설치할 저장소와 Node.js 를 내려받을 곳 |

setup 이 돌 때 `CCRC_CONFIG_DIR`, `CCRC_STATE_DIR`, `CCRC_DATA_DIR`, `CLAUDE_CONFIG_DIR`, `CCRC_VSCODE_EXTENSIONS_DIR` 가 정해져 있으면 서비스 유닛에도 써 둔다.

## 파일과 폴더

| 경로 | 담는 것 |
|---|---|
| `~/.local/share/ccrc/versions/<version>/` | 설치된 버전들(빌드 결과와 `.ccrc-install.json` 이 든 git 사본) |
| `~/.local/share/ccrc/current` | 돌고 있는 버전으로 가는 링크. 서비스와 VS Code 는 이 링크를 거친 경로를 쓴다 |
| `~/.local/share/ccrc/node` | `install.sh` 가 (필요해서) 내려받은 Node.js. 개발용 체크아웃에서는 `ccrc` 와 래퍼가 Node.js 를 찾도록 직접 만드는 Node.js 폴더 링크 |
| `~/.local/share/ccrc/history.json` | 업데이트와 되돌리기 기록. 각각의 백업 폴더도 적는다 |
| `~/.local/bin/ccrc` | `current/bin/ccrc` 로 가는 링크 |
| `~/.config/ccrc/config.json` | 설정 |
| `~/.config/ccrc/state.json` | 로그인 ID, Argon2id 비밀번호 해시, 현재 로그인, 잠금 |
| `~/.config/ccrc/push.json` | Web Push 키와 구독 |
| `~/.config/ccrc/state.json.damaged-<time>`, `push.json.damaged-<time>` | 읽을 수 없던 로그인 상태나 Web Push 파일. 브로커가 그 파일 없이 시작하도록 옆으로 옮겨 둔 것이다. 할 일은 `ccrc status` 가 알린다. 더 필요 없으면 지운다 |
| `~/.config/ccrc/passkeys.json` | 휴대폰들의 패스키: 자격 증명 id 와 공개 키, 각 패스키를 만든 호스트 이름, 등록한 기기, 등록한 때와 마지막으로 쓴 때. 비밀은 없다. 첫 패스키를 등록할 때 만든다 |
| `~/.config/ccrc/anthropic-api-key` | `brokerSessions: "apiKey"` 에 쓰는 API 키(0600) |
| `~/.config/systemd/user/ccrc.service` | 서비스 |
| `~/.config/systemd/user/ccrc.service.d/oom-policy.conf` | 0.8.3 전에 쓴 유닛의 `OOMPolicy=continue`. 브로커가 서비스로 처음 시작할 때 더한다(setup 은 유닛에 직접 쓴다) |
| `~/.local/state/ccrc/audit.jsonl`, `audit.jsonl.1` | 감사 로그. 5MB 를 넘으면 `audit.jsonl.1` 로 옮기고, 활동 화면은 거기까지 이어 읽는다 |
| `~/.local/state/ccrc/backup/` | 백업: 설정 migrate, 업데이트, 되돌리기, VS Code 설정, 서비스 유닛, 고쳐 쓴 대화 기록. 업데이트와 되돌리기 백업은 설정 폴더를 통째로 복사하므로 API 키, 비밀번호 해시, Web Push 키가 들어 있다. 가장 새 백업 셋과 마지막 업데이트 세 번의 백업만 남긴다 |
| `~/.local/state/ccrc/update-check.json` | 마지막 새 릴리스 확인 |
| `~/.local/state/ccrc/install.log`, `wrapper.log` | `install.sh` 와 래퍼의 로그(대화 내용은 없다). `wrapper.log` 는 1MB 를 넘으면 `wrapper.log.1` 로 옮긴다 |
| `~/.local/state/ccrc/uploads/` | 휴대폰 첨부. 24시간 둔다. 보내기 전에 뺀 첨부와 사진을 작게 다시 만들며 밀려난 사본은 바로 지우고, 임시 세션에 보낸 첨부는 보내자마자 지운다 |
| `~/.local/state/ccrc/trash/` | 휴대폰에서 지운 것. 하나마다 제 폴더에 그것 자체와 `meta.json`(있던 곳, 종류, 크기나 든 개수, 지운 때, 지운 기기)을 둔다. 7일이 지나면 브로커가 시작할 때와 한 시간마다 지우고, 안의 링크는 링크로 지우며, 그 파일 시스템 밖으로는 나가지 않는다. 안에 마운트가 있는 것은 마운트를 내릴 때까지 그대로 둔다 |
| `~/.local/state/ccrc/file-history/` | ccrc 가 쓰기 전 파일 내용. 파일마다 실제 경로의 SHA-256 이름 폴더에 `index.json`(경로, 판마다 때·크기·까닭·기기)과 판들을 둔다. 파일마다 30일 안의 20개, 모두 합쳐 100MB 까지 두고 오래된 것부터 지운다. 이름을 바꾸면 따라가고, 지우면 휴지통으로 갔다가 되살리면 돌아온다. 이름을 바꿔 들어간 파일에는 그 이름에 다른 파일이 남긴 판이 보이지 않는다 |
| `~/.local/state/ccrc/search/index.jsonl` | 검색 색인. 시작할 때 그 뒤 바뀐 대화 기록만 읽도록 둔다. 검색하는 대화마다 검색이 보는 글(나와 Claude 가 쓴 글, 도구 출력과 생각은 빼고)의 최근 부분이고, 모두 합쳐 약 4,800만 자까지 담는다. 넘으면 가장 오래전에 바뀐 대화는 바뀌거나 자리가 날 때까지 제목으로만 찾는다. 임시 세션은 들어가지 않고, 기록이 사라졌거나 숨긴 대화는 브로커가 도는 동안 한 시간 안에 빠진다(시작 뒤와 한 시간마다 최신으로 맞추고 그때와 브로커가 끝날 때 저장한다). 없거나 다른 판이면 대화 기록에서 다시 읽는다. 0700 폴더 안의 0600 파일이고, `ccrc uninstall` 은 `--purge` 와 상관없이 지운다 |
| `~/.local/state/ccrc/settings-history.jsonl`, `settings-seen.json` | 설정 변경 기록: 휴대폰이 보이는 Claude Code 설정, 휴대폰이 바꾸는 ccrc 설정(파일 열 폴더, VS Code 스위치), 패스키가 바뀔 때마다 어느 기기에서 바꿨는지(노트북에서 바뀐 것은 그렇다고), 전 값과 후 값. `env` 값과 다른 키는 남기지 않고, 패스키는 기기 이름만 남긴다. 180일 안의 가장 새 300개를 둔다. `settings-seen.json` 은 노트북에서 바뀐 것을 가리려고 마지막으로 본 값을 둔다 |
| `~/.local/state/ccrc/*.json`, `turns/`, `cli/`, `doctor/` | 작업 상태: 보관한 세션, 읽지 않은 세션, 알림을 끈 세션, 숨긴 세션과 폴더, 알림을 끈 폴더, VS Code 보관에서 꺼낸 세션, 최근 원격 활동, 시작 설정, 모델과 context window 목록, 마지막 호환성 점검, 끊긴 턴 |
| `~/.local/state/ccrc/term-host.json` | 돌고 있는 터미널 호스트: 프로세스, 코드가 있는 버전 폴더, 프로토콜, 소켓, systemd scope. 호스트가 끝나면 지운다 |
| `~/.local/state/ccrc/term-host.log`, `term-host.log.1` | 터미널 호스트 로그(터미널 내용은 없다). 1MB 를 넘으면 다음 호스트가 뜰 때 `term-host.log.1` 로 옮긴다 |
| `$XDG_RUNTIME_DIR/ccrc/link.sock` | 래퍼와 브로커의 소켓 |
| `$XDG_RUNTIME_DIR/ccrc/term.sock` | 브로커와 터미널 호스트의 소켓 |
| `$XDG_RUNTIME_DIR/ccrc/temp/<id>/`, `/tmp/ccrc-<uid>/temp/<id>/` | 임시 세션(메모리 또는 디스크): 시작하는 `work/`, 세션만의 Claude Code 폴더 `claude/`(지침으로 쓴 규칙, 대화 기록, 파일 체크포인트, 지침·기억 복사본), 세션의 `TMPDIR` 인 `tmp/`(Claude Code 자신의 임시 파일과 백그라운드 작업 출력도), 고쳐 보는 폴더의 바뀐 것 `layers/`, 적용한 파일 `applied.json`, 규칙과 속한 부팅, 이어 갈 모델·모드·effort 를 적은 `policy.json`(0700). 세션을 끝내고 지우면, 그리고 `ccrc uninstall` 이 지운다. 지난 부팅이 남긴 것은 브로커가 시작할 때 지운다. 이때 나만 쓸 수 있는(0700) 바탕 폴더만 보고, 브로커가 만든 모양대로인 폴더만 다시 올린다 |

설정 폴더와 상태 폴더(`~/.config/ccrc`, `~/.local/state/ccrc`)는 나만 열 수 있고(0700) 그 안의 파일은 0600 이다. 설치 폴더(`~/.local/share/ccrc`)에는 코드와 Node.js 가 있고 권한은 여느 폴더와 같다. API 키를 바꾸거나 폐기했다면, 옛 키가 아직 든 업데이트·되돌리기 백업(`~/.local/state/ccrc/backup/update-*`, `rollback-*`)도 지운다. 휴대폰에서 Claude Code 설정을 고치면 바꿀 때마다 바로 저장하고, 고치는 10분마다 한 번 파일 옆에 `settings.json.ccrc-<time>.bak` 으로 백업한다. ccrc 가 처음 파일을 바꾸기 전의 사본과 마지막 10개가 남는다. ccrc 파일 뷰어는 이 백업을 원본 파일처럼 비밀 파일로 다룬다. 휴대폰에서 바꾼 설정은 화면을 떠날 때까지 그 행에 전 값과 후 값, 되돌리기 단추가 남는다. 화면 위 기록 단추는 노트북에서 바뀐 것까지 지난 변경을 보이고 줄마다 되돌리며, 화면의 키를 첫 백업으로 되돌릴 수도 있다. 되돌리기는 그사이 다른 곳에서 바뀐 값을 덮지 않고 그렇다고 알린다.

## 보안 모델

- **tailnet 안에서만.** 브로커는 `127.0.0.1` 에서 듣는다. 휴대폰은 `tailscale serve` 를 거쳐 들어오고, `tailscale serve` 는 내 tailnet 안에서만 HTTPS 로 연다(Tailscale Funnel 이 아니다). 인터넷에는 아무것도 열지 않는다.
- **기기 허용 목록.** `tailscale serve` 로 들어온 요청은 그 tailnet 주소가 내 tailnet 의 기기이고 그 기기의 MagicDNS 이름이 `allowedDevices` 에 있을 때만 받는다(`tailscale status` 로 찾는다. 다른 tailnet 에서 공유받은 기기는 맞지 않는다). `ccrc setup` 은 이 컴퓨터가 속한 Tailscale 사용자의 휴대폰만 후보로 보여 주고, `--yes` 는 그런 휴대폰이 정확히 하나일 때만 추가한다. 이 컴퓨터 자신의 요청은 `allowLocal` 이 있어야 받는다. ccrc 는 이 요청을 `local` 이라 부르므로, 이름이 `local` 인 tailnet 기기는 받지 않는다. `tailscale serve` 가 붙이는 tailnet 주소(`X-Forwarded-For`)가 없는 요청은 Host 가 `localhost`, 루프백 주소, 또는 브로커가 듣는 이름(`host` 가 `ip6-localhost` 같은 이름일 때)일 때만 이 컴퓨터의 요청으로 본다. TCP 를 그대로 넘기도록 건 `tailscale serve`(`--tcp`, `--tls-terminated-tcp`)는 이 주소를 붙이지 않으므로, 브로커는 그렇게 넘어온 요청을 이 컴퓨터의 요청과 구별하지 못한다. 브라우저처럼 Host 에 이 컴퓨터의 tailnet 이름이나 tailnet IP 주소를 보내는 요청은 거절하지만(HTTP 403), `localhost` 같은 루프백 Host 를 보내는 클라이언트는 비밀번호만으로 이 컴퓨터로 들어온다(기기 허용 목록과 패스키를 건너뛴다). 그러니 TCP 전달은 쓰지 말고 `ccrc setup` 이 거는 HTTPS 프록시를 쓴다. `tailscale serve` 가 브로커로 TCP 를 넘기면 `ccrc setup` 과 상태 화면이 경고한다. 이 컴퓨터의 프로그램은 자기 요청을 `tailscale serve` 를 거친 것처럼 꾸밀 수 있다. 그래서 `allowLocal: false` 로는 이 컴퓨터의 다른 사용자를 막지 못하고, 로그인이 막는다.
- **로그인.** ID 와 비밀번호로 로그인하고, 비밀번호는 Argon2id 해시로 저장한다. 로그인을 다섯 번 실패하면 5분 동안 잠그고, 잠금 시간은 두 배씩 늘어 한 시간까지 간다. 브로커를 다시 시작해도 잠금은 이어지고, 한꺼번에 온 로그인도 하나씩 센다. 비밀번호는 한 번에 하나씩 확인하고, 확인 여덟 개가 기다리고 있으면 그 로그인은 확인 없이 잠김으로 거절한다. 세션 쿠키는 HttpOnly, Secure, SameSite=Strict 다. POST 요청과 WebSocket 은 Origin 을 scheme 까지 확인하고(`tailscale serve` 를 거치면 https, 루프백이면 http), 페이지에는 Content Security Policy 를 붙인다. 모든 요청은 Host 가 이 컴퓨터를 가리켜야 한다. 곧 포트와 관계없이 IP 주소, `localhost`, 브로커가 듣는 `host`, `tailscale status` 가 마지막으로 알려 준 이 컴퓨터의 MagicDNS 이름 중 하나다. 그 밖의 호스트 이름은 HTTP 403 을 받는다. 그래서 자기 이름이 이 컴퓨터로 이어지게 만든 웹 페이지도, 다른 이름을 넘기는 `tailscale serve` 아닌 프록시도 아무것도 받지 못한다.
- **원격 로그인은 한 번에 하나.** 다른 기기나 창에서 로그인하면 먼저 묻고, 다른 로그인을 끝낸다. `leaseIdleMinutes` 동안 활동이 없으면 로그인이 끝난다.
- **패스키(선택).** 휴대폰은 ccrc 를 여는 호스트 이름에 패스키를 등록할 수 있다(WebAuthn. 사용자 확인이 필수라 Face ID 나 휴대폰 암호를 쓴다). 등록하거나 지울 때는 비밀번호를 다시 묻는다. 하나라도 등록되면 모든 원격 로그인을 시작할 때와 `passkeyHours` 가 지날 때마다 패스키로 확인한다. 확인 전까지 브로커는 확인과 로그아웃에만 답한다(HTTP 401 `passkey_required`. 열린 WebSocket 은 코드 4003 으로 닫는다). Claude 의 신뢰 기기처럼 기기마다 한 번 등록한다. 자기 패스키가 없는 허용 기기는 비밀번호 다음에 확인 대신 패스키를 등록하고, 그 뒤로는 그것으로 확인한다. 등록하기 전까지 그런 기기는 비밀번호로만 막힌다. 그러니 `allowedDevices` 에는 실제로 쓰는 기기만 적는다. 이 컴퓨터에서 하는 로그인은 묻지 않는다. 브로커는 답을 Node 의 crypto 로 직접 확인한다. 그 로그인에서 5분 동안 한 번만 쓰는 챌린지, 페이지의 origin 과 호스트 이름, 사용자 존재와 사용자 확인, 서명(ES256, EdDSA, RS256), 그리고 인증기가 카운터를 둘 때 올라가는 서명 카운터를 본다. attestation 은 요구하지 않는다. 잃어버린 패스키는 컴퓨터에서 `ccrc passkey reset` 으로 지운다. 그러면 지금 원격 로그인도 끝나고, `ccrc passwd` 도 그렇다. `ccrc passkey remove` 는 지운 패스키의 기기가 로그인했거나 로그인을 확인했을 때, 또는 그 패스키로 로그인을 마지막으로 확인했을 때 로그인을 끝낸다.
- **최근 패스키.** 원격 기기에서 `fileRoots` 폴더를 넣거나, 설정 화면에서 Claude Code 의 `additionalDirectories` 에 폴더를 넣으려면(변경, 되돌리기, 첫 백업 모두) 그 기기가 지금 로그인을 `stepUpMinutes` 안에 패스키로 확인했어야 한다(아니면 HTTP 403 `step_up_required`). 그러면 휴대폰이 Face ID 를 묻고 다시 시도한다. 판단은 브로커가 로그인과 확인한 기기로 한다. 자기 패스키가 없는 원격 기기는 패스키가 하나도 없을 때도 먼저 패스키를 등록하고(비밀번호, 그다음 Face ID), 등록이 확인이 된다. 자기 패스키가 있는 기기는 그 패스키로 확인하고, 하나 더 등록해도 확인이 되지 않는다. 이 컴퓨터는 묻지 않는다. 폴더를 빼는 것은 아무것도 묻지 않는다.
- **원격 우회 없음.** 휴대폰은 어떤 세션도 `bypassPermissions` 로 바꿀 수 없다. 브로커가 거부하고, 래퍼도 그렇게 바꾸는 요청이나 답을 거부한다. 래퍼는 브로커가 보내는 제어 요청 중 허용 목록에 있는 것만 받는다. 설정 화면도 변경·되돌리기·첫 백업으로 복원 어느 것으로도 그 모드를 기본 권한 모드로 만들지 못한다. 화면이 고르게 하는 모드만 다시 쓴다. Claude Code 의 권한을 지나는 길은 터미널 하나이고, 여는 것은 내 몫이다. `terminal` 을 켜면 터미널을 쓸 수 있는 창은 어떤 명령이든 나로 돌린다(아래).
- **터미널.** 이 컴퓨터에서 켜기 전까지 꺼져 있다(`terminal`. 휴대폰 API 는 이 키를 쓰지 않는다). 창은 쓰고 있는 창이고(자기 연결이 끊긴 창은 다른 창이 자리를 가져갈 때까지 터미널 연결을 유지한다), 로그인이 살아 있고, 기기가 `allowedDevices`(그리고 정했으면 `terminalDevices`)에 있을 때만 터미널을 쓴다. 원격 기기는 연결하거나, 터미널을 열거나, 셸을 다시 시작할 때 패스키로 로그인을 확인한 지 `stepUpMinutes` 안이어야 한다. 열린 연결은 닫힐 때까지 어느 터미널에나 붙는다. 창·로그인·기기·설정을 잃으면 창의 연결만 닫힌다. 터미널은 닫거나, `terminalIdleHours` 동안 쉬거나, 설정을 끌 때까지 산다. 호스트 소켓은 내 0700 폴더 안에 0600 으로 있고, 터미널의 의사 터미널은 호스트만 쥔다. 브로커, 브로커가 띄운 세션, 다른 터미널의 셸은 하나도 받지 않는다. 그래도 나로 도는 프로그램은 그 소켓으로 모든 터미널에 닿아 화면을 읽고 입력을 넣을 수 있다. 명령을 허락한 Claude 세션이나 다른 터미널의 셸도 그렇다. tmux 나 VS Code 의 터미널과 같다. Claude 세션은 내가 허락한 명령을 이미 돌릴 수 있고 `ccrc config set terminal on` 도 그중 하나이므로, 이 설정이 막는 것은 휴대폰 API 가 터미널을 켜는 것이지 휴대폰이 시킨 세션이 켜는 것이 아니다.
- **파일.** 파일 뷰어와 파일 탐색기는 한 규칙으로 연다. 대화 위에서는 세션 자신의 폴더(시작한 폴더와 Claude Code 의 `additionalDirectories`. 이것은 내 설정과 세션 폴더의 `.claude/settings.json`·`.claude/settings.local.json` 에서 읽는다), 마지막으로 작업한 폴더, 그 세션의 Claude Code 가 오류 없이 읽거나 쓴 파일과 그 폴더, `fileRoots` 의 폴더를 연다. 세션 목록에서는 새 세션이 시작하는 `roots` 와 `fileRoots` 를 연다. 파일 루트가 될 수 없는 폴더(`/`, 홈 폴더나 그것을 담은 폴더, Claude Code 나 ccrc 의 폴더)는 세션 자신의 폴더일 때만 통째로 열고, 그 밖에서는 거기서 읽은 파일만 연다. 지금 터미널을 열 수 있는 기기(`terminal` 이 켜져 있고, [터미널](#터미널)이 들이는 기기이고, 원격 기기는 패스키로 확인한 지 `stepUpMinutes` 안)에서는 홈 폴더 전체도 연다. `stepUpMinutes` 가 지났으면 휴대폰이 먼저 패스키를 확인한다. 임시 세션은 자기 폴더와 받은 폴더만 연다. 그 밖은 있든 없든 "denied" 로 답하고, 128단계보다 깊은 경로는 탐색기·보기·편집기·파일 관리 모두 "too deep" 으로 답한다. 세션이 돌고 있으면 자기 폴더의 파일은 그 세션의 Claude Code 가 자기 읽기 규칙대로 읽고, 나머지는 브로커가 읽는다. 브로커는 연 파일을 한 번 더 확인한다. 폴더 링크는 그 폴더의 `index.html` 을 열고, 없으면 탐색기로 그 폴더를 연다. 시트와 임시 세션의 전체 화면 뷰어는 대신 목록을 보인다(숨김·비밀 항목은 빼고 1,000개까지). 탐색기는 점 파일은 보이고 `.git` 은 빼며 2,000개씩 보이고, git 이 본 변경·추가·추적 안 함을 표시하고(git 은 저장소의 훅·fsmonitor·필터 드라이버 없이 돌고 원격에 닿지 않는다), `.gitignore` 가 빼는 것은 흐리게 보이고, 규칙 밖으로 가는 링크는 보이기만 하고 열지 않으며, 폴더 아래의 이름과 글을 찾는다(200개, 5초). 비밀 파일(`.env*`, 키 파일, `.ssh`, `.gnupg`, 클라우드와 패키지 관리자 자격 증명, Claude Code 설정과 자격 증명, ccrc 의 설정·상태 폴더, `/proc`)은 모든 세션에서 막는다. Claude 가 휴대폰으로 보내는 파일, `@` 제안, 변경 사항 시트의 "git 전체" 줄, Git 탭의 커밋에서도 막는다. 둘 다 세션 폴더 안 파일의 줄만 보여 준다. 홈 폴더의 비밀이 링크이면(dotfiles 폴더로 가는 것 등) 그것이 가리키는 곳도 비밀이다. 홈 폴더 바로 아래, 위의 비밀을 담는 폴더(`~/.config/gh`, Claude Code 폴더 등) 안, 비밀 폴더(`~/.ssh`) 바로 아래의 링크가 그렇고, 바뀌면 1초 안에 따른다. 그보다 깊은 곳이나 다른 곳(프로젝트의 `.env` 등)의 링크가 가리키는 곳은 비밀로 보지 않는다. 홈 폴더가 든 마운트가 아닌 네트워크·FUSE 마운트로 가는 링크는 마운트까지만 따르고, 그런 마운트 위의 폴더는 살피지 않는다. Git 탭은 세션 폴더가 속한 저장소와 브로커가 그 폴더 아래에서 찾은 저장소(링크가 없는 경로로)만 읽고, 요청이 가리키는 다른 저장소는 읽지 않으며, 쓰는 git 명령은 하나도 쓰지 않는다. 알려진 한계: 세션 폴더 자신의 설정이 그 세션의 Claude Code 에게처럼 세션 자신의 폴더를 정하므로, `.claude/settings.json` 의 `additionalDirectories` 에 넓은 폴더(`/` 등)를 적은 저장소는 그 대화의 파일 탭에서 그 폴더 전체를 연다. 다만 ccrc 의 런타임 폴더와 임시 세션 폴더는 빼고, 그 안은 임시 세션 자신의 폴더에서만 연다. 내가 만들지 않은 저장소는 휴대폰에서 그 대화의 파일을 열기 전에 설정을 살핀다.
- **파일 편집.** 휴대폰은 위 파일 규칙이 여는 곳의 파일만 쓴다(홈 폴더 전체는 최근 패스키까지 같은 조건일 때). 그중에서도 1,000,000바이트 이하의 UTF-8 글인 보통 파일이고, 내가 쓸 수 있는 폴더 안에서 내가 쓸 수 있는 파일만 쓴다. 링크는 가리키는 파일도 쓸 수 있을 때 그 파일을 쓰고, 링크는 링크로 남는다. 요청한 경로로도 실제 경로로도 다음은 쓰지 않는다: 비밀 파일, `.git` 폴더 안의 모든 것, ccrc 의 폴더(설정·상태·데이터·런타임·임시 세션)와 서비스 유닛, Claude Code 폴더(`CLAUDE_CONFIG_DIR` 와 `~/.claude`. `~/.claude.json` 은 비밀 파일에 든다), 어느 폴더에 있든 `.claude/settings.json` 과 `.claude/settings.local.json`, VS Code 사용자 폴더, `.vscode/settings.json`, `*.code-workspace`. 이것들은 누가 들어오고 무엇이 돌 수 있는지(허용 기기, 패스키, 터미널, 기본 모드 `bypassPermissions`)를 정하므로 이 컴퓨터에서만 바꾸고 휴대폰은 보기만 한다. 이것들이 링크로 가리키는 파일도 쓰지 않는다. 곧 그 폴더 바로 안의 링크(다른 곳에 둔 설정 파일을 링크로 들인 것)가 가리키는 파일, 파일 위의 폴더나 파일 규칙이 여는 폴더의 `.git`·`.claude/settings*.json`·`.vscode/settings.json` 이 가리키는 파일이다. 그 폴더 더 깊은 곳이나 다른 폴더의 링크, `*.code-workspace` 링크, 이름이 `.git` 이 아닌 저장소 폴더를 가리키는 `.git` 파일은 거슬러 따라가지 않는다. 커널이 FAT(vfat·msdos)·NTFS·SMB 로 알리는 마운트에서는 파일을 짧은 8.3 이름(`CLAUDE~1`, `APP~1.COD`, `ENV~1`)으로도 부를 수 있으므로, 경로에 그런 꼴의 이름이 있으면 무엇을 가리키든 비밀 파일처럼 거절한다. 임시 세션의 파일도 보기만 한다. 편집기는 브로커가 파일을 직접 열고 쓰므로, 보기 화면이 세션 자신의 폴더에서 따르는 그 세션 Claude Code 의 읽기 규칙이 닿지 않는다. 저장은 편집기가 연 바이트의 SHA-256 을 함께 보내고, 브로커는 파일이 아직 그 바이트일 때만 쓴다. 같은 폴더의 임시 파일이 파일의 줄 끝(절반 이상이 CRLF 였으면 모두 CRLF. 섞여 있었으면 편집기가 그렇게 맞춘다고 알린다), BOM, 권한 비트(setuid·setgid·sticky 는 빼고)를 따라 글을 받아 디스크에 닿고, 파일을 한 번 더 확인한 뒤 rename 한 번으로 파일 자리에 들어간다. 파일이 바뀌었으면 HTTP 409 와 함께 지금 파일 내용을 돌려주고, 휴대폰이 합쳐서 그 위에 저장한다. rename 바로 앞에서 브로커는 쥐고 있는 폴더가 지금 어디에 있는지 다시 보고, 확인한 뒤 다른 곳(`.claude` 등)으로 옮겨진 폴더에는 아무것도 쓰지 않는다. 그 다시 보기와 rename 사이의 아주 짧은 틈에 옮겨진 폴더는 여전히 저장을 함께 가져간다. 마지막 확인과 rename 사이에 생긴 바뀜은 잃고, 저장 도중 브로커가 멈추면 그 임시 파일(`.ccrc-save-*.tmp`)이 파일 옆에 남을 수 있고, 한 시간이 지난 것은 그 폴더의 다음 저장이 지운다(네트워크 마운트에서는 지우지 않는다). 파일을 갈아 끼우므로 하드 링크는 끊기고(다른 이름은 옛 내용을 가진다), 파일 주인은 내가 되며 옛 파일의 확장 속성과 ACL 은 따라오지 않는다. 감사 로그는 저장마다 경로·크기·결과를 남기고 내용은 남기지 않는다.
- **파일 관리.** 휴대폰은 위 편집 규칙이 쓰게 하는 곳(홈 폴더 전체는 같은 조건일 때)에서만 파일과 폴더를 만들고, 이름을 바꾸고, 지우고, 되살리며, 파일의 이전 판을 보이고 되돌린다. 요청한 경로와 실제 경로를, 이름 바꾸기는 두 이름을 모두 보고, 지우기도 바꾸기로 본다. 폴더는 링크를 따라가지 않고 다른 파일 시스템에 들어가지 않으면서 안을 살펴(5초 안에 200,000개까지) 비밀이거나 휴대폰이 쓰지 않는 곳에 있는 것이 없을 때만, 새 이름으로도 그럴 때만 이름을 바꾸거나 지운다. 거절은 그런 것이 안에 있다는 것만 알리고 어디인지는 알리지 않는다. 이름을 바꾸거나 지우지 않는 것: 파일을 여는 폴더(세션의 폴더, `fileRoots`, 새 세션을 시작하는 폴더), 홈 폴더, 지금 Claude Code 세션이 돌고 있는 폴더, 이것들을 품은 폴더, `.git`, 바로 안에 `.git` 이 있는 폴더(저장소나 worktree 자신의 폴더), 마운트 지점과 그것을 품은 폴더(휴지통에서 되살리지도 않는다). 임시 세션에서는 아무것도 만들거나 바꾸거나 지우지 않고, 비밀이거나 비밀이 될 이름(`a.txt` 를 `.env` 로, 또는 그 반대)은 거절한다. 링크는 링크 자체를, 규칙이 여는 실제 폴더 안에서 바꾸거나 지운다. 다만 이름이 `.git`·`.claude`·`.vscode` 인 링크와 그런 링크를 품은 폴더는 그대로 두고, 그런 링크가 아직 없는 저장소나 설정을 가리키면 그곳에는 아무것도 만들거나 옮기지 않는다. 브로커는 폴더를 열어 쥐고 그것을 거쳐 일한다. 새로 만드는 것은 이미 있는 것을 갈아 끼우지 않고 umask 가 남긴 권한을 받는다. 이름 바꾸기는 같은 폴더 안에서만 하고 쓰인 이름은 바로 앞에 생긴 것이라도 거절한다(파일은 그 이름이 거절하는 하드 링크로 옮기고, 폴더는 그 이름으로 만든 빈 폴더 자리로 옮긴다). 지우기는 rename 한 번으로 휴지통(`~/.local/state/ccrc/trash`, 0700)에 옮기고 복사하지 않으므로, 다른 파일 시스템에 있는 것은 지우지 않는다. 지운 것은 7일 뒤에 비우고 링크는 링크로 지우며, 그 파일 시스템 밖으로는 나가지 않는다. 되살릴 때 이름이 쓰였으면 비어 있는 이름을 쓰고, 사라진 폴더는 파일을 여는 폴더 안에서만 다시 만든다. ccrc 는 파일을 쓰기 전에 그 내용을 파일의 실제 경로로 남긴다(파일마다 20개, 30일, 모두 합쳐 100MB). 그래서 이름을 바꾸면 따라가고, 지우면 휴지통으로 갔다가 되살리면 돌아온다. 이름을 바꿔 들어간 파일에는 그 이름에 다른 파일이 남긴 판이 보이지 않는다. 다른 곳에서 바꾼 것은 남기지 않는다. git 이 담는 파일의 커밋한 판은 `git cat-file` 로 객체 이름으로 읽는다. 훅·fsmonitor·필터·textconv 를 돌리지 않고, 받아 오지 않으며, 선택적 잠금도 쓰지 않는다. 휴지통과 기록은 ccrc 의 상태라 파일 보기가 열지 않고, 그 기기에 지금 장소의 규칙이 여는 곳에 있는(있던) 것만 보인다. 되살리기는 다시 판단한다. 저장처럼 그 일 바로 앞에서 쥐고 있는 폴더를 다시 보고, 그 사이의 아주 짧은 틈에 옮겨진 폴더는 여전히 그 일을 함께 가져간다. 하드 링크를 만들지 못하는 파일 시스템에서만 확인과 이름 바꾸기·되살리기 사이에 그 이름으로 생긴 파일이 갈아 끼워진다. 폴더를 살펴본 뒤 그 안에 생긴 것은 함께 옮겨진다. 감사 로그는 저마다 경로·크기나 개수·결과를 남기고 내용은 남기지 않는다.
- **휴대폰에서 넣는 파일 루트.** 휴대폰은 최근 패스키(위)가 있을 때만, 그리고 적힌 경로와 실제 폴더(링크를 따라가고 `..` 를 푼 것) 모두가 있는 폴더이면서 `/`, 홈 폴더, 홈 폴더를 담은 폴더, Claude Code 폴더나 ccrc 의 설정·상태·데이터 폴더 또는 그 안이나 그것을 담은 폴더, 비밀 폴더가 아닐 때만 `fileRoots` 에 넣는다. 거절한 까닭은 입력 줄 아래에 보인다. 적힌 경로는 패스키를 묻기 전에, 디스크의 폴더는 그 뒤에 본다. 브로커는 파일을 열 때마다 항목을 다시 판단하므로, 나중에 링크를 넓은 폴더로 바꿔도 그 항목을 빼고 쓸 뿐이다. 네트워크·FUSE 마운트 위 항목은 목록에 보일 때는 경로로만 판단하고, 마운트가 응답하지 않는 동안에는 아무것도 열지 않으며, 그때 넣으려 하면 응답하지 않는다고 거절한다. 바꾼 것은 그때 `config.json` 이 담은 목록 자리에 쓰고 다른 키는 그대로 둔다. 파일이 읽었을 때 그대로일 때만 쓰므로, 그 사이 컴퓨터에서 고친 것은 남는다. 모든 세션이 자기 폴더로 통째로 여는 Claude Code 의 `additionalDirectories` 도 설정 화면에서 폴더를 넣을 때(변경, 되돌리기, 첫 백업) 같은 규칙을 따른다. 다만 아직 없는 폴더는 경로로만 판단한다. 거절한 까닭은 그 목록의 줄에 보이고, 이미 목록에 있는 폴더는 그대로 둔다.
- **HTML 페이지.** 페이지는 출처가 불투명한 격리 프레임에서 열린다. 그래서 앱의 쿠키·저장소·화면에 닿지 못하고 앱을 다른 곳으로 옮기지 못한다(Safari 에서는 뒤로 쓸기처럼 앱의 기록을 거슬러 갈 수는 있다). 스크립트는 돌지만 창이나 대화상자를 열지 못하고 내려받기도 시작하지 못한다. 페이지는 쿠키 없이 받는 `/api/view/<열쇠>/<경로>` 에서 온다. 열쇠는 휴대폰이 받아 가며, 받은 기기와 로그인에서만, 휴대폰이 갱신하는 동안 길어도 2시간까지 통하고, 뷰어가 그 페이지를 떠나면 버린다. 페이지는 세션의 폴더, `fileRoots`, Claude 가 보낸 파일의 폴더 안에서도 자기 폴더와 그 아래만 읽는다. 자기 폴더가 `/`, 홈 폴더, 홈 폴더를 담은 폴더이거나, Claude Code 폴더(`CLAUDE_CONFIG_DIR`, 없으면 `~/.claude`)나 ccrc 의 설정·상태·데이터 폴더 또는 그 안이나 그것을 담은 폴더이면 자기 자신만 읽는다. 다른 곳에서 가져오려는 것은 읽지 않고, 머리 아래 줄이 몇 개인지 알린다. 페이지 안 링크는 앱을 거쳐서만 나가고, 앱은 링크한 파일을 그 파일의 열쇠로 연다. 페이지의 Content Security Policy 는 자기 열쇠 아래의 것만 불러오게 한다. 그래서 API, 다른 열쇠, 다른 사이트에 닿지 못하고 폼도 보내지 못한다. 앱 자신의 정책(`frame-src 'self'`)이 프레임을 다른 사이트로 옮기지 못하게 하고, 브로커는 프레임에는 보기 페이지만 준다. "브라우저로 열기"도 같은 방식으로, 아무것도 돌리지 않는 페이지의 프레임 안에 페이지를 보인다. 웹의 그림·스크립트·스타일·글꼴·미디어는 그 페이지에서 "불러오기"를 누를 때까지 막고, 누른 것은 기억하지 않는다. 누르면 그 사이트들이 페이지의 요청을 보고, 그 스크립트는 페이지가 읽는 것을 읽는다. **페이지는 읽을 수 있는 것을 "불러오기" 전에도 밖으로 보낼 수 있다.** 스크립트는 Content Security Policy 가 다루지 않는 길(WebRTC 등)로 웹에 닿고, 페이지가 채운 웹 링크는 한 번 누르면 나간다. 그래서 여는 페이지가 드러낼 수 있는 범위를 정하는 것은 막기가 아니라 페이지의 폴더다. 믿지 못하는 페이지는 개인 자료가 없는 폴더에서만 연다.
- **다른 곳에서 연 세션.** 휴대폰의 글은 그 세션 자신의 수신 소켓으로만 다른 프로그램의 세션에 닿는다. 그 소켓은 내 것이어야 하고, 나만 열 수 있는 폴더에 있어야 하며, 메시지마다 보내기 전에 확인한다. 글은 Claude Code 가 자기 세션들에 알리는 peer 토큰과 함께 다른 세션의 메시지로 간다. 그래서 그런 메시지에 대한 Claude Code 의 규칙이 적용된다. 아무것도 승인하지 않고, 명령을 실행하지 않고, 설정을 바꾸지 않는다. 권한 요청을 건너뛰는 세션은 그 메시지를 보류한다.
- **임시 세션.** Claude Code 는 세션 자신의 빈 폴더(메모리인 `$XDG_RUNTIME_DIR` 아래, 또는 디스크인 `/tmp` 아래)에서 자기만의 Claude Code 폴더(`CLAUDE_CONFIG_DIR`)로 시작한다. 그래서 규칙이 복사해 넣지 않는 한 내 설정·훅·플러그인·MCP 서버·지침·기억을 읽지 않고, 대화 기록도 그 폴더에 남는다. 파일 도구는 작업 폴더 밖을 읽거나 쓰지 못하고(`blockReadsOutsideWorkingDirectories`, `blockWritesOutsideWorkingDirectories`), 명령은 Claude Code 샌드박스 안에서만 돌며 빠져나갈 길이 없고(`allowUnsandboxedCommands: false`), 로그인 정보가 있는 폴더는 명령에 보이지 않는다. 샌드박스가 가리는 홈 폴더 말고도, 명령은 내 모든 프로그램이 함께 쓰는 곳을 보지 못한다. 런타임 폴더(`$XDG_RUNTIME_DIR`, 다른 임시 세션이 있는 곳), `/tmp`, `/var/tmp` 다. Claude Code 자신의 임시 파일은 세션 폴더(`TMPDIR`)로 간다. 명령은 브로커의 Node.js 와, 내 `PATH` 에서 홈 폴더 안에 있는 폴더를 읽기만으로 본다(로그인 정보·Claude Code·ccrc 폴더나 비밀을 담거나 그 안에 있는 폴더는 빼고). 그래서 `node`·`npm` 과 내 도구가 돈다. 명령의 망 프록시는 이 컴퓨터(`localhost`, 루프백, 이 컴퓨터의 주소)에 닿지 않는다. 세션에 준 폴더는 제자리에서 읽고, 그 안의 비밀 파일·`HANDOFF.md`·기억 폴더는 대소문자와 상관없이 이름으로 막고, git 이 막은 파일을 담고 있는 폴더는 `.git` 도 가린다. 내 Claude Code 폴더와 ccrc 의 폴더는 늘 막는다. 세션의 지침은 자기 규칙으로 시작한다. 내 지침의 복사본은 있어야 할 곳(내 지침은 Claude Code 폴더, 폴더 지침은 준 폴더)에서만 읽고, 링크·막은 이름·Claude Code 의 세션 기록은 읽지 않는다. 고쳐 보는 폴더에는 세션 자신의 층을 같은 경로에 얹는다. 이 층은 bwrap 이 만드는, 세션의 프로세스만 보는 사용자·마운트·프로세스 네임스페이스 안에 있고, Claude Code 가 시작할 때는 아무 권한(capability)도 남지 않는다. 세션은 층을 고치고 원래 폴더는 그대로 남는다. Claude Code 와 런처는 고쳐 보는 폴더나 세션 자신의 폴더에 있는 프로그램을 돌리지 않는다. `PATH` 에는 그런 폴더도 상대 경로도 넣지 않고, 다른 환경 변수도 그 안을 가리키지 않으며, Claude Code 가 고쳐 보는 폴더 안에 있거나, 내 셸의 시작 파일이 고쳐 보는 폴더 안에 있거나 그 폴더를 거쳐 가면 세션이 시작하지 않는다. Claude Code 가 시작 파일을 샌드박스 밖에서 돌리기 때문이다. 파일은 세션의 Claude Code 가 멈춘 뒤에만 세션 밖으로 나가고(꺼내기, 적용, diff, 패치), 가는 길에 링크를 따라가지 않고 읽는다. 바뀐 것은 내가 휴대폰에서 파일마다 적용할 때만 원래 폴더에 들어간다. 링크, 링크된 폴더를 거치는 것, `.git` 의 파일은 적용하지 않고, 그사이 원래 폴더에서 바뀐 파일은 내가 우길 때만 적용한다. 세션 폴더는 끝내고 지울 때, 또는 다음 부팅 때 사라진다. 브로커는 시작할 때 나만 쓸 수 있는 바탕 폴더에서, 자기가 만든 모양과 규칙 그대로인 세션만 다시 올린다. 남는 것과 못 막는 것:
  - 대화는 보통 세션처럼 Anthropic 서버로 간다. 임시 세션은 이 컴퓨터에 남기지 않는 기능이다.
  - 공유 자격 증명 폴더의 `usage-cache.json`(사용량 숫자)이 갱신된다.
  - 브로커 로그에는 세션 ID 와 시작·끝, 파일을 꺼내거나 적용했다는 것만 남는다. 내용·제목·경로는 남기지 않는다. 브로커 콘솔(서비스 journal)에는 세션 ID 와 띄운 Claude Code 를 적은 줄이, `remote-activity.json` 에는 세션 ID 가 남는다.
  - 메모리(tmpfs)는 RAM 이 모자라면 스왑으로 갈 수 있다. 세션이 쓰는 공간은 15초마다 재므로, 두 번 재는 사이에 세션이 메모리 자리(데스크톱과 함께 씀)를 채울 수 있다. 그러면 그 턴은 멈춘다.
  - 인터넷을 허용하면 명령이 밖으로 보낼 수 있고, 명령이 청하는 호스트마다 나에게 묻는다. 내 네트워크의 다른 기기도 묻는 대상이다. 이 컴퓨터에만 닿지 않고, 이 컴퓨터를 주소로 청하면 묻지 않고 거절한다.
  - 사용자가 붙여 넣거나 첨부한 것은 대화에 들어간다. 첨부는 보내자마자, 보내기 전에 빼면 바로 ccrc 첨부 폴더에서 지운다. 첨부한 채 페이지를 닫으면 24시간까지 남는다.
  - 막기는 이름으로 한다. 막은 파일의 다른 사본(백업, 다른 이름의 파일, 지금은 git 이 담지 않는 파일의 git 기록)은 막지 않는다.
  - 명령은 Claude Code 샌드박스가 git 을 위해 보여 주는 `~/.gitconfig`(이름과 메일)와 위의 도구 폴더를 읽기만으로 본다.
  - MCP 를 켜면 내 MCP 서버는 샌드박스 밖에서 돌고, 그 도구가 하는 일은 세션 규칙을 따르지 않는다.
  - Claude Code 는 시작할 때마다 내 셸의 시작 파일을 샌드박스 밖에서 돌린다. 시작 파일이 다시 읽거나 돌리는 것이 고쳐 보는 폴더 안에 있으면(`~/.cargo` 를 고쳐 보는 동안의 `~/.cargo/env` 처럼) 세션이 바꿔 둔 대로 돈다.
  - 명령은 System V 공유 메모리·메시지 큐를 내 다른 프로그램과 함께 쓰고(폴더를 고쳐 보는 세션은 따로 쓴다), 브로커의 세션 키링이 담거나 잇는 커널 키(systemd 아래서는 내 사용자 키링)를 쓸 수 있다.
- **감사 로그.** 로그인, 실패한 로그인, 거부된 기기(주소마다, 주소가 없는 요청은 까닭마다 1분에 한 줄, 주소가 256개를 넘으면 그 밖의 주소는 모아 한 줄, 거부한 요청 수와 함께), 보낸 메시지, 답, 모드와 모델 변경, 파일 읽기와 저장, 읽은 git 변경과 커밋 diff(세션 폴더 아래의 저장소이면 그 저장소와 함께), 곁질문, 대화 내보내기, 새 세션, 갈래, VS Code 로 넘긴 일과 VS Code 가 닫힌 뒤 브로커가 이어 간 턴, 휴대폰에서 바꾼 `vscodeArchive`·`continueAfterVscode`, MCP 로그인(서버 이름만. 마지막에 돌아오는 주소는 남기지 않는다), 패스키 등록·확인·거부·삭제, 휴대폰이 넣거나 빼거나 거절당한 `fileRoots` 폴더(거절은 까닭과 함께. Claude Code 의 `additionalDirectories` 에서 거절당한 폴더도), 연(연 폴더와 함께) 터미널, 붙고 닫은(누가 또는 왜, 얼마나 돌았는지, 들어가고 나온 바이트) 터미널과 거절된 터미널을 `audit.jsonl` 에 남긴다. 메시지 내용과, 터미널에 친 것이나 터미널이 보인 것은 남기지 않는다.
- **로컬 소켓.** 래퍼 소켓과 터미널 호스트 소켓은 내 소유의 0700 폴더 안에 있고 0600 이다. 양쪽 모두 이를 확인하고, 어느 것도 `/tmp` 같은 공용 폴더로 물러서지 않는다.
- **비밀.** API 키는 브로커 세션의 Claude Code 에 `ANTHROPIC_API_KEY` 로만 넘긴다. 로그, 감사 로그, 화면, API 답에는 쓰지 않는다. 알림에는 세션 제목과 요청 종류, 그리고 앱 아이콘이 세는 세션의 id 만 담는다. 그 기기에서 "도구 이름 표시"를 켜면 도구나 파일 이름, Claude 가 보낸 알림의 글도 담는다.
- **휴대폰의 사본.** 컴퓨터가 꺼져 있거나 닿지 않을 때도 최근 대화를 읽을 수 있게, 휴대폰은 마지막으로 보여 준 대화 몇 개의 끝부분을 브라우저 저장소(IndexedDB, 하나에 최대 160KB)에 두고, 앱 자체는 서비스 워커 캐시에 둔다. 몇 개를 둘지는 휴대폰 설정이다(계정과 보안 > "자동 저장 개수", 0–20, 기본 5). 길게 누르면 나오는 메뉴나 대화 메뉴 > 더 보기의 "오프라인 저장 켜기"로 고정한 세션은 열 개까지 그와 따로 남고, 고정할 때 곧바로, 그리고 열 때마다 다시 저장한다(하나에 최대 400KB). 어느 세션을 고정했는지는 제목·폴더와 함께 브라우저의 로컬 저장소에 둔다. 설정 > 계정과 보안 > "오프라인 저장 목록"이 휴대폰에 둔 것을 크기와 함께 보여 주고, 하나씩 또는 모두 지우거나 고정을 푼다. 다시 저장하는 대화는 지난 사본이 그 앞에 가졌던 부분까지 이어 담는다. 사본에는 오간 말과 도구 호출의 이름·요약이 들어간다. 도구 입력과 출력, diff, 명령 출력, thinking, 사진은 넣지 않는다. 사본은 읽기 전용으로만 보이고, 휴대폰의 로그인이 활동 없이 이어질 동안만 보인다(브로커가 받은 휴대폰의 마지막 요청이나 메시지부터 `leaseIdleMinutes` 에서 1분을 뺀 시간). 패스키를 쓰면 다음 확인 때보다 오래 보이지 않는다. 컴퓨터에서 이 시간들이 바뀌면(`leaseIdleMinutes`, `passkeyHours`, `ccrc passkey` 로 마지막 패스키를 지움) 연결된 휴대폰은 바로 안다.
  사본을 지우는 때: 로그아웃할 때, 그 시간이 다 됐을 때(사본을 보고 있는 화면에서도), 패스키로 로그인을 확인해야 할 때, 비밀번호가 바뀌었을 때 곧바로(휴대폰에서 바꾸거나, 휴대폰이 연결된 동안 `ccrc passwd` 로 바꿨을 때). 그 밖에는 휴대폰이 다음에 컴퓨터에 닿아 로그인이 끝났거나(`ccrc logout`, 다른 곳의 로그인) 비밀번호가 바뀌었거나 기기가 더는 허용되지 않음을 알게 될 때 지운다. 지울 때마다 고정도 함께 지운다. 휴대폰 설정(계정과 보안 > "대화를 휴대폰에 저장", 기본 켬)에서 끄면 사본도 지운다. 컴퓨터에 닿지 못하는 잃어버린 휴대폰은 그 시간이 다 될 때까지 잠금을 푼 사람에게 사본을 보여 준다. 컴퓨터에서 `ccrc logout` 을 실행하고, 휴대폰 잠금에 기댄다. 그 휴대폰을 `allowedDevices` 에서 빼면 그 휴대폰의 로그인도 끝나 앱의 열린 창이 닫히고, 알림도 멈춘다. 브로커가 그 기기의 구독을 지우므로, 다시 허용한 뒤에는 그 기기에서 다시 로그인하고 알림을 새로 켠다.

### 컴퓨터 밖으로 나가는 것

- **Claude Code** 는 늘 하던 대로 Anthropic API 와 통신한다. ccrc 는 여기에 아무것도 더하지 않는다.
- **새 릴리스 확인:** 브로커가 시작하고 1분 뒤, 그 뒤로 하루 한 번, 업데이트를 받는 저장소(기본은 GitHub)에 `git ls-remote` 를 한다. GitHub 는 컴퓨터의 주소와 시각을 본다. ccrc 는 버전이나 식별자를 보내지 않는다. `updateCheck: false` 로 끄고, `updateNotify: false` 는 알림만 끈다.
- **알림**은 휴대폰의 푸시 서비스(Apple 또는 Google)를 거치며 종단 간 암호화된다. 세션 제목과 요청 종류("도구 이름 표시"를 켜면 위에서 말한 이름과 Claude 의 글도), 그리고 읽지 않았거나 답을 기다리는 세션의 id 를 담는다. 휴대폰은 이 id 로 더는 필요 없는 알림을 닫는다. 알림마다 휴대폰이 ccrc 를 연 주소(`https://<machine>.<tailnet>.ts.net:8443`)도 브로커의 연락처(VAPID `sub`)로 푸시 서비스에 간다. 그래서 Apple 이나 Google 은 이 컴퓨터의 tailnet 이름을 본다.
- **Tailscale** 은 자기 조정 서버와 따로 연결을 유지한다. 휴대폰과 브로커 사이의 통신은 tailnet 안에 머문다.
- **휴대폰**은 마지막으로 보여 준 대화들의 끝부분 사본을 둔다(위의 "휴대폰의 사본" 참고).
- **파일 뷰어의 HTML 페이지**는 "불러오기"를 누르기 전에는 웹에서 그림·스크립트·스타일·글꼴을 불러오지 않는다. 누르면 휴대폰이 페이지가 적은 사이트에서 그것들을 받는다. 페이지의 스크립트는 그래도 자기 폴더에서 읽은 것을 WebRTC 로, 또는 내가 누르는 웹 링크로 보낼 수 있다(위의 "HTML 페이지" 참고).
- **설치와 업데이트**는 GitHub, nodejs.org, npm 레지스트리에서 받는다.

취약점은 [SECURITY.ko.md](SECURITY.ko.md) 에 적힌 대로 알린다.

## VS Code 래퍼의 알려진 빈틈

- 래퍼가 설정되면 확장은 "다른 곳에서 아직 열려 있음" 확인을 건너뛴다. ccrc 는 위에서 말한 대로 이를 메운다. 쉬고 있는 탭의 세션은 옮겨 오고, 아니면 이름 붙은 복사본으로 열리며 이를 알리는 줄이 뜬다. ccrc 는 먼저 물을 수 없으므로 확장의 "Open here anyway" 는 나오지 않는다. 세션이 떠난 탭은 다시 열 때까지 대화를 그때 모습 그대로 보여 준다.
- VS Code 가 도구 호출 도중에 닫힌 뒤 브로커나 다시 불러온 창에서 이어 가는 턴은 그 호출을 처음부터 다시 돌린다. 창을 다시 불러온 뒤 VS Code 가 하는 것과 같다. 그래서 반쯤 돌다 끊긴 명령(마이그레이션 같은)은 두 번 돈다.
- 휴대폰에서 VS Code 로 세션을 넘기는 동안 붙잡힌 도구 호출은 휴대폰에서 시작하지 않고, VS Code 에서 이어 가는 턴이 그 호출을 다시 낸다. 그래서 그 호출에는 사용자의 PreToolUse 훅이 두 번 돈다.
- Plan 모드로 끝난 대화를 다시 열면 Plan 모드가 돌아오지 않는다.
- `claudeCode.useTerminal` 을 켜면 VS Code 는 래퍼를 쓰지 않는다. 그런 세션은 휴대폰의 글을 다른 세션의 메시지로만 받는다([다른 곳에서 연 세션](#다른-곳에서-연-세션) 참고).
- 휴대폰에서 바꾼 모델은 다음 답부터 VS Code 의 모델 선택에 보인다. 휴대폰에서 대기열에 넣은 메시지는 Claude Code 가 받아들인 뒤에 VS Code 에 보인다.
- Claude Code 의 대화상자는 휴대폰에도 보인다. 거절 대화상자(대체 모델로 계속하거나 메시지를 고친다)와 Auto 모드의 과금 안내는 ccrc 0.8 이상의 래퍼를 거쳐 휴대폰에서 답한다. 사용 크레딧 동의는 과금에 관한 선택이라 VS Code 에서만 답한다. VS Code 는 자체 실험 기능이 켜져 있지 않으면 거절 대화상자를 스스로 닫고, 그러면 휴대폰의 카드도 사라진다.
- Claude Code 가 다른 세션에서 온 메시지를 보류하면(전달할지 묻는다) 휴대폰에 카드가 뜨고, 거기서 전달하거나, 그 대화에서는 그런 메시지를 항상 전달하게 하거나, 버린다. VS Code 세션에서는 ccrc 0.8.6 이상의 래퍼가 있어야 하고, 카드에 메시지 내용은 보이지 않는다. VS Code 가 Claude Code 에 내용을 달라고 하지 않고, 스스로도 메시지를 보류했다는 것만 알리기 때문이다.
- 휴대폰에서 MCP 서버에 로그인하면 로그인 페이지가 휴대폰에서 열린다. 마지막 페이지는 Claude Code 가 컴퓨터의 `localhost` 로 보내는 리디렉트인데, 휴대폰은 이를 열 수 없다. 그래서 그 주소를 MCP 시트에 다시 붙여 넣는다.
- 다음은 ccrc 0.8 이상의 래퍼가 있어야 한다: 휴대폰에서 하는 곁질문, 카드와 에이전트 지도의 "백그라운드 실행", Claude Code 가 보는 그대로의 변경 사항 시트 "git 전체", 세션 자신의 Claude Code 가 주는 사용량 원인, 다시 연결한 브로커가 받는 최신 "/" 목록, 휴대폰에서 하는 MCP 로그인, 쉬는 탭에서 세션 옮겨 오기, PushNotification 이 휴대폰에 닿았다고 Claude 에게 알리기. 업데이트 전에 연 탭은 다시 열 때까지 옛 래퍼를 쓴다. 휴대폰에서 한 곁질문은 VS Code 의 곁질문 패널에 보이지 않는다.
- ccrc 를 손으로 지울 때는 파일보다 VS Code 설정을 먼저 지운다(`ccrc uninstall` 은 그렇게 한다).

## 한계

- 앱의 언어는 앱 자신의 화면에만 적용된다. Claude, Claude Code, 세션이 쓴 글(답, 도구 출력, Claude Code 의 메시지, 세션 이름)은 쓴 그대로 보인다. 영어 알림은 사용 한도가 풀리는 시각을 미국식(4:00 PM)으로 쓴다. 브로커는 휴대폰의 언어는 알지만 지역은 모르기 때문이다.
- systemd 가 있는 리눅스만 된다. macOS, WSL, VS Code Remote-SSH 는 안 된다(원격 창은 래퍼 설정을 비워야 한다. [VS Code](#vs-code) 참고). VS Code 설정은 `~/.config/Code` 에서, 확장은 `~/.vscode/extensions` 에서 찾는다. Microsoft 빌드가 두는 곳이다. Insiders, VSCodium, Code - OSS(Arch 의 `code` 패키지. Arch 에서는 `visual-studio-code-bin` 을 쓴다)는 안 된다. 다른 빌드면 setup 이 `vscode` 단계를 건너뛴다.
- 컴퓨터 하나에 사용자 한 명, 원격 로그인은 한 번에 하나.
- 휴대폰에서 보내는 메시지는 새 세션과 갈래의 첫 메시지도 100,000자까지다. 더 긴 글은 파일로 첨부한다.
- 세션은 컴퓨터에서 돌기 때문에 컴퓨터가 켜져 있고 온라인이어야 한다. 그렇지 않을 때 휴대폰은 마지막으로 보여 준 대화의 읽기 전용 사본만 보여 준다. 터미널이나 다른 프로그램에서 연 세션은 휴대폰의 글을 다른 세션의 메시지로만 받는다. 그 세션의 요청, 모델, 모드, 턴은 그쪽에 남는다.
- `apiKey` 모드에서 Claude 가 브로커 세션에서 실행하는 명령(예: Bash 도구)은 Claude Code 의 환경을 물려받으므로 키를 읽을 수 있다.
- 승인할 요청에 65,536자를 넘는 글(명령, 쓸 파일 등)이 있으면 휴대폰에는 앞부분만 보이므로 휴대폰에서는 거부만 할 수 있다. VS Code 세션의 요청은 VS Code 에서 승인할 수 있고, 브로커 세션의 요청은 거부해야 한다(Claude 에게 나눠 하라고 한다).
- 큰 폴더를 준 임시 세션은 명령마다 늦게 시작한다. Claude Code 샌드박스가 명령마다 그 폴더를 막는 이름 하나에 한 번씩 훑기 때문이다(시험한 컴퓨터에서 파일 23만 개에 약 5초, 120만 개에 약 25초). 여러 프로젝트를 담은 폴더보다 필요한 폴더만 준다.
- VS Code 의 텔레메트리 설정이 꺼져 있으면 Claude Code 확장(2.1.312 이상)은 Claude 를 `DISABLE_TELEMETRY=1` 로 띄운다. 그러면 Claude 는 기능 플래그를 받지 않아 PushNotification 도구가 없고, 그 세션은 Claude 의 알림을 휴대폰에 보내지 않는다. 브로커 세션은 보낸다.
- 설치 프로그램은 새것이다. ccrc 는 Ubuntu 24.04 에서 매일 써 왔다. 2026-10-18 에 GitHub 의 `install.sh` 로 Ubuntu 24.04 의 기존 0.6 위에 v0.7.0 을 설치했다. setup 은 설정, 휴대폰 알림, `tailscale serve` 를 그대로 두고 서비스와 VS Code 래퍼만 설치본으로 옮겼다. 다른 배포판(Debian, Fedora, Arch, openSUSE)과 새 컴퓨터에는 아직 설치해 보지 않았다.

## 개발

```bash
git clone https://github.com/rjs0429/ccrc.git && cd ccrc
npm ci
npm run build        # 웹 앱(브로커가 제공)과 VS Code 래퍼의 중계기
npm run typecheck
npm test             # 브로커 단위 시험
npm run dev -w web   # Vite 개발 서버, :8737 의 브로커로 프록시
bin/ccrc serve
```

`bin/ccrc` 와 `bin/ccrc-wrapper` 는 Node.js 22.18 이상을 `CCRC_NODE`, `<dataDir>/node/bin/node`, 설치본이 기록한 Node, `PATH` 순서로 찾는다. 없으면 `ccrc` 는 오류로 멈추고, 래퍼는 Claude Code 를 바로 돌리며 `wrapper.log` 에 남긴다. 데스크톱에서 띄운 VS Code 와 서비스는 `PATH` 에 Node.js 가 없을 때가 많다. 그러니 체크아웃에서는 링크를 만든다: `mkdir -p ~/.local/share/ccrc && ln -s /path/to/node-v22 ~/.local/share/ccrc/node`. 브로커는 TypeScript 소스에서 바로 돈다(Node 의 type stripping). 래퍼는 빌드한 중계기가 소스보다 새것인 동안 그것을 쓴다.

체크아웃에서 `bin/ccrc setup` 을 돌리면 서비스와 VS Code 가 그 체크아웃을 가리킨다. `deploy/install-service.sh` 는 서비스 단계만 돌리므로 서비스만 바꾸고 VS Code 는 바꾸지 않는다. 설치본에서 커밋을 시험하려면 `ccrc update --from <repo>[@<ref>]` 를 쓴다.

GitHub Actions 는 `main` 과 `dev` 로 push 할 때와 pull request 에서 Node.js 22 로 같은 `npm ci`, 타입 검사, 시험, 빌드를 돌린다(`.github/workflows/ci.yml`).

설정 키, 상태 파일, 외부 도구, 경로를 더하는 변경은 `ccrc setup`, `broker/src/config.ts` 의 migrate, 이 README, CHANGELOG 의 Unreleased 절을 함께 고친다. 시험 자료에는 예시 값(`100.64.0.x`, `*.example.ts.net`, `/home/user`)만 쓴다.

휴대폰 앱의 화면 글은 `t()`(`web/src/i18n`)로 한국어로 쓰고, 그 한국어 문장이 `web/src/i18n/en/` 에 있는 영어의 키다. 같은 문장에 자리마다 다른 영어가 필요하면 `tc()` 를 쓴다(모듈 맨 위 표에서는 `kc()`). `npm test` 는 이것들 밖에 남은 한국어와 영어가 없는 문장에서 실패하고, `node broker/test/i18n-scan.ts` 가 그 목록을 보인다.

`README.md`, `CHANGELOG.md`, `SECURITY.md` 를 고치면 같은 커밋에서 한국어판(`README.ko.md`, `CHANGELOG.ko.md`, `SECURITY.ko.md`)도 고친다.

## 버전

ccrc 는 [Semantic Versioning](https://semver.org) 을 따른다. 1.0 전에는 새 기능 단계나 호환되지 않는 변경이 MINOR 를, 고침이 PATCH 를 올린다. 릴리스는 `main` 의 annotated 태그이고, 태그는 절대 옮기지 않는다. 호환 약속은 명령, 포트, 최소 Node.js, VS Code 설정 한 줄, 래퍼 프로토콜(`LINK_VERSION`), 설정·상태 형식을 덮는다. 이 약속을 깨는 변경은 [CHANGELOG.ko.md](CHANGELOG.ko.md) 의 "호환성 깨짐"(영어판은 "Breaking")에 할 일과 함께 적고, `ccrc update` 는 묻기 전에 영어판의 그 줄을 보여 준다.

## 릴리스

릴리스 태그마다 [Releases 페이지](https://github.com/rjs0429/ccrc/releases)에 GitHub Release 가 있다. 거기에는 그 버전의 CHANGELOG 절(영어), 그 버전으로 설치하거나 업데이트하는 명령, 바로 앞 릴리스부터 바뀐 것으로 가는 링크가 있다. Release 는 자동으로 만든다. 태그를 push 하면 `.github/workflows/release.yml` 이 `scripts/sync-releases.sh` 를 돌린다(본문은 `scripts/release-notes.sh` 가 만든다). `-` 가 든 태그(`v0.8.0-rc.1`)는 pre-release 가 되고, 나머지 중 가장 높은 태그에 latest 표시가 붙는다. `main` 으로 push 하거나 워크플로를 손으로 돌리면, 실패한 실행이 빠뜨린 Release 를 채운다. 이미 있는 Release 는 건드리지 않는다. Release 에는 GitHub 의 소스 압축 말고는 파일이 없다. `install.sh` 와 `ccrc update` 는 태그에서 ccrc 를 내 컴퓨터에 빌드한다.

0.7.2 부터 릴리스 태그는 저장소 루트의 `.ccrc-allowed-signers` 에 적힌 SSH 키로 서명한다. 워크플로는 태그 서명이 그 파일과 맞을 때만 Release 를 만든다. 그 파일은 태그가 가리키는 커밋의 것이므로, 이 확인은 저장소에 태그를 push 할 수 있는 사람을 막지 못한다. 설치본을 지키는 것은 `ccrc update` 다. 태그마다 설치본 자신의 파일 사본으로 확인한다(아래).

### 릴리스 확인하기

clone 한 저장소에서, OpenSSH 의 `ssh-keygen` 이 설치돼 있으면 이렇게 확인한다.

```bash
git fetch --tags
git -c gpg.ssh.allowedSignersFile=.ccrc-allowed-signers verify-tag v0.7.2
```

`Good "git" signature for 79899760+rjs0429@users.noreply.github.com with ED25519 key SHA256:7tvRIQuI7tARS7iihd3ezgTJycbqrIN8E9TPofkuAAw` 를 출력하고 0 으로 끝나야 한다. 서명이 없거나 파일에 없는 키로 서명한 태그는 실패한다. 이 줄이 나오는지 꼭 본다. OpenPGP 서명이면 git 은 파일이 아니라 내 GnuPG 키링으로 확인하기 때문이다(`ccrc update` 와 릴리스 워크플로는 SSH 서명만 받는다). 파일은 clone 에 딸려 오므로, 그 키를 작성자 GitHub 계정의 서명 키(<https://api.github.com/users/rjs0429/ssh_signing_keys>)와 비교한다. GitHub 도 태그에 Verified 를 표시한다. git 설정의 `gpg.ssh.program` 이 서명만 하는 프로그램이면 명령에 `-c gpg.ssh.program=ssh-keygen` 을 더한다.

`ccrc update` 는 0.7.2 부터 이 확인을 스스로 한다. 0.7.2 이상의 설치본에는 `.ccrc-allowed-signers` 가 있고, `ccrc update` 는 태그를 파일 없이 받아 설치본 자신의 파일 사본으로 확인하고, 통과한 뒤에 파일을 꺼내 빌드하며, 통과하지 못하면 멈춘다. 그 사본은 `current` 가 가리키는 버전의 것이고, 없으면 돌고 있는 버전의 것이다. 둘 다 없거나 그 파일이 비었거나 읽을 수 없으면 확인 없이 업데이트하지 않고 멈추고, 파일을 되살리는 명령을 알려 준다. 서명이 맞아야 하고, 태그는 받아 온 그 이름으로 서명돼 있어야 하며(서명된 옛 릴리스를 새 이름으로 내밀면 통과하지 못한다), 사본은 태그가 가리키는 커밋이어야 한다. 그 버전의 사본이 이미 `versions/` 에 있으면 쓰기 전에 같은 확인을 하고, 통과하지 못하면 태그를 다시 받는다. git 은 git 설정의 `gpg.ssh.program` 이나 `gpg.minTrustLevel` 과 상관없이 `PATH` 의 `ssh-keygen` 과 그 파일만으로 확인한다. `ccrc update` 는 자기가 돌리는 모든 프로그램의 `PATH` 에서 빈 항목과 상대 항목(`.`, `node_modules/.bin`)을 빼므로 `PATH` 의 절대 경로 폴더만 센다. 0.7.1 이하에서 0.7.2 로 가는 업데이트는 확인하지 않는다. 그 버전들에는 그 파일이 없기 때문이다. 원하면 위처럼 `v0.7.2` 를 손으로 확인한다. `ssh-keygen` 이 없으면 0.7.2 이상의 `ccrc update` 는 확인하지 못해 멈추고, 설치하는 명령을 알려 준다. `install.sh` 는 다른 기본 도구와 함께 `ssh-keygen` 을 설치하고(끝내 없으면 경고하고 계속한다), `ccrc setup` 은 없으면 경고한다. OpenSSH 8.2 보다 오래된 `ssh-keygen` 도 SSH 서명을 확인하지 못한다. 이때 `ccrc update` 는 그렇다고 알리고 멈추며, `ccrc setup` 은 미리 경고한다.

## 라이선스와 Anthropic 약관

ccrc 는 [MIT 라이선스](LICENSE)를 따른다.

ccrc 는 Claude Code 나 Claude Agent SDK 를 포함하지 않는다. Claude Code 는 오픈 소스가 아닌 Anthropic 의 소프트웨어이고, ccrc 는 사용자가 설치한 확장과 CLI 를 고치지 않고 돌린다. `npm ci` 는 Anthropic 의 약관에 따라 npm 에서 `@anthropic-ai/claude-agent-sdk` 를 받는다. ccrc 를 거쳐 Claude Code, Agent SDK, Claude 를 쓰는 일은 사용자와 Anthropic 사이의 계약(Consumer Terms 또는 Commercial Terms)과 [Usage Policy](https://www.anthropic.com/legal/aup)를 따른다. [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) 참고. Claude 와 Claude Code 는 Anthropic 의 상표이며, 여기서는 ccrc 가 무엇과 함께 동작하는지 말하려고만 쓴다.
