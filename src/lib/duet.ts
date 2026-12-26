/** Trang giao việc riêng cho Claude Duet (/duet): kiểu dữ liệu + nhãn hiển thị. */
export type DuetKind = "nhap_hang" | "don_khach" | "thu_chi" | "khac";
export type DuetStatus = "queued" | "running" | "waiting" | "done" | "error" | "cancelled";
export interface DuetJob { id: string; kind: DuetKind; status: DuetStatus; need: "info" | "duet" | null; wake: string | null; created_at: string; updated_at: string }
export interface DuetFile { id: string; message_id: string; name: string; mime: string; bytes: number }
export interface DuetMessage { id: string; job_id: string; role: "user" | "assistant"; body: string; created_at: string }

export const DUET_KINDS: { id: DuetKind; label: string; hint: string }[] = [
  { id: "nhap_hang", label: "Nhập hàng NCC", hint: "Gửi ảnh phiếu giao hàng. Nhớ ghi đã trả tiền hay chưa, không ghi thì em để công nợ." },
  { id: "don_khach", label: "Đơn khách", hint: "Ghi tên khách, SĐT, mã hàng, số lượng, giá, tiền cọc. Có ảnh thì gửi kèm." },
  { id: "thu_chi", label: "Thu chi", hint: "Ví dụ: chi 350.000 tiền xăng xe giao hàng, tiền mặt. Có ảnh chuyển khoản thì gửi kèm." },
  { id: "khac", label: "Việc khác", hint: "Ghi việc cần làm và khi nào cần xong." },
];
export const kindLabel = (k: DuetKind) => DUET_KINDS.find((x) => x.id === k)?.label || "Việc khác";

/** Chữ trạng thái nói đúng việc đang ở đâu, không hứa trả lời ngay. */
export function statusText(j: Pick<DuetJob, "status" | "need" | "wake" | "updated_at">): { label: string; note: string; tone: string } {
  switch (j.status) {
    case "queued": return j.wake === "ok" ? { label: "Đã gọi Duet", note: "Duet đang mở việc.", tone: "lchip-blue" }
      : j.wake || Date.now() - new Date(j.updated_at).getTime() > 60_000 ? { label: "Chờ Duet nhận", note: "Chưa gọi được Duet ngay. Việc vẫn được giữ, Duet nhận ở lượt kiểm tra mỗi giờ. Việc gấp anh nhắn thẳng trong app Duet.", tone: "lchip-gray" }
      : { label: "Chờ Duet nhận", note: "Đang gọi Duet…", tone: "lchip-gray" };
    case "running": return { label: "Duet đã nhận", note: "Đang làm. Kết quả sẽ hiện ở đây.", tone: "lchip-blue" };
    case "waiting": return j.need === "duet"
      ? { label: "Chờ anh trong app Duet", note: "Việc này cần anh duyệt hoặc đăng nhập trong app Claude Duet.", tone: "lchip-amber" }
      : { label: "Chờ anh trả lời", note: "Trả lời ngay bên dưới, việc sẽ quay lại hàng đợi.", tone: "lchip-amber" };
    case "done": return { label: "Xong", note: "", tone: "lchip-green" };
    case "error": return { label: "Chưa làm được", note: "Nhắn thêm bên dưới để giao lại.", tone: "lchip-red" };
    case "cancelled": return { label: "Đã huỷ", note: "", tone: "lchip-gray" };
  }
}

export const DUET_MAX_TEXT = 4000;
export const DUET_MAX_FILES = 8;
export const DUET_MAX_BYTES = 3 * 1024 * 1024;
export interface DuetUpload { name: string; mime: string; data: string }

/** Ảnh thu nhỏ còn cạnh dài 2000px, JPEG: đủ đọc chữ trên phiếu mà nhẹ. PDF giữ nguyên. Trả base64 không có đầu data:. */
export async function toUpload(f: File): Promise<DuetUpload> {
  let blob: Blob = f; let mime = f.type; let name = f.name || "anh";
  if (mime !== "application/pdf") {
    let bmp: ImageBitmap;
    try { bmp = await createImageBitmap(f, { imageOrientation: "from-image" }); } catch { throw new Error(`Không đọc được "${name}". Chỉ nhận ảnh hoặc PDF.`); }
    const k = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas"); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    const ctx = c.getContext("2d")!; ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
    blob = await new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error("Không nén được ảnh"))), "image/jpeg", 0.82));
    mime = "image/jpeg"; name = name.replace(/\.[^.]+$/, "") + ".jpg";
  }
  if (blob.size > DUET_MAX_BYTES) throw new Error(`"${name}" lớn hơn 3 MB`);
  const data = await new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1] || ""); r.onerror = () => no(new Error("Không đọc được tệp")); r.readAsDataURL(blob); });
  return { name: name.slice(0, 120), mime, data };
}
