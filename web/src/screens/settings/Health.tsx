import { useEffect, useState, type ReactNode } from "react";
import { LOCAL_NAMED_DETAIL, REMOTE_SSH_DETAIL, SEND_FILES_CLI, SERVE_TCP_DETAIL, TEMP_NO_SANDBOX, TEMP_NO_TRYOUT, TEMP_READY, type DoctorCheck, type HealthInfo, type UpdateInfo } from "../../../../broker/src/admin-protocol.ts";
import { request } from "../../api.ts";
import { Failed } from "../../components/sheets/parts.tsx";
import { StaleBand } from "../../components/terminal/Stale.tsx";
import { Button, Icon, Skeleton, SkeletonBlock, SkeletonRows, Spinner } from "../../components/ui.tsx";
import { k, t } from "../../i18n/index.ts";
import { brokerSessionsLabel } from "../../labels.ts";
import { reloadApp } from "../../state.ts";
import { SectionTitle, dateTime, readError, showError } from "./common.tsx";

const RECHECK_MS = 3000;
// A check runs Claude Code through each of its steps, each with its own time limit.
const CHECK_WAIT_MS = 180_000;

const CHECK_LABEL: Record<string, string> = {
  extension: k("VS Code 확장"),
  cli: k("Claude Code 실행 파일"),
  initialize: k("initialize 응답"),
  context: k("context 조회"),
  exit: k("정상 종료"),
  broker_cli: k("원격 세션 CLI"),
  remote_ssh: k("Remote-SSH 창"),
  serve_tcp: k("TCP 전달"),
  temp_sessions: k("임시 세션"),
  devices: k("허용 기기"),
};

const CLI_SOURCE: Record<string, string> = {
  vscode: "VS Code",
  global: k("전역 설치"),
  config: k("설정 경로"),
  sdk: k("SDK 내장"),
};

const sourceText = (source: string) => (Object.hasOwn(CLI_SOURCE, source) ? t(CLI_SOURCE[source]) : source);

function cliText(c: HealthInfo["brokerCli"]): string {
  return c ? `${c.version ?? "-"} · ${sourceText(c.source)}` : "-";
}

const DETAIL: Record<string, string> = {
  "not found": k("찾을 수 없음"),
  "no answer": k("응답 없음"),
  "no version": k("버전을 알 수 없음"),
  "timed out": k("시간 초과"),
  [REMOTE_SSH_DETAIL]: k('Remote-SSH 창에도 이 래퍼 경로가 적용될 수 있습니다. 원격마다 원격 설정에 "claudeCode.claudeProcessWrapper": "" 를 추가하세요'),
  [SERVE_TCP_DETAIL]: k("tailscale serve 가 TCP 를 브로커로 그대로 전달합니다(--tcp 또는 --tls-terminated-tcp). 루프백 Host 를 보내는 tailnet 기기는 허용 기기와 패스키를 거치지 않고 노트북으로 들어올 수 있습니다. 노트북에서 이 전달을 끄세요"),
  [TEMP_READY]: k("샌드박스와 격리 수정 준비됨"),
  [LOCAL_NAMED_DETAIL]: k("allowedDevices 나 terminalDevices 에 local 이 있습니다. ccrc 에서 local 은 노트북 자신이라, 그 이름의 tailnet 기기는 허용하지 않습니다"),
};

const TEMP_WARN: Record<string, string> = {
  [TEMP_NO_SANDBOX]: k("임시 세션을 시작할 수 없음"),
  [TEMP_NO_TRYOUT]: k("폴더를 격리 수정할 수 없음"),
};

function detailText(c: DoctorCheck): string {
  const d = c.detail ?? "";
  const cli = c.name === "broker_cli" ? d.match(/^(\S+) (\w+)$/) : null;
  if (cli) {
    const where = sourceText(cli[2]);
    if (cli[1] === "missing") return t("{where} 실행 파일을 찾을 수 없음", { where });
    const version = cli[1] === "unknown" ? t("버전을 알 수 없음") : cli[1];
    return `${version} · ${where}${c.warn ? ` · ${t("파일 보내기는 {version} 이상", { version: SEND_FILES_CLI })}` : ""}`;
  }
  const counts = d.match(/^(\d+) models, (\d+) commands$/);
  if (counts) return t("모델 {models}개 · 명령 {commands}개", { models: counts[1], commands: counts[2] });
  if (Object.hasOwn(DETAIL, d)) return t(DETAIL[d]);
  const warned = Object.keys(TEMP_WARN).find((w) => d.startsWith(`${w}: `));
  if (warned) return `${t(TEMP_WARN[warned])} · ${d.slice(warned.length + 2)}`;
  return d
    .replace(/^timed out/, () => t("시간 초과"))
    .replace(/^exit code (\S+)/, (_, code: string) => t("종료 코드 {code}", { code }))
    .replace(/^signal (\S+)/, (_, signal: string) => t("신호 {signal}", { signal }))
    .replace(/^cannot start/, () => t("시작하지 못함"));
}

