import { NextRequest, NextResponse } from "next/server";
import { supabaseServer } from "@/lib/supabase/server";
import { isDuetOwner } from "@/lib/crm/duet-guard";
import { DUET_MAX_BYTES, DUET_MAX_FILES, DUET_MAX_TEXT } from "@/lib/duet";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_ITEMS = 50;
/** Chỉ tải tệp từ CDN Zalo / Facebook và kho ảnh của chính dự án, không bao giờ tải link bất kỳ trong tin nhắn. */
const CDN = /(^|\.)(zdn\.vn|zadn\.vn|fbcdn\.net|fbsbx\.com)$/i;
const ownHost = (() => { try { return new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).hostname; } catch { return ""; } })();
const hostOk = (u: string) => { try { const x = new URL(u); return x.protocol === "https:" && (CDN.test(x.hostname) || (!!ownHost && x.hostname === ownHost)); } catch { return false; } };

/** Tải một tệp về để lưu hẳn vào khung chat Duet: link Zalo / Facebook có hạn, vài ngày sau là mất. null = không lưu được. */
async function grab(url: string): Promise<string | null> {
  try {
    if (!hostOk(url)) return null;
    const r = await fetch(url, { signal: AbortSignal.timeout(12_000), cache: "no-store" });
    if (!r.ok || (r.url && !hostOk(r.url)) || Number(r.headers.get("content-length") || 0) > DUET_MAX_BYTES) return null;
    const b = Buffer.from(await r.arrayBuffer());
    return b.length && b.length <= DUET_MAX_BYTES ? b.toString("base64") : null;
  } catch { return null; }
}

/**
 * Chuyển tiếp tin từ một hội thoại sang Claude Duet: lưu chữ + bản sao ảnh/tệp vào khung chat riêng.
 * body: { from, items: [{ text, dir, attachments: [{ type, url, name }] }], note }. Không gửi gì cho khách.
 * Tệp không lưu được (video, link hết hạn, quá 5 MB, loại lạ) được ghi rõ trong tin và trả về ở `skipped`.
 */
export async function POST(req: NextRequest) {
  if (!(await isDuetOwner())) return NextResponse.json({ error: "Không tìm thấy" }, { status: 404 });
  const sb = await supabaseServer();
  const b = await req.json().catch(() => ({}));
  const from = typeof b.from === "string" ? b.from.slice(0, 200) : null;
  const items = (Array.isArray(b.items) ? b.items : []).slice(0, MAX_ITEMS);
  const note = typeof b.note === "string" ? b.note.trim().slice(0, DUET_MAX_TEXT) : "";
  const skipped: string[] = []; let sent = 0;
  const send = async (p_text: string, p_files: unknown[], p_from: string | null) => { const { error } = await sb.rpc("crm_duet_send", { p_text, p_files, p_from }); if (error) throw new Error(error.message); sent++; };
  try {
    for (const it of items) {
      const atts = (Array.isArray(it?.attachments) ? it.attachments : []).filter((a: any) => a && typeof a.url === "string").slice(0, 30);
      const got: { name: string; data: string }[] = []; const lost: string[] = [];
      for (let i = 0; i < atts.length; i += 4) {
        const part = await Promise.all(atts.slice(i, i + 4).map(async (a: any) => ({ a, data: a.type === "video" || a.type === "audio" ? null : await grab(a.url) })));
        for (const { a, data } of part) { const name = String(a.name || (a.type === "image" ? "anh.jpg" : a.type || "tệp")).slice(0, 160); if (data) got.push({ name, data }); else lost.push(name); }
      }
      const who = it?.dir === "in" ? "Khách: " : it?.dir === "out" ? "Shop: " : "";
      const text = typeof it?.text === "string" ? it.text.trim() : "";
      const body = (t: string) => t.slice(0, DUET_MAX_TEXT);
      const lostLine = (l: string[]) => (l.length ? `[Không lưu được tệp: ${l.join(", ")}]` : "");
      if (!text && !got.length && !lost.length) continue;
      for (let i = 0; i === 0 || i < got.length; i += DUET_MAX_FILES) {
        const files = got.slice(i, i + DUET_MAX_FILES); const t = i === 0 && text ? who + text : "";
        try { await send(body([t, i === 0 ? lostLine(lost) : ""].filter(Boolean).join("\n")), files, from); }
        catch (e: any) {
          // một tệp loại lạ không được làm mất cả tin: gửi từng tệp, tệp nào bị từ chối thì ghi tên lại
          if (!files.length) throw e;
          const bad: string[] = []; const ok: typeof files = [];
          for (const f of files) { try { await send("", [f], from); ok.push(f); } catch { bad.push(f.name); } }
          const all = i === 0 ? [...lost, ...bad] : bad; lost.push(...bad);
          if (t || all.length) await send(body([t, lostLine(all)].filter(Boolean).join("\n")), [], from);
        }
      }
      skipped.push(...lost);
    }
    if (note) await send(note, [], null);
  } catch (e: any) { return NextResponse.json({ error: (sent ? "Mới chuyển được một phần: " : "Chưa chuyển được: ") + e.message }, { status: 400 }); }
  if (!sent) return NextResponse.json({ error: "Không có gì để chuyển tiếp" }, { status: 400 });
  return NextResponse.json({ ok: true, sent, skipped });
}
