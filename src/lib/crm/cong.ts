import "server-only";
import type { ProductHit } from "@/lib/crm/ai";

/**
 * Cổng dữ liệu chung THLED (API chỉ đọc trên web thled.vn): nguồn chung cho giá bán + ảnh thẻ sản phẩm,
 * để CRM, bot nội bộ và các trợ lý khác báo cùng một giá. CRM vẫn TÌM mẫu bằng catalog landing như cũ
 * (tìm theo từ khoá, thông số), rồi đối chiếu GIÁ + ẢNH + ngày hiệu lực + cảnh báo với cổng.
 * Chưa cấu hình hoặc cổng lỗi/chậm → giữ dữ liệu landing, kèm cảnh báo "chưa đối chiếu".
 * Biến môi trường (Vercel): CONG_URL (vd https://www.thled.vn — luôn dùng www), CONG_KHOA_CRM (khoá mức khách).
 */

const clean = (s?: string) => (s || "").trim().replace(/^["'`]+|["'`]+$/g, "").trim();

export function congConfig() {
  const url = clean(process.env.CONG_URL).replace(/\/+$/, "");
  const key = clean(process.env.CONG_KHOA_CRM);
  return url.startsWith("https://") && key.length >= 24 ? { url, key } : null;
}

interface CongRow { dong: string; ma_thled: string; slug_anh: string | null; bien_the: string | null; gia_thled: number | null; hieu_luc_gia: string | null; anh: string | null; canh_bao: string[] }

/** Dòng landing của CRM → dòng của cổng (landing đèn vách chứa cả đèn soi tranh). */
const LINE_DONG: Record<string, string[]> = {
  "quat-tran": ["quat-tran"], "quat-panasonic": ["quat-panasonic"], "den-chum": ["den-chum"], tha: ["den-tha"],
  "op-tran": ["den-mam-op"], vach: ["den-vach", "den-soi-tranh"], "am-tran": ["am-tran-panel"], "vat-tu-led": ["vat-tu-led"],
  "cong-tac": ["thiet-bi-dien"], "panasonic-cong-tac": ["thiet-bi-dien"], nlmt: ["den-nlmt"],
};

const slug = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/gi, "d").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const vnd = (n: number) => Math.round(n).toLocaleString("vi-VN").replace(/,/g, ".");
const uniq = <T,>(a: T[]) => Array.from(new Set(a));

const CHUA_DOI_CHIEU = "Chưa đối chiếu được với cổng dữ liệu chung — giá theo landing, chưa có ngày hiệu lực.";
const KHONG_CO_TRONG_CONG = "Mẫu chưa có trong cổng dữ liệu chung — giá theo landing, chưa có ngày hiệu lực.";

/** Thay giá + ảnh của các mẫu vừa tìm được bằng dữ liệu của cổng. Không bao giờ ném lỗi. */
export async function doiChieuCong(hits: ProductHit[]): Promise<ProductHit[]> {
  const cfg = congConfig();
  if (!cfg || !hits.length) return hits;
  const codes = uniq(hits.map((h) => (h.code || "").replace(/,/g, " ").trim()).filter(Boolean)).slice(0, 50);
  let rows: CongRow[];
  try {
    const u = new URL(cfg.url + "/api/cong/v1/san-pham");
    u.searchParams.set("ma", codes.join(","));
    const res = await fetch(u, { headers: { Authorization: `Bearer ${cfg.key}` }, signal: AbortSignal.timeout(6000), cache: "no-store" });
    if (!res.ok) throw new Error(`cổng trả ${res.status}`);
    rows = ((await res.json())?.ket_qua || []) as CongRow[];
  } catch {
    return hits.map((h) => ({ ...h, nguon_gia: "landing" as const, canh_bao: [CHUA_DOI_CHIEU] }));
  }
  return hits.map((h) => {
    const s = slug(h.code || ""); const lc = (h.code || "").toLowerCase();
    const dongs = h.line ? LINE_DONG[h.line] : null;
    const r = rows.filter((x) => (x.slug_anh === s || x.ma_thled.toLowerCase() === lc) && (!dongs || dongs.includes(x.dong)));
    if (!r.length) return { ...h, nguon_gia: "landing" as const, canh_bao: [KHONG_CO_TRONG_CONG] };
    const coGia = r.filter((x) => x.gia_thled != null).sort((a, b) => (a.gia_thled as number) - (b.gia_thled as number));
    const canh_bao = uniq(r.flatMap((x) => x.canh_bao || []));
    const anh = r.find((x) => x.anh)?.anh ?? h.image_url;
    const ngay = r.map((x) => x.hieu_luc_gia).filter(Boolean).sort().pop() ?? null;
    // Cổng không có giá số (vd "Liên hệ", hoặc mẫu chỉ có giá chữ trên landing) → giữ chuỗi giá landing, vẫn báo cảnh báo của cổng
    if (!coGia.length) return { ...h, image_url: anh, gia_ngay: ngay, canh_bao, nguon_gia: "cong" as const, gia_sizes: [] };
    const price_text = r.length === 1
      ? vnd(coGia[0].gia_thled as number)
      : r.map((x) => `${x.bien_the || "mặc định"}: ${x.gia_thled != null ? vnd(x.gia_thled) + "đ" : "liên hệ"}`).join(" · ");
    return { ...h, price_text, price_from: coGia[0].gia_thled, image_url: anh, gia_ngay: ngay, canh_bao, nguon_gia: "cong" as const, gia_sizes: coGia.map((x) => x.gia_thled as number) };
  });
}

/** Tổng số dòng giá (tính từng size) có ảnh của một dòng sản phẩm trong khoảng giá — để AI nói rõ "có N mẫu, đang hiện M". Lỗi → null. */
export async function demTheoGia(line: string | null | undefined, min?: number | null, max?: number | null): Promise<number | null> {
  const cfg = congConfig(); const dongs = line ? LINE_DONG[line] : null;
  if (!cfg || !dongs || (min == null && max == null)) return null;
  try {
    const dem = await Promise.all(dongs.map(async (dong) => {
      const u = new URL(cfg.url + "/api/cong/v1/san-pham");
      u.searchParams.set("dong", dong); u.searchParams.set("co_anh", "1"); u.searchParams.set("limit", "1");
      if (min != null) u.searchParams.set("gia_min", String(Math.round(min)));
      if (max != null) u.searchParams.set("gia_max", String(Math.round(max)));
      const res = await fetch(u, { headers: { Authorization: `Bearer ${cfg.key}` }, signal: AbortSignal.timeout(6000), cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      return Number((await res.json())?.tong) || 0;
    }));
    return dem.reduce((s, n) => s + n, 0);
  } catch { return null; }
}

/** Lọc lại theo khoảng giá bằng giá TỪNG SIZE của cổng (landing chỉ lọc theo giá "từ" của size nhỏ nhất). */
export function trongKhoangGia(hits: ProductHit[], min?: number | null, max?: number | null) {
  if (min == null && max == null) return hits;
  return hits.filter((h) => !h.gia_sizes?.length || h.gia_sizes.some((g) => (min == null || g >= min) && (max == null || g <= max)));
}

/** Cảnh báo của cổng khiến AI trực thay KHÔNG được tự gửi giá (giá quá hạn, giá liên hệ, thẻ có thể in giá cũ). */
export const canhBaoChanGui = (h: ProductHit) => (h.canh_bao || []).find((c) => /quá \d+ ngày|liên hệ|in giá cũ|kiểm giá in/i.test(c)) || null;
