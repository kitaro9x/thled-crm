import type { SupabaseClient } from "@supabase/supabase-js";
import { after } from "next/server";

/**
 * Lưu bản sao ảnh khách/NCC gửi (Zalo cá nhân, Fanpage) vào Supabase Storage.
 *
 * Vì sao: link ảnh trong tin nhắn là link CDN của Zalo (zdn.vn) / Facebook (fbcdn.net) — có hạn, sau vài ngày mở không
 * được, và một số môi trường chạy tự động không tải được. CRM tải ảnh về ngay khi nhận tin, lưu một bản vào bucket
 * `crm-media` (thư mục `luu-anh/`), rồi đổi `url` của đính kèm sang link bản lưu; link gốc giữ ở `orig_url`.
 * Nhờ đổi thẳng `url`, mọi chỗ đang đọc ảnh (khung chat, thư viện ảnh, chuyển tiếp, trợ lý AI, bản tổng hợp hằng ngày
 * đọc bảng crm_messages) tự dùng bản lưu mà không phải sửa thêm.
 *
 * Hai đường chạy:
 *  1. Ngay sau khi nhận tin (ingestMessage → scheduleMediaArchive, chạy sau khi đã trả lời webhook nên không làm chậm nhận tin).
 *  2. Cron mỗi phút (archivePendingMedia) quét tin vài ngày gần đây còn sót / lần trước lỗi, thử lại tối đa MAX_TRIES lần.
 *
 * Đánh dấu đã xử lý xong một tin: crm_messages.raw.media_archive = "done" (không cần thêm cột / migration).
 */

export const MEDIA_BUCKET = "crm-media";
const PREFIX = "luu-anh";
/** Chỉ tải từ CDN của Zalo / Facebook — không bao giờ tải link bất kỳ trong tin nhắn. */
const SOURCE_HOST_OK = /(^|\.)(zdn\.vn|zadn\.vn|fbcdn\.net|fbsbx\.com)$/i;
const MAX_BYTES = 20 * 1024 * 1024; // bucket crm-media giới hạn 25 MB / tệp
const MAX_TRIES = 3;
const FETCH_TIMEOUT_MS = 10_000;
const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/heic": "heic", "image/heif": "heif", "image/bmp": "bmp" };

type Att = { type?: string; url?: string; orig_url?: string; stored_at?: string; archive_tries?: number; archive_error?: string; [k: string]: unknown };
type MsgRow = { id: string; conversation_id: string; sent_at: string | null; attachments: Att[] | null; raw: Record<string, unknown> | null };

const hostOk = (u: string) => { try { const x = new URL(u); return x.protocol === "https:" && SOURCE_HOST_OK.test(x.hostname); } catch { return false; } };

/** Đính kèm này cần lưu bản sao không (ảnh, link Zalo/FB, chưa lưu, chưa thử quá số lần). */
export const needsArchive = (a: Att | null | undefined) =>
  !!a && a.type === "image" && typeof a.url === "string" && !a.stored_at && hostOk(a.url) && (a.archive_tries || 0) < MAX_TRIES;

const hasPending = (atts: Att[] | null | undefined) => Array.isArray(atts) && atts.some(needsArchive);

async function download(url: string): Promise<{ buf: Buffer; contentType: string }> {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (res.url && !hostOk(res.url)) throw new Error("chuyển hướng ra ngoài CDN Zalo/FB");
  const contentType = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase().replace("image/jpg", "image/jpeg");
  if (!contentType.startsWith("image/")) throw new Error(`không phải ảnh (${contentType || "không rõ"})`);
  const len = Number(res.headers.get("content-length") || 0);
  if (len > MAX_BYTES) throw new Error("ảnh quá lớn");
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw new Error("ảnh rỗng");
  if (buf.length > MAX_BYTES) throw new Error("ảnh quá lớn");
  return { buf, contentType };
}

