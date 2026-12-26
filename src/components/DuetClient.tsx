"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Lock, Send, ImagePlus, X, FileText, ExternalLink, RefreshCw, CornerDownRight } from "lucide-react";
import { supabaseBrowser } from "@/lib/supabase/client";
import { cn, dt } from "@/lib/utils";
import { DUET_KINDS, DUET_MAX_FILES, DUET_MAX_TEXT, kindLabel, statusText, toUpload, type DuetFile, type DuetJob, type DuetKind, type DuetMessage, type DuetUpload } from "@/lib/duet";

const PAGE = 30;
const OPEN: DuetJob["status"][] = ["queued", "running", "waiting"];

/**
 * Khung giao việc riêng của chủ shop cho Claude Duet. Mỗi việc là một thẻ: nội dung + ảnh anh giao, trạng thái, Duet báo lại.
 * Mọi đọc/ghi đi thẳng tới Supabase bằng phiên đăng nhập: RLS và các hàm crm_duet_* chặn người khác, kể cả admin.
 * Trang này không gửi gì cho khách và không gọi Claude API.
 */
export function DuetClient() {
  const [jobs, setJobs] = useState<DuetJob[] | null>(null); const [msgs, setMsgs] = useState<DuetMessage[]>([]); const [files, setFiles] = useState<DuetFile[]>([]);
  const [filter, setFilter] = useState<"open" | "all">("all"); const [limit, setLimit] = useState(PAGE);
  const [kind, setKind] = useState<DuetKind>("nhap_hang"); const [err, setErr] = useState(""); const [replyTo, setReplyTo] = useState<string | null>(null);
  const [zoom, setZoom] = useState<string | null>(null);

  const busy = (jobs || []).some((j) => j.status === "queued" || j.status === "running");

  const load = useCallback(async () => {
    const sb = supabaseBrowser();
    const { data: js, error } = await sb.from("crm_duet_jobs").select("id,kind,status,need,wake,created_at,updated_at").order("created_at", { ascending: false }).limit(limit);
    if (error) { setErr("Không tải được danh sách việc: " + error.message); return; }
    const ids = (js || []).map((j) => j.id);
    const [m, f] = ids.length ? await Promise.all([
      sb.from("crm_duet_messages").select("id,job_id,role,body,created_at").in("job_id", ids).order("created_at"),
      sb.from("crm_duet_files").select("id,message_id,name,mime,bytes").in("job_id", ids).order("created_at"),
    ]) : [{ data: [], error: null }, { data: [], error: null }];
    if (m.error || f.error) { setErr("Không tải được nội dung việc: " + (m.error || f.error)!.message); return; }
    setErr(""); setJobs((js || []) as DuetJob[]); setMsgs((m.data || []) as DuetMessage[]); setFiles((f.data || []) as DuetFile[]);
  }, [limit]);
  useEffect(() => {
    load();
    const t = setInterval(() => { if (!document.hidden) load(); }, busy ? 5_000 : 30_000); // có việc đang chạy thì xem lại nhanh hơn
    const v = () => { if (!document.hidden) load(); };
    document.addEventListener("visibilitychange", v);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", v); };
  }, [load, busy]);

  const call = async (fn: string, args: Record<string, unknown>) => {
    const { data, error } = await supabaseBrowser().rpc(fn, args);
    if (error) throw new Error(error.message);
    await load(); return data;
  };
  // Lưu việc xong mới gọi Duet dậy. Gọi hỏng cũng không mất việc: lượt kiểm tra mỗi giờ sẽ nhận.
  const send = async (fn: string, args: Record<string, unknown>) => { await call(fn, args); fetch("/api/duet/wake", { method: "POST", keepalive: true }).then(load, () => {}); };
  const cancel = async (j: DuetJob) => { try { if ((await call("crm_duet_cancel", { p_job: j.id })) !== true) setErr("Duet đã nhận việc này nên không huỷ ở đây được. Anh nhắn thêm vào việc, hoặc nhắn em trong app Duet."); } catch (e: any) { setErr(e.message); } };

  const shown = (jobs || []).filter((j) => filter === "all" || OPEN.includes(j.status));
  const waiting = (jobs || []).filter((j) => j.status === "waiting").length;
  const hint = DUET_KINDS.find((k) => k.id === kind)!.hint;
  return (
    <div className="h-full flex flex-col bg-slate-50">
      <header className="shrink-0 border-b border-slate-200 bg-white px-3 md:px-6 py-2 flex items-center gap-2">
        <Lock size={18} className="text-blue-600 shrink-0" />
        <div className="min-w-0">
          <h1 className="font-semibold text-sm md:text-base leading-tight">Giao việc cho Claude Duet</h1>
          <div className="text-[11px] text-slate-500 truncate">Chỉ tài khoản của anh thấy trang này</div>
        </div>
        <div className="ml-auto flex items-center gap-2 shrink-0">
          <button className={cn("fchip", filter === "open" && "on")} aria-pressed={filter === "open"} onClick={() => setFilter((f) => (f === "open" ? "all" : "open"))}>Chưa xong</button>
          <button className="btn px-2" onClick={load} title="Tải lại" aria-label="Tải lại"><RefreshCw size={14} /></button>
        </div>
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="max-w-3xl mx-auto px-3 md:px-6 py-4 space-y-4">
          <section className="card p-3 space-y-2.5" aria-label="Giao việc mới">
            <div className="flex flex-wrap gap-1.5">{DUET_KINDS.map((k) => <button key={k.id} className={cn("fchip text-sm px-3 py-1", kind === k.id && "on")} aria-pressed={kind === k.id} onClick={() => setKind(k.id)}>{k.label}</button>)}</div>
            <Composer placeholder={hint} button="Giao việc" rows={3} onSend={(t, f) => send("crm_duet_submit", { p_kind: kind, p_text: t, p_files: f })} />
            <p className="text-xs text-slate-500">Giao xong là Duet được gọi ngay. Lên phiếu KiotViet vẫn chờ anh duyệt trong <DuetLink />.</p>
          </section>

          {err && <div role="alert" className="text-sm text-red-600">{err}</div>}
          {waiting > 0 && <div className="text-sm rounded-lg border border-amber-200 bg-amber-50 text-amber-900 px-3 py-2">{waiting} việc đang chờ anh.</div>}
          {!jobs && !err && <div className="text-sm text-slate-500">Đang tải…</div>}
          {jobs && !shown.length && <div className="text-center text-sm text-slate-500 py-8">{filter === "open" ? "Không còn việc nào dở dang." : "Anh chưa giao việc nào."}</div>}

          {shown.map((j) => { const st = statusText(j); const ms = msgs.filter((m) => m.job_id === j.id); return (
            <article key={j.id} className="card overflow-hidden" data-job={j.id}>
              <div className="px-3 py-2 border-b border-slate-100 flex flex-wrap items-center gap-x-2 gap-y-1">
                <b className="text-sm">{kindLabel(j.kind)}</b>
                <span className={cn("lchip", st.tone)}>{st.label}</span>
                <span className="ml-auto text-xs text-slate-500">{dt(j.created_at)}</span>
              </div>
              <div className="p-3 space-y-3">
                {ms.map((m) => <div key={m.id} className={m.role === "assistant" ? "border-l-2 border-blue-500 pl-3" : ""}>
                  <div className="text-xs text-slate-500 mb-0.5">{m.role === "assistant" ? "Claude Duet" : "Anh"} · {dt(m.created_at)}</div>
                  {m.body && <div className="text-sm md:text-[15px] leading-relaxed whitespace-pre-wrap break-words">{m.body}</div>}
                  <Files list={files.filter((f) => f.message_id === m.id)} onZoom={setZoom} />
                </div>)}
                {st.note && <p className="text-xs text-slate-500">{st.note}{j.status === "waiting" && j.need === "duet" && <> <DuetLink /></>}</p>}
                {replyTo === j.id
                  ? <Composer autoFocus placeholder="Nhắn thêm cho việc này" button="Gửi" rows={2} onCancel={() => setReplyTo(null)} onSend={async (t, f) => { await send("crm_duet_reply", { p_job: j.id, p_text: t, p_files: f }); setReplyTo(null); }} />
                  : <div className="flex gap-2">
                    <button className={cn("btn text-xs", j.status === "waiting" && j.need === "info" && "btn-primary")} onClick={() => setReplyTo(j.id)}><CornerDownRight size={13} /> {j.status === "waiting" && j.need === "info" ? "Trả lời" : "Nhắn thêm"}</button>
                    {["queued", "waiting", "error"].includes(j.status) && <button className="btn text-xs" onClick={() => cancel(j)}>Huỷ việc</button>}
                  </div>}
              </div>
            </article>); })}
          {jobs && jobs.length >= limit && <div className="text-center"><button className="btn" onClick={() => setLimit((l) => l + PAGE)}>Xem việc cũ hơn</button></div>}
        </div>
      </div>
      {zoom && <button className="fixed inset-0 z-50 bg-black/90 p-3 grid place-items-center" onClick={() => setZoom(null)} aria-label="Đóng ảnh"><img src={zoom} alt="Ảnh đính kèm phóng to" className="max-w-full max-h-full object-contain" /></button>}
    </div>
  );
}

