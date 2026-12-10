import { useEffect, useState, useSyncExternalStore } from "react";
import { api, ApiError, type HistoryEntry, type PasskeyList, type PasskeyView } from "../../api.ts";
import { setLine, useLines } from "../../components/frame/changes.ts";
import { Failed } from "../../components/sheets/parts.tsx";
import { Button, Sheet, Skeleton, SkeletonBlock, SkeletonRows, SkeletonText } from "../../components/ui.tsx";
import { k, t } from "../../i18n/index.ts";
import { tNode } from "../../i18n/react.ts";
import { useLayerState } from "../../nav.ts";
import { createPasskey, passkeyError, passkeysSupported } from "../../passkey.ts";
import { meAgain } from "../../state.ts";
import { ListRow, SectionTitle, dateTime, readError, showError } from "./common.tsx";

const INPUT = "w-full rounded-xl border border-line bg-surface px-3.5 py-3 text-[16px] outline-none focus:border-accent";

const FAILURE: Record<string, string> = {
  wrong_password: k("비밀번호가 맞지 않습니다"),
  locked: k("시도가 많아 잠시 잠겼습니다"),
  local: k("노트북 화면에서는 패스키를 사용하지 않습니다"),
  insecure_origin: k("이 주소에서는 패스키를 사용할 수 없습니다. tailnet HTTPS 주소로 여세요"),
  too_many: k("패스키는 10개까지 등록할 수 있습니다"),
  already_registered: k("이미 등록된 패스키입니다"),
  challenge_expired: k("시간이 지났습니다. 다시 시도하세요"),
  passkey_invalid: k("패스키 응답을 확인하지 못했습니다. 다시 시도하세요"),
  not_found: k("이미 삭제된 패스키입니다"),
  passkey_required: k("이 기기의 패스키로 먼저 확인하세요"),
};

function failure(e: unknown): string {
  if (e instanceof ApiError && typeof e.body.error === "string") return Object.hasOwn(FAILURE, e.body.error) ? t(FAILURE[e.body.error]) : e.message;
  return passkeyError(e);
}

const when = (ms: number) => dateTime(new Date(ms).toISOString());

// A passkey registered or removed anywhere on the page, the step-up sheet included, changes when the login is
// confirmed next: the list reads them again and the phone's copy of the login follows.
let changes = 0;
const watchers = new Set<() => void>();
const watch = (w: () => void) => (watchers.add(w), () => void watchers.delete(w));

export function passkeysChanged(): void {
  changes++;
  for (const w of watchers) w();
  void api.me().then(meAgain, () => {});
}

export function AddSheet({ onClose, onAdded }: { onClose: () => void; onAdded: (p: PasskeyView) => void }) {
  return (
    <Sheet title={t("패스키 등록")} onClose={onClose}>
      <AddPasskey onAdded={onAdded} />
    </Sheet>
  );
}

// Registering takes two taps: the password goes first, so the second tap can call WebAuthn at once, as Safari asks.
// onAdded gets the new passkey.
export function AddPasskey({ onAdded }: { onAdded: (p: PasskeyView) => void }) {
  const [password, setPassword] = useState("");
  const [options, setOptions] = useState<Record<string, unknown>>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const next = async () => {
    setBusy(true);
    setError(undefined);
    try {
      setOptions((await api.passkeyRegisterOptions(password)).options);
      setPassword("");
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy(false);
    }
  };

  const register = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await api.passkeyRegister(await createPasskey(options!));
      onAdded(r.passkey);
    } catch (e) {
      setError(failure(e));
      setOptions(undefined);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 px-1" data-passkey-add={options ? "create" : "password"}>
      {!options ? (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void next();
          }}
        >
          <p className="text-[15px]">{t("먼저 ccrc 비밀번호를 입력하세요.")}</p>
          <input type="password" autoComplete="current-password" placeholder={t("비밀번호")} value={password} onChange={(e) => setPassword(e.target.value)} className={INPUT} />
          {error && <div className="text-sm text-danger">{error}</div>}
          <Button kind="primary" className="w-full" disabled={busy || !password}>
            {busy ? t("확인 중…") : t("다음")}
          </Button>
        </form>
      ) : (
        <>
          <p className="text-[15px]">{t("이 기기에 패스키를 만듭니다. Face ID(또는 이 기기의 암호)로 확인하세요.")}</p>
          {error && <div className="text-sm text-danger">{error}</div>}
          <Button kind="primary" className="w-full" disabled={busy} onClick={() => void register()}>
            {busy ? t("등록 중…") : t("Face ID로 등록")}
          </Button>
        </>
      )}
    </div>
  );
}

function RemoveSheet({ passkey, onClose, onRemoved }: { passkey: PasskeyView; onClose: () => void; onRemoved: (entry?: HistoryEntry) => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await api.passkeyRemove(passkey.id, password);
      onRemoved(r.entry);
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet title={t("패스키 삭제")} onClose={onClose}>
      <form
        className="space-y-3 px-1"
        data-passkey-remove
        onSubmit={(e) => {
          e.preventDefault();
          void remove();
        }}
      >
        <p className="text-[15px]">
          {t("{device}에서 {when}에 등록한 패스키를 삭제합니다. 남은 패스키가 없으면 다시 확인하지 않습니다.", { device: passkey.device, when: when(passkey.createdAt) })}
        </p>
        <input type="password" autoComplete="current-password" placeholder={t("비밀번호")} value={password} onChange={(e) => setPassword(e.target.value)} className={INPUT} />
        {error && <div className="text-sm text-danger">{error}</div>}
        <Button kind="danger" className="w-full" disabled={busy || !password}>
          {busy ? t("삭제 중…") : t("삭제")}
        </Button>
      </form>
    </Sheet>
  );
}

