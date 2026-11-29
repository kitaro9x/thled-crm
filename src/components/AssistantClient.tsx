"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Sparkles, Send, RotateCcw, Copy, Download, ExternalLink, X, ChevronLeft, ChevronRight, ChevronDown, AlertTriangle, Check, Forward } from "lucide-react";
import { cn } from "@/lib/utils";
import { imageName } from "@/lib/ai-config";
import { SourceChips, type AiMode, type AiSourceRef } from "@/components/inbox/AiSuggest";
import { SafeImg, useElapsed } from "@/components/inbox/SafeImg";
import { ForwardDialog } from "@/components/inbox/ForwardDialog";

interface Product { code: string; line: string | null; price: string | null; image_url: string | null; url: string | null; specs: Record<string, any> | null; note: string; price_date?: string | null; warnings?: string[] }
interface AskRes { mode: AiMode; answer: string; products: Product[]; notes: string[]; sources: AiSourceRef[]; total?: number | null; more?: boolean }
interface Turn { q: string; res?: AskRes; err?: string }

const EXAMPLES = ["Quạt trần dưới 3 triệu", "Đèn chùm pha lê từ 5 đến 10 triệu", "Quạt trần 1m4 có đèn dưới 4 triệu?", "Bảo hành đèn chùm bao lâu, có lắp tận nhà không?"];
const SPEC_LABEL: Record<string, string> = { kich_thuoc: "Kích thước", duong_kinh: "Đường kính", mau_chinh: "Màu", mau_sac: "Màu", dong_co: "Động cơ", den: "Đèn", nguon_sang: "Nguồn sáng", cong_suat: "Công suất" };
const specLine = (s: Record<string, any> | null) => s ? Object.entries(SPEC_LABEL).map(([k, l]) => (s[k] ? `${l}: ${s[k]}` : null)).filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).slice(0, 3).join(" · ") : "";
const dmy = (d?: string | null) => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : null);
/** giá nhiều size ("42 inch: 2.300.000đ · 52 inch: 2.840.000đ") → mỗi size một dòng; giá chỉ có số → thêm "đ" */
const priceLines = (p: string | null) => (p ? p.split(" · ").map((x) => (/^\d[\d.]*$/.test(x.trim()) ? `${x.trim()}đ` : x.trim())) : []);
const HISTORY_TURNS = 4;
const STORE_KEY = "thled.assistant.v1";
const KEEP_TURNS = 30;
/** số ảnh tối đa chọn gửi 1 lượt (bằng giới hạn ảnh đính kèm của ô soạn tin) */
const MAX_PICK = 10;

/**
 * Trang "Trợ lý" toàn màn hình: cùng bộ não với khung trợ lý ở cột phải màn Hội thoại (/api/ai/ask) nhưng hiện lưới thẻ ảnh lớn
 * (tới 20 mẫu / lượt), xem ảnh phóng to, chép mã + giá, tải ảnh. Tích chọn tối đa 10 mẫu → "Gửi cho khách" → chọn hội thoại
 * (dùng lại hộp "Chuyển tiếp tới…" của màn Hội thoại): nhân viên tự chọn khách và bấm Gửi, trang không tự gửi gì.
 * Lịch sử hỏi đáp chỉ lưu trong trình duyệt (localStorage) cho tới khi bấm "Hỏi mới".
 */