const DuetLink = () => <a className="text-blue-700 underline whitespace-nowrap" href="https://claude.ai/messages" target="_blank" rel="noreferrer">app Claude Duet <ExternalLink size={11} className="inline" /></a>;

/** Ô nhập + ảnh. Gửi lỗi thì giữ nguyên chữ và ảnh để bấm lại. */
function Composer({ placeholder, button, rows, onSend, onCancel, autoFocus }: { placeholder: string; button: string; rows: number; autoFocus?: boolean; onCancel?: () => void; onSend: (text: string, files: DuetUpload[]) => Promise<unknown> }) {
  const [text, setText] = useState(""); const [ups, setUps] = useState<DuetUpload[]>([]); const [busy, setBusy] = useState(false); const [err, setErr] = useState("");
  const pick = useRef<HTMLInputElement>(null);
  const add = async (list: File[]) => {
    setErr(""); const room = DUET_MAX_FILES - ups.length;
    if (list.length > room) setErr(`Tối đa ${DUET_MAX_FILES} ảnh mỗi lần gửi`);
    setBusy(true);
    for (const f of list.slice(0, room)) { try { const u = await toUpload(f); setUps((l) => [...l, u]); } catch (e: any) { setErr(e.message); } }
    setBusy(false);
  };
  const send = async () => {
    if (busy || (!text.trim() && !ups.length)) return;
    setBusy(true); setErr("");
    try { await onSend(text.trim(), ups); setText(""); setUps([]); } catch (e: any) { setErr(e?.message || "Chưa gửi được, anh thử lại"); }
    setBusy(false);
  };
  return <div className="space-y-2">
    <textarea className="input resize-y text-sm md:text-[15px]" rows={rows} maxLength={DUET_MAX_TEXT} autoFocus={autoFocus} aria-label={placeholder} placeholder={placeholder} value={text} onChange={(e) => setText(e.target.value)}
      onPaste={(e) => { const fs = Array.from(e.clipboardData.files); if (fs.length) { e.preventDefault(); add(fs); } }} />
    {ups.length > 0 && <div className="flex flex-wrap gap-2">{ups.map((u, i) => <div key={i} className="relative">
      {u.mime === "image/jpeg" ? <img src={`data:image/jpeg;base64,${u.data}`} alt={u.name} className="w-16 h-16 object-cover rounded border border-slate-200" /> : <div className="w-16 h-16 rounded border border-slate-200 grid place-items-center text-slate-500" title={u.name}><FileText size={22} /></div>}
      <button className="absolute -top-2 -right-2 rounded-full bg-slate-900 text-white p-1" aria-label={`Bỏ ${u.name}`} onClick={() => setUps((l) => l.filter((_, k) => k !== i))}><X size={12} /></button>
    </div>)}</div>}
    {err && <div role="alert" className="text-sm text-red-600">{err}</div>}
    <div className="flex items-center gap-2">
      <input ref={pick} type="file" accept="image/*,application/pdf" multiple hidden onChange={(e) => { add(Array.from(e.target.files || [])); e.target.value = ""; }} />
      <button className="btn" disabled={busy} onClick={() => pick.current?.click()}><ImagePlus size={15} /> Thêm ảnh</button>
      {onCancel && <button className="btn" disabled={busy} onClick={onCancel}>Thôi</button>}
      <button className="btn btn-primary ml-auto" disabled={busy || (!text.trim() && !ups.length)} onClick={send}><Send size={15} /> {busy ? "Đang xử lý…" : button}</button>
    </div>
  </div>;
}

/** Ảnh chỉ tải khi bấm xem: nội dung nằm trong database, không có link công khai. */
function Files({ list, onZoom }: { list: DuetFile[]; onZoom: (src: string) => void }) {
  const [busy, setBusy] = useState(""); const [err, setErr] = useState("");
  if (!list.length) return null;
  const open = async (f: DuetFile) => {
    setBusy(f.id); setErr("");
    const { data, error } = await supabaseBrowser().rpc("crm_duet_file", { p_id: f.id });
    setBusy("");
    if (error || typeof data !== "string") { setErr("Không mở được tệp"); return; }
    const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: f.mime }));
    if (f.mime === "application/pdf") { const a = document.createElement("a"); a.href = url; a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 5000); } else onZoom(url);
  };
  return <div className="mt-1.5 flex flex-wrap gap-1.5 items-center">
    {list.map((f) => <button key={f.id} className="btn text-xs max-w-full" disabled={busy === f.id} onClick={() => open(f)}>{f.mime === "application/pdf" ? <FileText size={13} /> : <ImagePlus size={13} />} <span className="truncate max-w-[180px]">{busy === f.id ? "Đang mở…" : f.name}</span></button>)}
    {err && <span className="text-xs text-red-600">{err}</span>}
  </div>;
}
