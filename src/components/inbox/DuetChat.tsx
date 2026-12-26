"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown, Copy, FileText, Forward, Loader2, Lock, Paperclip, Reply, Search, Send, X } from "lucide-react";
import { supabaseBrowser } from "@/lib/supabase/client";
import { cn, dt } from "@/lib/utils";
import { b64ToBlob, DUET_ACCEPT, DUET_MAX_FILES, DUET_MAX_TEXT, DUET_NAME, duetChanged, isImage, jobLine, toUpload, wakeDuet, type DuetFile, type DuetJob, type DuetMessage, type DuetState, type DuetUpload } from "@/lib/duet";
import { DuetAvatar } from "./DuetAvatar";
import { ForwardDialog } from "./ForwardDialog";
import { Lightbox } from "./Lightbox";

const PAGE = 60;
const COLS = "id,seq,job_id,role,body,fwd_from,reply_to,created_at";

/**
 * Khung chat với "Claude Duet" trong Hội thoại. Đọc bằng phiên đăng nhập (RLS chỉ cho chủ shop), gửi bằng crm_duet_send.
 * Lịch sử lưu trọn trong database: kéo lên để xem tin cũ, bấm kính lúp để tìm.
 */
export function DuetChat({ state }: { state: DuetState | null }) {
  const [msgs, setMsgs] = useState<DuetMessage[] | null>(null); const [files, setFiles] = useState<DuetFile[]>([]); const [jobs, setJobs] = useState<Record<string, DuetJob>>({});
  const [older, setOlder] = useState(false); const [busyOld, setBusyOld] = useState(false); const [err, setErr] = useState("");
  const [text, setText] = useState(""); const [ups, setUps] = useState<DuetUpload[]>([]); const [sending, setSending] = useState(false); const [reply, setReply] = useState<DuetMessage | null>(null);
  const [find, setFind] = useState<string | null>(null); const [hits, setHits] = useState<DuetMessage[] | null>(null);
  const [zoom, setZoom] = useState<string | null>(null); const [fwd, setFwd] = useState<string | null>(null); const [note, setNote] = useState("");
  const box = useRef<HTMLDivElement>(null); const pick = useRef<HTMLInputElement>(null); const ta = useRef<HTMLTextAreaElement>(null);
  const [atEnd, setAtEnd] = useState(true); const stick = useRef(true); const known = useRef<DuetMessage[]>([]);

  const toEnd = () => { const el = box.current; if (el) el.scrollTop = el.scrollHeight; };
  const extras = useCallback(async (ms: DuetMessage[]) => {
    if (!ms.length) return; const sb = supabaseBrowser();
    const [f, j] = await Promise.all([
      sb.from("crm_duet_files").select("id,message_id,name,mime,bytes").in("message_id", ms.map((m) => m.id)).order("pos"),
      sb.from("crm_duet_jobs").select("id,status,need,wake,updated_at").in("id", Array.from(new Set(ms.map((m) => m.job_id)))),
    ]);
    setFiles((o) => { const ids = new Set(o.map((x) => x.id)); return [...o, ...((f.data || []) as DuetFile[]).filter((x) => !ids.has(x.id))]; });
    setJobs((o) => ({ ...o, ...Object.fromEntries(((j.data || []) as DuetJob[]).map((x) => [x.id, x])) }));
  }, []);
  const put = useCallback((ms: DuetMessage[]) => { const by = new Map(known.current.map((m) => [m.id, m])); ms.forEach((m) => by.set(m.id, m)); known.current = Array.from(by.values()).sort((a, b) => a.seq - b.seq); setMsgs(known.current); }, []);
  /** trang tin mới nhất; gọi lại mỗi khi dòng trạng thái báo có thay đổi */
  const latest = useCallback(async () => {
    const { data, error } = await supabaseBrowser().from("crm_duet_messages").select(COLS).order("seq", { ascending: false }).limit(PAGE);
    if (error) { setErr("Không tải được tin nhắn: " + error.message); return; }
    const ms = (data || []) as DuetMessage[];
    if (!known.current.length) setOlder(ms.length === PAGE);
    put(ms); await extras(ms);
    await supabaseBrowser().rpc("crm_duet_read"); duetChanged();
  }, [put, extras]);
  const mark = `${state?.last?.seq || 0}:${state?.job?.status || ""}:${state?.unread || 0}`;
  useEffect(() => { latest(); }, [latest, mark]);
  useEffect(() => { if (stick.current) { toEnd(); const t = setTimeout(toEnd, 120); return () => clearTimeout(t); } }, [msgs, files]);
  useEffect(() => { if (window.matchMedia("(min-width: 768px)").matches) ta.current?.focus(); }, []);

  const loadOlder = async (untilSeq?: number) => {
    const first = known.current[0]; if (!first || busyOld) return; setBusyOld(true); stick.current = false;
    const el = box.current; const gap = el ? el.scrollHeight - el.scrollTop : 0;
    let q = supabaseBrowser().from("crm_duet_messages").select(COLS).lt("seq", first.seq).order("seq", { ascending: false });
    q = untilSeq ? q.gte("seq", untilSeq).limit(1000) : q.limit(PAGE);
    const { data, error } = await q; setBusyOld(false);
    if (error) { setErr("Không tải được tin cũ: " + error.message); return; }
    const ms = (data || []) as DuetMessage[]; if (!untilSeq) setOlder(ms.length === PAGE);
    put(ms); await extras(ms);
    if (!untilSeq) requestAnimationFrame(() => { if (el) el.scrollTop = el.scrollHeight - gap; });
  };
  useEffect(() => { // tìm trong toàn bộ lịch sử
    if (find === null || find.trim().length < 2) { setHits(null); return; }
    const t = setTimeout(async () => { const s = find.trim().replace(/[%_\\]/g, "\\$&"); const { data } = await supabaseBrowser().from("crm_duet_messages").select(COLS).ilike("body", `%${s}%`).order("seq", { ascending: false }).limit(50); setHits((data || []) as DuetMessage[]); }, 250);
    return () => clearTimeout(t);
  }, [find]);
  const goTo = async (m: { id: string; seq: number }) => {
    setFind(null); if (!known.current.some((x) => x.id === m.id)) await loadOlder(m.seq);
    stick.current = false; setTimeout(() => { const el = document.getElementById("duet-" + m.id); if (!el) return; el.scrollIntoView({ block: "center" }); el.classList.add("ring-2", "ring-amber-400"); setTimeout(() => el.classList.remove("ring-2", "ring-amber-400"), 2000); }, 80);
  };

  const add = async (list: File[]) => {
    setErr(""); if (list.length > DUET_MAX_FILES - ups.length) setErr(`Tối đa ${DUET_MAX_FILES} tệp mỗi tin`);
    for (const f of list.slice(0, DUET_MAX_FILES - ups.length)) { try { const u = await toUpload(f); setUps((l) => [...l, u]); } catch (e: any) { setErr(e.message); } }
  };
  const send = async () => {
    const t = text.trim(); if (sending || (!t && !ups.length)) return;
    setSending(true); setErr("");
    const { error } = await supabaseBrowser().rpc("crm_duet_send", { p_text: t, p_files: ups, p_reply_to: reply?.id ?? null });
    setSending(false);
    if (error) { setErr("Chưa gửi được: " + error.message); return; } // giữ nguyên chữ và ảnh để bấm lại
    setText(""); setUps([]); setReply(null); stick.current = true;
    await latest(); wakeDuet().then(duetChanged);
  };

  const list = msgs || []; const byId = new Map(list.map((m) => [m.id, m])); const last = list[list.length - 1]; const line = jobLine(state?.job || null);
  const can = !!(text.trim() || ups.length) && !sending;
  return (
    <>
      <div className="shrink-0 bg-white border-b border-slate-200 px-3 md:px-4 py-2 flex items-center gap-2.5">
        <DuetAvatar size={36} />
        <div className="min-w-0 flex-1"><div className="font-semibold leading-tight">{DUET_NAME}</div><div className="text-xs text-slate-500 flex items-center gap-1 truncate"><Lock size={11} className="shrink-0" /> Chỉ anh thấy khung chat này</div></div>
        <button className={cn("tbtn", find !== null && "active")} onClick={() => setFind((v) => (v === null ? "" : null))} title="Tìm trong lịch sử" aria-label="Tìm trong lịch sử"><Search size={15} /></button>
      </div>
      {find !== null && <div className="shrink-0 bg-white border-b border-slate-200 p-2">
        <input autoFocus className="input" placeholder="Tìm trong toàn bộ lịch sử chat với Duet" value={find} onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setFind(null)} />
        {hits && <div className="max-h-64 overflow-y-auto mt-1">{hits.map((m) => <button key={m.id} onClick={() => goTo(m)} className="block w-full text-left px-2 py-1.5 rounded hover:bg-slate-50"><div className="text-xs text-slate-500">{m.role === "user" ? "Anh" : DUET_NAME} · {dt(m.created_at, "HH:mm dd/MM/yyyy")}</div><div className="text-sm truncate">{m.body}</div></button>)}{!hits.length && <div className="p-2 text-sm text-slate-500">Không có tin nào khớp</div>}</div>}
      </div>}

      <div ref={box} onScroll={() => { const el = box.current; if (!el) return; const end = el.scrollHeight - el.scrollTop - el.clientHeight < 80; stick.current = end; setAtEnd(end); }} className="flex-1 min-h-0 overflow-y-auto p-3 md:p-4 space-y-1.5">
        {older && <div className="text-center"><button className="btn text-xs px-3 py-1" disabled={busyOld} onClick={() => loadOlder()}>{busyOld ? "Đang tải…" : "Xem tin cũ hơn"}</button></div>}
        {msgs && !list.length && <div className="text-center text-sm text-slate-500 py-10 px-4 max-w-md mx-auto">Anh nhắn việc hoặc gửi ảnh phiếu như nhắn cho nhân viên. Ở hội thoại bất kỳ, bấm Chuyển tiếp rồi chọn Claude Duet để đưa tin và ảnh sang đây.</div>}
        {!msgs && !err && <div className="text-center text-sm text-slate-500 py-10">Đang tải…</div>}
        {list.map((m, i) => {
          const mine = m.role === "user"; const fs = files.filter((f) => f.message_id === m.id); const q = m.reply_to ? byId.get(m.reply_to) : null; const day = dt(m.created_at, "dd/MM/yyyy"); const job = jobs[m.job_id];
          const ask = !mine && job?.status === "waiting" && !list.slice(i + 1).some((x) => x.job_id === m.job_id) ? job.need : null;
          const actions = <div className="flex items-center gap-0.5 self-center opacity-0 group-hover:opacity-100 focus-within:opacity-100 max-md:opacity-60">
            <button className="p-1.5 rounded-md text-slate-500 hover:text-blue-700" title="Trả lời tin này" aria-label="Trả lời tin này" onClick={() => { setReply(m); ta.current?.focus(); }}><Reply size={15} /></button>
            {m.body && <button className="p-1.5 rounded-md text-slate-500 hover:text-blue-700" title="Chép nội dung" aria-label="Chép nội dung" onClick={() => navigator.clipboard?.writeText(m.body)}><Copy size={15} /></button>}
            {m.body && <button className="p-1.5 rounded-md text-slate-500 hover:text-blue-700" title="Chuyển tiếp" aria-label="Chuyển tiếp" onClick={() => setFwd(m.body)}><Forward size={15} /></button>}
          </div>;
          return <div key={m.id}>
            {(i === 0 || dt(list[i - 1].created_at, "dd/MM/yyyy") !== day) && <div className="text-center text-xs text-slate-500 py-2">{day}</div>}
            <div id={"duet-" + m.id} className={cn("group flex items-end gap-1.5 rounded-xl py-0.5", mine ? "justify-end" : "justify-start")}>
              {mine ? actions : <DuetAvatar size={28} />}
              <div className={cn("max-w-[80%] md:max-w-[70%] lg:max-w-[640px] rounded-2xl px-3.5 py-2 text-[15px] leading-[1.5] shadow-sm", mine ? "bg-blue-600 text-white rounded-br-sm" : "bg-white rounded-bl-sm")}>
                {m.fwd_from && <div className={cn("text-xs mb-1 flex items-center gap-1", mine ? "text-blue-100" : "text-slate-500")}><Forward size={12} /> Chuyển tiếp từ {m.fwd_from}</div>}
                {m.reply_to && <button onClick={() => q && goTo(q)} className={cn("mb-1.5 block w-full text-left rounded-md px-2 py-1 text-xs truncate", mine ? "bg-black/15" : "bg-slate-100 text-slate-700")}>{q ? q.body || "[Ảnh / tệp]" : "Tin cũ hơn"}</button>}
                {fs.map((f) => <Att key={f.id} f={f} mine={mine} onZoom={setZoom} onLoad={() => { if (stick.current) toEnd(); }} />)}
                {m.body && <div className="whitespace-pre-wrap break-words">{m.body.split(/(https?:\/\/[^\s<>"']+)/g).map((p, k) => (/^https?:\/\//.test(p) ? <a key={k} href={p} target="_blank" rel="noreferrer" className="underline">{p}</a> : p))}</div>}
                {ask && <div className="mt-2 text-sm rounded-md bg-amber-50 text-amber-900 border border-amber-200 px-2 py-1.5">{ask === "duet" ? <>Chờ anh duyệt trong <a className="underline font-medium" href="https://claude.ai/messages" target="_blank" rel="noreferrer">app Claude Duet</a></> : "Chờ anh trả lời ở đây"}</div>}
                <div className={cn("text-[11px] mt-1 tabular-nums", mine ? "text-blue-100" : "text-slate-500")}>{dt(m.created_at, "HH:mm")}</div>
              </div>
              {!mine && actions}
            </div>
          </div>; })}
        {line && last && <div className="flex items-center justify-end gap-1.5 text-xs text-slate-500 pt-0.5 pr-1" role="status">{state?.job?.status === "running" && <Loader2 size={12} className="animate-spin motion-reduce:animate-none" />}{line}</div>}
      </div>
      {!atEnd && <div className="relative h-0"><button onClick={() => { stick.current = true; toEnd(); }} className="absolute left-1/2 -translate-x-1/2 -top-12 z-10 btn rounded-full px-2.5 py-2 shadow-lg" title="Xuống cuối" aria-label="Xuống cuối"><ArrowDown size={16} /></button></div>}

      <div className="shrink-0 bg-white border-t border-slate-200 p-3">
        {err && <div role="alert" className="text-sm text-red-600 mb-1">{err}</div>}
        {note && <div role="status" className="text-sm text-emerald-700 mb-1">{note}</div>}
        {reply && <div className="mb-2 flex items-center gap-2 rounded-md bg-slate-100 px-2 py-1.5 text-xs"><Reply size={14} className="text-blue-600 shrink-0" /><div className="min-w-0 flex-1 truncate">{reply.role === "user" ? "Anh" : DUET_NAME}: {reply.body || "[Ảnh / tệp]"}</div><button onClick={() => setReply(null)} className="p-1 rounded hover:bg-slate-200" aria-label="Bỏ trả lời"><X size={14} /></button></div>}
        {ups.length > 0 && <div className="flex gap-2 flex-wrap mb-2">{ups.map((u, i) => <div key={i} className="relative border border-slate-200 rounded-md bg-slate-50 p-1 text-xs max-w-[120px]" title={u.name}>{isImage(u.mime) ? <img src={`data:${u.mime};base64,${u.data}`} alt={u.name} className="h-16 rounded object-cover" /> : <div className="h-16 flex items-center px-1 truncate">{u.name}</div>}<button className="absolute -top-2 -right-2 bg-white border border-slate-200 rounded-full p-0.5" aria-label={`Bỏ ${u.name}`} onClick={() => setUps((l) => l.filter((_, k) => k !== i))}><X size={12} /></button></div>)}</div>}
        <textarea ref={ta} className="input resize-none" rows={3} maxLength={DUET_MAX_TEXT} aria-label="Nhắn cho Claude Duet" placeholder="Nhắn việc cho Duet… (Enter gửi, Shift+Enter xuống dòng, dán ảnh Ctrl+V)" value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia("(min-width: 768px)").matches) { e.preventDefault(); send(); } else if (e.key === "Escape") setReply(null); }}
          onPaste={(e) => { const fs = Array.from(e.clipboardData.files); if (fs.length) { e.preventDefault(); add(fs); } }} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); add(Array.from(e.dataTransfer.files)); }} />
        <input ref={pick} type="file" multiple accept={DUET_ACCEPT} className="hidden" onChange={(e) => { add(Array.from(e.target.files || [])); e.target.value = ""; }} />
        <div className="flex items-center gap-2 mt-2">
          <button className="tbtn" onClick={() => pick.current?.click()} title="Đính kèm ảnh, PDF, Excel, Word"><Paperclip size={15} /> Đính kèm</button>
          <button className={cn("ml-auto inline-flex items-center gap-1.5 rounded-md px-4 text-sm font-semibold h-9", can ? "bg-blue-600 hover:bg-blue-700 text-white shadow-sm cursor-pointer" : "bg-slate-200 text-slate-500 cursor-not-allowed dark-send-off")} disabled={!can} onClick={send}><Send size={15} /> {sending ? "Đang gửi…" : "Gửi"}</button>
        </div>
      </div>
      {zoom && <Lightbox images={[{ url: zoom }]} index={0} onClose={() => setZoom(null)} />}
      {fwd && <ForwardDialog text={fwd} excludeId="" hideDuet onClose={(to) => { setFwd(null); if (to) { setNote("Đã chuyển tiếp tới " + to); setTimeout(() => setNote(""), 3000); } }} />}
    </>
  );
}