function wrapperText(w: HealthInfo["wrapper"]): string {
  if (w.unreadable) return t("설정을 읽지 못함");
  if (!w.path) return t("꺼짐");
  if (!w.on) return t("꺼짐 (CCRC_WRAPPER=off)");
  return w.thisBroker ? t("켜짐") : t("켜짐 · 다른 경로");
}

// The brokerSessions setting, which only the laptop changes.
function brokerSessionsText(b: HealthInfo["brokerSessions"]): string {
  if (!b) return "-";
  const label = brokerSessionsLabel(b.mode);
  return b.mode === "apiKey" ? `${label} · ${b.ready ? t("설정됨") : t("키 없음")}` : label;
}

// The `terminal` setting, which only the laptop changes, and the terminals open now.
function terminalText(x: NonNullable<HealthInfo["terminal"]>): string {
  if (!x.on) return t("꺼짐 · 노트북에서 켜기");
  if (!x.pty) return t("켜짐 · 노트북에 맞는 PTY 없음");
  return x.host ? t("켜짐 · {n}개 열림", { n: x.host.count ?? 0 }) : t("켜짐");
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2.5 text-[15px]">
      <span className="shrink-0">{label}</span>
      <span className="min-w-0 truncate text-right font-mono text-[13px] text-muted">{value}</span>
    </div>
  );
}

const KIND_LABEL: Record<UpdateInfo["kind"], string> = { installed: k("설치본"), git: k("개발 사본"), plain: k("직접 받은 사본") };

function newVersion(u: UpdateInfo): ReactNode {
  if (u.available && u.latest) {
    const text = t("{version} 있음", { version: u.latest });
    return u.url ? (
      <a href={u.url} target="_blank" rel="noopener noreferrer" className="text-accent underline" data-update-link>
        {text} · {t("릴리스 노트")}
      </a>
    ) : (
      <span className="text-accent">{text}</span>
    );
  }
  if (!u.enabled) return t("확인 꺼짐");
  if (u.error && !u.latest) return t("확인 실패");
  if (u.latest) return u.kind === "installed" ? t("없음 (최신)") : t("최신 릴리스 {version}", { version: u.latest });
  return u.checkedAt ? t("릴리스 없음") : t("아직 확인 전");
}

// ccrc's own version and the newest release the broker found; updates are applied on the laptop.
function UpdateRows({ u }: { u: UpdateInfo }) {
  return (
    <>
      <Row label={t("ccrc 버전")} value={`${u.version ?? "-"} · ${t(KIND_LABEL[u.kind])}`} />
      <Row label={t("새 버전")} value={newVersion(u)} />
      <Row label={t("마지막 확인")} value={u.checkedAt ? `${dateTime(u.checkedAt)}${u.error ? ` · ${t("실패")}` : ""}` : "-"} />
    </>
  );
}