/** Lưu bản sao các ảnh của MỘT tin nhắn. Không bao giờ ném lỗi; trả về số ảnh lưu được. */
/** `deadline` (ms, Date.now()): quá giờ thì dừng, ảnh còn lại để lượt sau (tin chưa đánh dấu xong). */
export async function archiveMessageMedia(db: SupabaseClient, messageId: string, row?: MsgRow, deadline?: number): Promise<number> {
  try {
    const m = row ?? ((await db.from("crm_messages").select("id,conversation_id,sent_at,attachments,raw").eq("id", messageId).maybeSingle()).data as MsgRow | null);
    if (!m || (m.raw as any)?.media_archive === "done") return 0;
    const atts: Att[] = Array.isArray(m.attachments) ? m.attachments.map((a) => ({ ...a })) : [];
    const month = (m.sent_at || new Date().toISOString()).slice(0, 7); // yyyy-mm
    let saved = 0, touched = false;

    for (let i = 0; i < atts.length; i++) {
      const a = atts[i];
      if (!needsArchive(a)) continue;
      if (deadline && Date.now() > deadline) break;
      touched = true;
      try {
        const { buf, contentType } = await download(a.url!);
        // đường dẫn có id hội thoại + id tin (UUID, không đoán được) → chạy lại nhiều lần vẫn ghi đè đúng một tệp
        const path = `${PREFIX}/${month}/${m.conversation_id}/${m.id}-${i}.${EXT[contentType] || "img"}`;
        const { error } = await db.storage.from(MEDIA_BUCKET).upload(path, buf, { contentType, upsert: true, cacheControl: "31536000" });
        if (error) throw new Error("Storage: " + error.message);
        const { data } = db.storage.from(MEDIA_BUCKET).getPublicUrl(path);
        atts[i] = { ...a, url: data.publicUrl, orig_url: a.orig_url || a.url, stored_at: new Date().toISOString(), archive_error: undefined };
        saved++;
      } catch (e: any) {
        atts[i] = { ...a, archive_tries: (a.archive_tries || 0) + 1, archive_error: String(e?.message || e).slice(0, 200) };
      }
    }

    const done = !atts.some(needsArchive); // mọi ảnh đã lưu xong hoặc đã thử đủ số lần
    const patch: Record<string, unknown> = {};
    if (touched) patch.attachments = atts.map((a) => JSON.parse(JSON.stringify(a))); // bỏ khoá undefined
    if (done) patch.raw = { ...(m.raw || {}), media_archive: "done" };
    if (Object.keys(patch).length) {
      const { error } = await db.from("crm_messages").update(patch).eq("id", m.id);
      if (error) console.error("media-archive update", m.id, error.message);
    }
    return saved;
  } catch (e) {
    console.error("media-archive", messageId, e);
    return 0;
  }
}

/**
 * Gọi ngay sau khi lưu tin nhắn mới: nếu có ảnh Zalo/FB thì lưu bản sao, chạy SAU khi đã trả lời request
 * (next/server `after`) để không làm chậm webhook / worker. Ngoài phạm vi request thì chạy nền như thường.
 */
export function scheduleMediaArchive(db: SupabaseClient, messageId: string, attachments: unknown) {
  if (!hasPending(attachments as Att[] | null | undefined)) return;
  const run = () => archiveMessageMedia(db, messageId).then(() => undefined);
  try { after(run); } catch { void run(); }
}

/**
 * Cron: quét tin có ảnh trong `days` ngày gần đây chưa đánh dấu xong, lưu tối đa `maxImages` ảnh hoặc tới khi hết `budgetMs`.
 * Tin không có ảnh cần lưu (vd ảnh CRM tự gửi, đã nằm trên Storage) được đánh dấu xong để lần sau không quét lại.
 */
export async function archivePendingMedia(db: SupabaseClient, o: { days?: number; maxImages?: number; budgetMs?: number } = {}) {
  const t0 = Date.now();
  const days = o.days ?? 3, maxImages = o.maxImages ?? 15, budgetMs = o.budgetMs ?? 10_000;
  const since = new Date(Date.now() - days * 86400_000).toISOString();
  const { data, error } = await db.from("crm_messages")
    .select("id,conversation_id,sent_at,attachments,raw")
    .gte("sent_at", since)
    .filter("attachments", "cs", JSON.stringify([{ type: "image" }])) // jsonb chứa ít nhất 1 đính kèm ảnh
    .is("raw->>media_archive", null)
    .order("sent_at", { ascending: false })
    .limit(100);
  if (error) { console.error("media-archive scan", error.message); return { saved: 0, checked: 0 }; }

  let saved = 0, checked = 0;
  const skip: MsgRow[] = [];
  for (const m of (data || []) as MsgRow[]) {
    if (!hasPending(m.attachments)) { skip.push(m); continue; }
    if (saved >= maxImages || Date.now() - t0 > budgetMs) break;
    checked++;
    saved += await archiveMessageMedia(db, m.id, m, t0 + budgetMs);
  }
  // đánh dấu xong cho tin không còn ảnh cần lưu (song song, ít dòng)
  await Promise.all(skip.slice(0, 50).map((m) => db.from("crm_messages").update({ raw: { ...(m.raw || {}), media_archive: "done" } }).eq("id", m.id)));
  return { saved, checked };
}