export function AssistantClient() {
  const [q, setQ] = useState(""); const [busy, setBusy] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]); const [mode, setMode] = useState<AiMode>("le");
  const [ready, setReady] = useState(false);
  const [done, setDone] = useState<Record<string, boolean>>({});
  const [view, setView] = useState<{ list: Product[]; i: number } | null>(null);
  const [picked, setPicked] = useState<Product[]>([]); const [withText, setWithText] = useState(true);
  const [sending, setSending] = useState(false); const [sentMsg, setSentMsg] = useState("");
  const sec = useElapsed(busy);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try { const s = JSON.parse(localStorage.getItem(STORE_KEY) || "null"); if (s && Array.isArray(s.turns)) { setTurns(s.turns.filter((t: Turn) => t && typeof t.q === "string" && (t.res || t.err))); if (s.mode === "thau" || s.mode === "le") setMode(s.mode); } } catch { /* dữ liệu cũ hỏng → bỏ qua */ }
    setReady(true);
  }, []);
  useEffect(() => { if (ready) try { localStorage.setItem(STORE_KEY, JSON.stringify({ mode, turns: turns.filter((t) => t.res || t.err).slice(-KEEP_TURNS) })); } catch { /* đầy bộ nhớ → không lưu */ } }, [ready, turns, mode]);
  useEffect(() => { if (turns.length) endRef.current?.scrollIntoView({ block: "end", behavior: "smooth" }); }, [turns.length, busy]);

  const ask = async (question = q) => {
    const text = question.trim(); if (!text || busy) return;
    const history = turns.filter((t) => t.res).slice(-HISTORY_TURNS).map((t) => ({ q: t.q, a: t.res!.answer, codes: t.res!.products.map((p) => p.code) }));
    const idx = turns.length;
    setTurns((ts) => [...ts, { q: text }]); setQ(""); setBusy(true);
    const put = (patch: Partial<Turn>) => setTurns((ts) => ts.map((t, i) => (i === idx ? { ...t, ...patch } : t)));
    try {
      const r = await fetch("/api/ai/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question: text, mode, history, wide: true }) });
      const j = await r.json().catch(() => ({ error: `Lỗi ${r.status}` }));
      if (!r.ok) put({ err: j.error || "AI tra cứu thất bại" }); else put({ res: j });
    } catch (e: any) { put({ err: e?.message || "Mất kết nối" }); }
    finally { setBusy(false); }
  };
  const reset = () => { setTurns([]); setDone({}); setQ(""); setPicked([]); setSentMsg(""); };
  const isPicked = (p: Product) => picked.some((x) => x.code === p.code);
  const togglePick = (p: Product) => { setSentMsg(""); setPicked((l) => (l.some((x) => x.code === p.code) ? l.filter((x) => x.code !== p.code) : l.length >= MAX_PICK ? l : [...l, p])); };
  const pickText = () => picked.map((p) => `${p.code}${p.price ? `: ${priceLines(p.price).join(" · ")}` : ""}`).join("\n");
  const pickWarn = picked.filter((p) => (p.warnings || []).length || !p.price).length;
  const flash = (k: string) => { setDone((d) => ({ ...d, [k]: true })); setTimeout(() => setDone((d) => ({ ...d, [k]: false })), 1500); };
  const copy = async (k: string, p: Product) => {
    const text = [`${p.code}${p.price ? ` — ${priceLines(p.price).join(" · ")}` : ""}`, specLine(p.specs)].filter(Boolean).join("\n");
    try { await navigator.clipboard.writeText(text); flash(k); } catch { /* trình duyệt chặn clipboard */ }
  };
  const download = async (k: string, p: Product) => {
    if (!p.image_url) return;
    try {
      const blob = await (await fetch(p.image_url)).blob();
      const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = imageName(p.code, p.image_url); a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000); flash(k);
    } catch { window.open(p.image_url, "_blank", "noopener"); } // ảnh không cho tải chéo trang → mở tab mới để lưu tay
  };

  const lastIdx = turns.length - 1;
  return (
    <div className="h-full flex flex-col bg-slate-50">
      <header className="shrink-0 border-b border-slate-200 bg-white px-3 md:px-6 py-2 flex items-center gap-2">
        <Sparkles size={18} className="text-violet-600" />
        <div className="min-w-0">
          <div className="font-semibold text-sm md:text-base leading-tight">Trợ lý AI</div>
          <div className="hidden sm:block text-[11px] text-slate-500 truncate">Hỏi giá, mẫu, ảnh, chính sách · không gửi gì cho khách</div>
        </div>
        <div className="ml-auto flex items-center gap-2 shrink-0">
          <div className="flex rounded-md border border-slate-200 overflow-hidden text-xs" title="Đang tư vấn cho khách lẻ hay nhà thầu">
            {(["le", "thau"] as AiMode[]).map((m) => <button key={m} onClick={() => setMode(m)} className={cn("px-2.5 py-1 whitespace-nowrap", mode === m ? "bg-blue-600 text-white" : "bg-white text-slate-600 hover:bg-slate-100")}>{m === "le" ? "Khách lẻ" : "Nhà thầu"}</button>)}
          </div>
          {turns.length > 0 && <button className="btn text-xs whitespace-nowrap" disabled={busy} onClick={reset} title="Xoá cuộc hỏi đáp, bắt đầu lại"><RotateCcw size={13} /> <span className="hidden sm:inline">Hỏi mới</span></button>}
        </div>
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="max-w-6xl mx-auto px-3 md:px-6 py-4 space-y-5">
          {!turns.length && !busy && ready && <div className="text-center py-10 md:py-16">
            <Sparkles size={32} className="mx-auto text-violet-500 mb-3" />
            <div className="font-semibold text-base md:text-lg">Anh/chị cần tra gì?</div>
            <p className="text-sm text-slate-500 mt-1 mb-4">Giá và ảnh lấy từ cổng dữ liệu chung THLED, kèm ngày hiệu lực giá.</p>
            <div className="flex flex-wrap justify-center gap-2">{EXAMPLES.map((x) => <button key={x} className="fchip text-sm px-3 py-1" onClick={() => ask(x)}>{x}</button>)}</div>
          </div>}

          {turns.map((t, ti) => <section key={ti} className="space-y-3">
            <div className="flex justify-end"><div className="max-w-[85%] rounded-2xl rounded-br-sm bg-blue-600 text-white px-3.5 py-2 text-sm md:text-[15px] whitespace-pre-wrap">{t.q}</div></div>
            {t.err && <div className="text-sm text-red-600">{t.err}</div>}
            {t.res && <>
              <div className="card px-3.5 py-3 text-sm md:text-[15px] leading-relaxed whitespace-pre-wrap">{t.res.answer}</div>
              {t.res.notes.length > 0 && <div className="text-sm rounded-lg border border-amber-200 bg-amber-50 text-amber-900 px-3 py-2 space-y-1">{t.res.notes.map((n, i) => <div key={i} className="flex gap-1.5"><AlertTriangle size={15} className="shrink-0 mt-0.5" /> <span>{n}</span></div>)}</div>}
              {t.res.products.length > 0 && <>
                <div className="text-xs text-slate-500">
                  {t.res.total != null ? <>Có <b className="text-slate-700">{t.res.total}</b> dòng giá trong khoảng · đang hiện {t.res.products.length} mẫu</> : <>{t.res.products.length} mẫu</>}
                </div>
                <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3">
                  {t.res.products.map((p) => { const k = `${ti}:${p.code}`; const ngay = dmy(p.price_date); return <div key={k} className="card overflow-hidden flex flex-col">
                    <div className="relative">
                    {p.image_url && <label className={cn("absolute top-1.5 left-1.5 z-10 flex items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium cursor-pointer shadow", isPicked(p) ? "bg-blue-600 text-white" : "bg-slate-900/75 text-white")} title="Chọn để gửi cho khách">
                      <input type="checkbox" className="accent-blue-600" checked={isPicked(p)} disabled={!isPicked(p) && picked.length >= MAX_PICK} onChange={() => togglePick(p)} /> {isPicked(p) ? "Đã chọn" : "Chọn"}
                    </label>}
                    <button className="block w-full bg-slate-100" onClick={() => setView({ list: t.res!.products.filter((x) => x.image_url), i: Math.max(0, t.res!.products.filter((x) => x.image_url).findIndex((x) => x.code === p.code)) })} disabled={!p.image_url} title="Xem ảnh lớn">
                      <SafeImg src={p.image_url} alt={p.code} className="w-full aspect-[3/4] object-contain" />
                    </button>
                    </div>
                    <div className="p-2.5 flex-1 flex flex-col gap-1 text-sm">
                      <div className="font-semibold break-words">{p.code}</div>
                      <div className={cn("font-semibold leading-snug", p.price ? "text-blue-700" : "text-amber-700")}>
                        {p.price ? priceLines(p.price).map((l, i) => <div key={i}>{l}</div>) : "Chưa có giá — hỏi quản lý"}
                      </div>
                      {ngay && <div className="text-[11px] text-slate-500">Giá hiệu lực {ngay}</div>}
                      {(p.line || specLine(p.specs)) && <div className="text-xs text-slate-500">{[p.line, specLine(p.specs)].filter(Boolean).join(" · ")}</div>}
                      {p.note && <div className="text-xs text-slate-600">{p.note}</div>}
                      {(p.warnings || []).map((w, i) => <div key={i} className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-1.5 py-1 flex gap-1"><AlertTriangle size={12} className="shrink-0 mt-0.5" /><span>{w}</span></div>)}
                      <div className="mt-auto pt-1.5 flex flex-wrap gap-1">
                        <button className="btn px-2 py-0.5 text-xs" onClick={() => copy(k + ":c", p)} title="Chép mã + giá">{done[k + ":c"] ? <Check size={13} /> : <Copy size={13} />} Chép</button>
                        {p.image_url && <button className="btn px-2 py-0.5 text-xs" onClick={() => download(k + ":d", p)} title="Tải ảnh về máy">{done[k + ":d"] ? <Check size={13} /> : <Download size={13} />} Ảnh</button>}
                        {p.url && <a className="btn px-2 py-0.5 text-xs" href={p.url} target="_blank" rel="noreferrer" title="Mở trang trên thled.vn"><ExternalLink size={13} /></a>}
                      </div>
                    </div>
                  </div>; })}
                </div>
                {t.res.more && ti === lastIdx && !busy && <div className="flex justify-center"><button className="btn btn-primary" onClick={() => ask("xem tiếp")}><ChevronDown size={16} /> Xem tiếp</button></div>}
              </>}
              <SourceChips sources={t.res.sources} />
            </>}
          </section>)}
          {busy && <div className="text-sm text-slate-500 flex items-center gap-1.5"><Sparkles size={15} className="animate-pulse text-violet-500" /> AI đang tra cứu… {sec}s</div>}
          <div ref={endRef} />
        </div>
      </div>

      {(picked.length > 0 || sentMsg) && <div className="shrink-0 bg-blue-600 text-white px-3 md:px-6 py-2">
        <div className="max-w-6xl mx-auto flex flex-wrap items-center gap-2 text-sm">
          {sentMsg && !picked.length ? <span className="flex items-center gap-1 font-medium"><Check size={15} /> {sentMsg}</span> : <>
            <div className="flex -space-x-2">{picked.slice(0, 5).map((p) => <SafeImg key={p.code} src={p.image_url} alt={p.code} className="w-9 h-9 rounded border-2 border-white object-cover bg-slate-100" />)}</div>
            <b>Đã chọn {picked.length}/{MAX_PICK} ảnh</b>
            <label className="flex items-center gap-1 text-xs text-blue-50 cursor-pointer"><input type="checkbox" className="accent-white" checked={withText} onChange={(e) => setWithText(e.target.checked)} /> Kèm dòng mã + giá</label>
            {pickWarn > 0 && <span className="text-xs text-amber-200 flex items-center gap-1"><AlertTriangle size={13} /> {pickWarn} mẫu có cảnh báo giá — xem lại trước khi gửi</span>}
            <div className="ml-auto flex gap-2">
              <button className="btn text-xs" onClick={() => setPicked([])}>Bỏ chọn</button>
              <button className="btn font-semibold text-blue-700" onClick={() => setSending(true)}><Forward size={15} /> Gửi cho khách</button>
            </div>
          </>}
        </div>
      </div>}

      <div className="shrink-0 border-t border-slate-200 bg-white px-3 md:px-6 py-2.5">
        <div className="max-w-6xl mx-auto flex gap-2 items-end">
          <textarea className="input resize-none text-sm md:text-[15px]" rows={2} disabled={busy}
            placeholder={turns.length ? "Hỏi tiếp… (AI nhớ các câu trước, vd: thế loại 1m5 thì sao?)" : "Hỏi AI: quạt trần dưới 3 triệu? giá THLED-2042? bảo hành đèn vách?"}
            value={q} onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(); } }} />
          <button className="btn btn-primary px-3 self-stretch" disabled={busy || !q.trim()} onClick={() => ask()} title="Gửi (Enter)"><Send size={16} /> <span className="hidden md:inline">Gửi</span></button>
        </div>
      </div>

      {view && <Lightbox list={view.list} start={view.i} onClose={() => setView(null)} />}
      {sending && <ForwardDialog excludeId="" items={[{ text: withText ? pickText() : "", attachments: picked.filter((p) => p.image_url).map((p) => ({ type: "image" as const, url: p.image_url as string, name: imageName(p.code, p.image_url as string) })) }]}
        onClose={(sent) => { setSending(false); if (sent) { setSentMsg(`Đã gửi ${picked.length} ảnh${withText ? " kèm mã + giá" : ""} tới ${sent}.`); setPicked([]); } }} />}
    </div>
  );
}