// A new `round` reads it again in place. A read that fails while nothing is shown says so in its place, with a retry.
export function HealthSection({ round = 0 }: { round?: number }) {
  const [info, setInfo] = useState<HealthInfo>();
  const [failed, setFailed] = useState<string>();
  const [tries, setTries] = useState(0);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    let live = true;
    const shown = Boolean(info);
    setFailed(undefined);
    request<HealthInfo>("GET", "/api/health").then(
      (x) => live && setInfo(x),
      (e: unknown) => live && (shown ? showError(e) : setFailed(readError(e))),
    );
    return () => {
      live = false;
    };
  }, [round, tries]);

  useEffect(() => {
    if (!info?.running || checking) return;
    const timer = setTimeout(() => request<HealthInfo>("GET", "/api/health").then(setInfo, () => {}), RECHECK_MS);
    return () => clearTimeout(timer);
  }, [info, checking]);

  const check = async () => {
    setChecking(true);
    try {
      setInfo(await request<HealthInfo>("POST", "/api/health/check", {}, undefined, CHECK_WAIT_MS));
    } catch (e) {
      showError(e);
    } finally {
      setChecking(false);
    }
  };

  const last = info?.last;
  const busy = checking || Boolean(info?.running);
  return (
    <section className="space-y-2">
      <SectionTitle>{t("호환성 점검")}</SectionTitle>
      {!info && failed ? (
        <Failed text={failed} onRetry={() => setTries((n) => n + 1)} />
      ) : !info ? (
        <Skeleton>
          <div className="divide-y divide-line rounded-xl bg-surface px-3.5">
            <SkeletonRows count={9} row="flex items-center gap-3 py-2.5" meta={null} trail={<SkeletonBlock className="h-3 w-24 shrink-0 rounded" />} />
          </div>
        </Skeleton>
      ) : (
        <div className="divide-y divide-line rounded-xl bg-surface px-3.5">
          <Row label={t("VS Code 확장")} value={info.extensionVersion ?? t("없음")} />
          <Row label="Claude Code" value={info.cliVersion ?? "-"} />
          <Row label={t("원격 세션 CLI")} value={cliText(info.brokerCli)} />
          {info.update ? <UpdateRows u={info.update} /> : <Row label="ccrc" value={info.brokerVersion ?? "-"} />}
          <Row label={t("VS Code 래퍼")} value={wrapperText(info.wrapper)} />
          <Row label={t("원격 세션 인증")} value={brokerSessionsText(info.brokerSessions)} />
          {info.terminal && <Row label={t("터미널")} value={terminalText(info.terminal)} />}
        </div>
      )}
      {info?.terminal?.host?.stale && <StaleBand version={info.terminal.host.version} onDone={() => setTries((n) => n + 1)} className="bg-surface" />}
      {last && (
        <div className="rounded-xl bg-surface p-3.5">
          <div className="flex items-center gap-2 text-[15px]">
            <span className={`size-2.5 shrink-0 rounded-full ${last.ok ? "bg-ok" : "bg-danger"}`} />
            <span className="flex-1 font-medium">{last.ok ? t("점검 통과") : t("점검 실패")}</span>
            <span className="text-xs text-muted">{dateTime(last.at)}</span>
          </div>
          <ul className="mt-2 space-y-1 text-[13px]">
            {last.checks.map((c) => (
              <li key={c.name} className="flex items-start gap-2">
                {!c.ok ? (
                  <Icon.x className="mt-0.5 size-4 shrink-0 text-danger" />
                ) : c.warn ? (
                  <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full bg-warn text-[11px] font-bold text-white" aria-label={t("확인 필요")}>
                    !
                  </span>
                ) : (
                  <Icon.check className="mt-0.5 size-4 shrink-0 text-ok" />
                )}
                <span className="shrink-0">{Object.hasOwn(CHECK_LABEL, c.name) ? t(CHECK_LABEL[c.name]) : c.name}</span>
                {c.detail && <span className="min-w-0 flex-1 text-right text-muted">{detailText(c)}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      <Button className="w-full" disabled={busy || !info} onClick={() => void check()}>
        {busy ? (
          <span className="inline-flex items-center gap-2">
            <Spinner />
            {t("점검하는 중…")}
          </span>
        ) : (
          t("지금 점검")
        )}
      </Button>
      <p className="px-1 text-xs leading-relaxed text-muted">
        {t(
          "VS Code 확장에 포함된 Claude Code를 래퍼로 실행해, 모델을 호출하지 않고 첫 응답과 종료까지 확인합니다. 6시간마다 확장 버전을 확인하고, 변경되었거나 지난 점검이 실패했으면 다시 점검합니다.",
        )}
      </p>
      {info?.update && (
        <p className="px-1 text-xs leading-relaxed text-muted" data-update-note>
          {info.update.kind === "installed"
            ? `${t("새 버전은 노트북에서 ccrc update 로 적용하고, 문제가 있으면 ccrc rollback 으로 되돌립니다.")}${info.update.enabled ? ` ${t("새 버전은 하루 한 번 확인합니다.")}` : ""}`
            : t("개발 사본은 git 으로 갱신합니다. 설치본으로 사용하려면 노트북에서 ccrc update --from <저장소 경로> 를 실행합니다.")}
        </p>
      )}
      <p className="px-1 text-xs leading-relaxed text-muted" data-broker-sessions-note>
        {t("원격 세션 인증은 여기서 새로 시작하는 Claude Code가 로그인하는 방식입니다. 노트북에서 ccrc config set brokerSessions off · apiKey · subscription 으로 변경합니다.")}
      </p>
    </section>
  );
}

// Loading the whole app again, which a pull on a list does not do.
export function ReloadSection() {
  return (
    <section className="space-y-2">
      <SectionTitle>{t("이 기기의 앱")}</SectionTitle>
      <Button className="w-full" onClick={reloadApp}>
        {t("앱 다시 불러오기")}
      </Button>
      <p className="px-1 text-xs leading-relaxed text-muted">{t("화면이 이상하게 표시되거나 반응하지 않으면 앱을 처음부터 다시 불러옵니다. 목록은 맨 위에서 아래로 당겨 새로고침합니다.")}</p>
    </section>
  );
}