// The passkeys that confirm a remote login, on the account page; a new `again` reads them again in place. A passkey
// registered here shows so in its row, whose undo removes it with the password; one removed keeps its row with an undo
// that puts it back, which the broker allows the same login for a while.
export function PasskeySection({ again = 0 }: { again?: number }) {
  const [list, setList] = useState<PasskeyList>();
  const [failed, setFailed] = useState<string>();
  const [tries, setTries] = useState(0);
  const round = useSyncExternalStore(watch, () => changes);
  const [adding, setAdding] = useLayerState<"add">("passkey");
  const [removing, setRemoving] = useState<PasskeyView>();
  const [gone, setGone] = useState<PasskeyView[]>([]);
  const lines = useLines("passkey:");

  useEffect(() => {
    let live = true;
    const shown = Boolean(list);
    setFailed(undefined);
    api.passkeys().then(
      (r) => live && setList(r),
      (e: unknown) => live && (shown ? showError(e) : setFailed(readError(e))),
    );
    return () => {
      live = false;
    };
  }, [round, again, tries]);

  const added = (p: PasskeyView) => {
    setAdding(null);
    setLine(`passkey:${p.id}`, { state: "done", what: t("등록됨"), undo: () => setRemoving(p) });
    passkeysChanged();
  };
  const putBack = (p: PasskeyView, entry: HistoryEntry) => {
    const id = `passkey:${p.id}`;
    setLine(id, { state: "busy", what: t("삭제됨") });
    api.undoChange(entry.id).then(
      () => {
        setLine(id);
        setGone((g) => g.filter((x) => x.id !== p.id));
        passkeysChanged();
      },
      (e: unknown) => {
        const late = e instanceof ApiError && e.body.error === "not_restorable";
        setLine(id, { state: "failed", what: t("삭제됨"), error: late ? t("이 로그인에서 10분 안에 삭제한 패스키만 복원합니다") : failure(e) });
      },
    );
  };
  const removed = (p: PasskeyView, entry?: HistoryEntry) => {
    setRemoving(undefined);
    setGone((g) => [...g.filter((x) => x.id !== p.id), p]);
    setLine(`passkey:${p.id}`, { state: "done", what: t("삭제됨"), undo: entry && (() => putBack(p, entry)) });
    passkeysChanged();
  };
  const supported = passkeysSupported();
  const own = list?.passkeys.some((p) => p.mine && p.here);
  const rows = list ? [...list.passkeys, ...gone.filter((g) => !list.passkeys.some((p) => p.id === g.id))] : [];

  return (
    <section className="space-y-2" data-passkeys>
      <SectionTitle>{t("패스키 (Face ID)")}</SectionTitle>
      {!list && failed ? (
        <Failed text={failed} onRetry={() => setTries((n) => n + 1)} />
      ) : !list ? (
        <Skeleton className="space-y-2">
          <div className="px-1">
            <SkeletonText lines={3} className="text-sm" />
          </div>
          <div className="overflow-hidden rounded-xl bg-surface">
            <SkeletonRows count={2} row="flex items-center gap-3 border-b border-line px-3.5 py-2.5 last:border-0" trail={<SkeletonBlock className="h-4 w-12 shrink-0 rounded" />} />
          </div>
        </Skeleton>
      ) : (
        <>
          <p className="px-1 text-sm text-muted">
            {t(
              "패스키를 등록하면 노트북 밖에서 로그인할 때와 그 후 {hours}시간마다 패스키로 다시 확인합니다. 다른 기기는 처음 로그인할 때 그 기기의 패스키를 등록합니다. 노트북에서 연 화면은 묻지 않습니다.",
              { hours: list.hours },
            )}
          </p>
          {rows.length > 0 && (
            <div className="overflow-hidden rounded-xl bg-surface">
              {rows.map((p) => (
                <ListRow
                  key={p.id}
                  data-passkey={p.id.slice(0, 12)}
                  wrap
                  line={lines.get(p.id)}
                  title={
                    <>
                      {p.device}
                      {p.mine && <span className="ml-1.5 text-xs font-normal text-muted">{t("이 기기")}</span>}
                    </>
                  }
                  detail={[
                    t("{when} 등록", { when: when(p.createdAt) }),
                    p.lastUsedAt ? t("마지막 사용 {when}", { when: when(p.lastUsedAt) }) : "",
                    p.backedUp ? t("동기화됨") : "",
                    p.here ? "" : t("다른 주소용"),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  action={t("삭제")}
                  danger
                  onAction={() => setRemoving(p)}
                />
              ))}
            </div>
          )}
          {list.local ? (
            <p className="rounded-xl bg-surface-2 px-3 py-2.5 text-sm">{t("노트북에서 연 화면에서는 패스키를 등록하지 않습니다. 휴대폰의 ccrc에서 등록하세요.")}</p>
          ) : !supported ? (
            <p className="rounded-xl bg-surface-2 px-3 py-2.5 text-sm">{t("이 브라우저는 패스키를 지원하지 않습니다.")}</p>
          ) : own ? null : (
            <Button className="w-full" onClick={() => setAdding("add")}>
              {list.passkeys.length ? t("이 기기에 패스키 등록") : t("패스키 등록")}
            </Button>
          )}
          <p className="px-1 text-xs text-muted">
            {tNode("패스키를 잃었다면 노트북 터미널에서 {command} 으로 해제합니다.", { command: <span className="font-mono">ccrc passkey reset</span> })}
          </p>
        </>
      )}
      {adding && <AddSheet onClose={() => setAdding(null)} onAdded={added} />}
      {removing && <RemoveSheet passkey={removing} onClose={() => setRemoving(undefined)} onRemoved={(entry) => removed(removing, entry)} />}
    </section>
  );
}