/** Xem ảnh mẫu toàn màn hình: mũi tên / vuốt để chuyển mẫu, Esc hoặc bấm nền để đóng. */
function Lightbox({ list, start, onClose }: { list: Product[]; start: number; onClose: () => void }) {
  const [i, setI] = useState(start);
  const go = useCallback((d: number) => setI((x) => (x + d + list.length) % list.length), [list.length]);
  const touch = useRef<number | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); else if (e.key === "ArrowRight") go(1); else if (e.key === "ArrowLeft") go(-1); };
    window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey);
  }, [go, onClose]);
  const p = list[i]; if (!p) return null;
  return (
    <div className="fixed inset-0 z-50 bg-black/90 flex flex-col" onClick={onClose}
      onTouchStart={(e) => { touch.current = e.touches[0].clientX; }}
      onTouchEnd={(e) => { if (touch.current == null) return; const dx = e.changedTouches[0].clientX - touch.current; touch.current = null; if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1); }}>
      <div className="shrink-0 flex items-center gap-3 px-3 py-2 text-white" onClick={(e) => e.stopPropagation()}>
        <div className="min-w-0">
          <div className="font-semibold truncate">{p.code}</div>
          <div className="text-sm text-slate-300 truncate">{p.price ? priceLines(p.price).join(" · ") : "Chưa có giá"}{dmy(p.price_date) ? ` · hiệu lực ${dmy(p.price_date)}` : ""}</div>
        </div>
        <div className="ml-auto text-sm text-slate-400 shrink-0">{i + 1} / {list.length}</div>
        <button className="p-2 rounded-full hover:bg-white/10" onClick={onClose} title="Đóng (Esc)"><X size={22} /></button>
      </div>
      <div className="flex-1 min-h-0 flex items-center justify-center gap-1 px-1 pb-3">
        {list.length > 1 && <button className="hidden md:block p-2 rounded-full text-white hover:bg-white/10" onClick={(e) => { e.stopPropagation(); go(-1); }} title="Mẫu trước (←)"><ChevronLeft size={32} /></button>}
        <img src={p.image_url || ""} alt={p.code} className="max-h-full max-w-full object-contain rounded" onClick={(e) => e.stopPropagation()} />
        {list.length > 1 && <button className="hidden md:block p-2 rounded-full text-white hover:bg-white/10" onClick={(e) => { e.stopPropagation(); go(1); }} title="Mẫu sau (→)"><ChevronRight size={32} /></button>}
      </div>
    </div>
  );
}