const cache = new Map<string, string>(); // file_id → blob: url, giữ trong lúc mở trang
/** Ảnh chỉ tải khi cuộn tới: nội dung nằm trong database, không có link công khai. */
function Att({ f, mine, onZoom, onLoad }: { f: DuetFile; mine: boolean; onZoom: (u: string) => void; onLoad: () => void }) {
  const [url, setUrl] = useState(cache.get(f.id) || ""); const [state, setState] = useState<"" | "busy" | "bad">(""); const el = useRef<HTMLDivElement>(null);
  const get = useCallback(async () => {
    const c = cache.get(f.id); if (c) return c;
    const { data, error } = await supabaseBrowser().rpc("crm_duet_file", { p_id: f.id });
    if (error || typeof data !== "string") return "";
    const u = URL.createObjectURL(b64ToBlob(data, f.mime)); cache.set(f.id, u); return u;
  }, [f.id, f.mime]);
  useEffect(() => {
    if (!isImage(f.mime) || url || !el.current) return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); get().then((u) => (u ? setUrl(u) : setState("bad"))); } }, { rootMargin: "300px" });
    io.observe(el.current); return () => io.disconnect();
  }, [f.mime, url, get]);
  if (isImage(f.mime)) return <div ref={el} className="mb-1">{url ? <button onClick={() => onZoom(url)} aria-label={`Xem ảnh ${f.name}`}><img src={url} alt={f.name} onLoad={onLoad} className="rounded-lg max-h-60 cursor-zoom-in" /></button> : <div className={cn("rounded-lg h-40 w-40 grid place-items-center text-xs", mine ? "bg-black/15" : "bg-slate-100 text-slate-500")}>{state === "bad" ? "Không mở được ảnh" : "Đang tải ảnh…"}</div>}</div>;
  const open = async () => { setState("busy"); const u = await get(); setState(u ? "" : "bad"); if (u) { const a = document.createElement("a"); a.href = u; a.download = f.name; a.click(); } };
  return <button onClick={open} className={cn("mb-1 flex items-center gap-2 rounded-md px-2 py-1.5 text-sm max-w-full", mine ? "bg-black/15" : "bg-slate-100")}><FileText size={16} className="shrink-0" /><span className="truncate">{state === "busy" ? "Đang tải…" : state === "bad" ? "Không mở được tệp" : f.name}</span></button>;
}
