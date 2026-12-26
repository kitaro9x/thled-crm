/** "Claude Duet" như một tài khoản chat trong Hội thoại, chỉ chủ shop thấy. Dùng chung client + server. */
export const DUET_CONV = "duet"; // /inbox?c=duet
export const DUET_NAME = "Claude Duet";
export interface DuetMessage { id: string; seq: number; job_id: string; role: "user" | "assistant"; body: string; fwd_from: string | null; reply_to: string | null; created_at: string }
export interface DuetFile { id: string; message_id: string; name: string; mime: string; bytes: number }
export interface DuetJob { id: string; status: "queued" | "running" | "waiting" | "done" | "error"; need: "info" | "duet" | null; wake: string | null; updated_at: string }
export interface DuetState { last: { seq: number; role: "user" | "assistant"; body: string; at: string; files: number } | null; unread: number; job: Pick<DuetJob, "status" | "wake" | "updated_at"> | null }
export interface DuetUpload { name: string; mime: string; data: string }

export const DUET_MAX_TEXT = 8000;
export const DUET_MAX_FILES = 8;
export const DUET_MAX_BYTES = 5 * 1024 * 1024;
export const DUET_ACCEPT = "image/*,.pdf,.xlsx,.xls,.docx,.doc";
export const isImage = (mime: string) => mime.startsWith("image/");

/** Dòng trạng thái dưới tin cuối: nói đúng tin đang ở đâu. */
export function jobLine(j: DuetState["job"]): string {
  if (!j) return "";
  if (j.status === "running") return "Duet đang làm…";
  if (j.wake === "ok") return "Đã chuyển tới Duet";
  if (j.wake || Date.now() - new Date(j.updated_at).getTime() > 60_000) return "Chưa gọi được Duet ngay, tin đã lưu và Duet sẽ đọc ở lượt kiểm tra mỗi giờ";
  return "Đang chuyển tới Duet…";
}

/** Ảnh thu còn cạnh dài 2000px, JPEG: đủ đọc chữ trên phiếu mà nhẹ. Tệp khác giữ nguyên. Trả base64 không có đầu data:. */
export async function toUpload(f: File): Promise<DuetUpload> {
  let blob: Blob = f; let mime = f.type || "application/octet-stream"; let name = f.name || "anh";
  if (mime.startsWith("image/")) {
    let bmp: ImageBitmap;
    try { bmp = await createImageBitmap(f, { imageOrientation: "from-image" }); } catch { throw new Error(`Không đọc được ảnh "${name}"`); }
    const k = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas"); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    const ctx = c.getContext("2d")!; ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
    blob = await new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error("Không nén được ảnh"))), "image/jpeg", 0.82));
    mime = "image/jpeg"; name = name.replace(/\.[^.]+$/, "") + ".jpg";
  } else if (!/\.(pdf|xlsx?|docx?)$/i.test(name)) throw new Error(`"${name}": chỉ nhận ảnh, PDF, Excel, Word`);
  if (blob.size > DUET_MAX_BYTES) throw new Error(`"${name}" lớn hơn 5 MB`);
  const data = await new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1] || ""); r.onerror = () => no(new Error("Không đọc được tệp")); r.readAsDataURL(blob); });
  return { name: name.slice(0, 160), mime, data };
}

export const b64ToBlob = (data: string, mime: string) => new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: mime });
/** Gọi Duet dậy sau khi tin đã lưu. Hỏng cũng không mất tin. */
export const wakeDuet = () => fetch("/api/duet/wake", { method: "POST", keepalive: true }).then(() => {}, () => {});
/** Báo danh sách hội thoại tải lại dòng Claude Duet ngay */
export const DUET_EVENT = "crm:duet-changed";
export const duetChanged = () => window.dispatchEvent(new Event(DUET_EVENT));
