# 보안 정책

[English](SECURITY.md) | 한국어

## 지원하는 버전

보안 고침은 가장 새 릴리스에 들어간다. 1.0 전에는 가장 최근 minor 버전만 지원한다. `ccrc update` 로 업데이트한다.

| 버전 | 지원 |
|---|---|
| 0.7.x | 예 |
| 0.6 이하 | 아니요 |

## 취약점 알리기

취약점은 GitHub 의 비공개 취약점 신고(private vulnerability reporting)로 알린다. 저장소의 **Security** 탭을 열고 **Report a vulnerability** 를 고른다(<https://github.com/rjs0429/ccrc/security/advisories/new>). 공개 이슈로 올리지 않는다.

찾은 것, ccrc 버전(`ccrc version`), 재현 단계를 적는다. 실제 tailnet 이름, 주소, 비밀번호, API 키는 빼고 적는다. ccrc 는 한 사람이 만드는 프로젝트라 답이 늦을 수 있다. 고침은 GitHub 보안 권고(security advisory)와 함께 patch 버전으로 낸다.

## 범위

대상: 브로커, 휴대폰 웹 앱, VS Code 래퍼, `install.sh`, `ccrc setup`, `ccrc update`, `ccrc uninstall`. 예를 들면 기기 허용 목록·로그인·패스키 확인을 통과하는 것, 세션 폴더와 `fileRoots` 밖의 파일이나 비밀 파일을 읽는 것, 파일 뷰어의 HTML 페이지가 앱의 쿠키·저장소·API 에 닿거나 자기 폴더 밖을 읽거나(그 폴더가 홈 폴더이거나 그것을 담을 때, 또는 Claude Code 폴더나 ccrc 의 폴더이거나 그 안이거나 그것을 담을 때 자기 말고 다른 것을 읽거나) 창을 여는 것, 원격으로 세션을 `bypassPermissions` 로 바꾸는 것, 이 컴퓨터의 다른 사용자가 래퍼 소켓에 닿는 것이다. 페이지가 자기 폴더에서 읽을 수 있는 것을 밖으로 보내는 것(WebRTC 로, 또는 페이지가 채운 웹 링크를 내가 눌러서)은 알려진 한계이고, README 의 "HTML 페이지"에 적었다.

임시 세션도 대상이다. 임시 세션이 작업 폴더와 받은 폴더 밖을 읽거나 쓰는 것, 막은 파일·로그인 정보·내 Claude Code 폴더를 읽는 것, 고쳐 보는 폴더를 내가 한 적용 말고 다른 길로 바꾸는 것, 적용이나 꺼내기가 정한 폴더 밖이나 링크를 거쳐 쓰는 것, 아래에 적은 것 말고 컴퓨터에 남기는 것이 그 예다. 남는 것과 못 막는 것(README 에도 적었다):

- 대화는 보통 세션처럼 Anthropic 서버로 간다. 임시 세션은 이 컴퓨터에 남기지 않는 기능이다.
- 공유 자격 증명 폴더의 `usage-cache.json`(사용량 숫자)이 갱신된다.
- 브로커 로그에는 세션 ID 와 시작·끝, 파일을 꺼내거나 적용했다는 것만 남는다. 내용·제목·경로는 남기지 않는다.
- 메모리(tmpfs)는 RAM 이 모자라면 스왑으로 갈 수 있다.
- 인터넷을 허용하면 명령이 밖으로 보낼 수 있다.
- 사용자가 붙여 넣거나 첨부한 것은 대화에 들어간다.

임시 세션이 기대는 Claude Code 자신의 샌드박스와 읽기·쓰기 규칙은 Anthropic 의 것이다. ccrc 탓이 아닌 우회는 Anthropic 에 알린다.

대상이 아닌 것: Claude Code, Claude Agent SDK, VS Code 확장(Anthropic 에 알린다. <https://code.claude.com/docs/en/legal-and-compliance> 참고), Tailscale, 그리고 이미 내 컴퓨터에 나로 로그인한 사람이 있어야 하는 공격.
