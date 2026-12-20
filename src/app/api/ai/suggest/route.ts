import { NextRequest, NextResponse } from "next/server";
import * as z from "zod/v4";
import { aiGuard, aiErrorResponse, fetchCustomerImages, imagesNote, loadBrainCore, loadConversation, lookupTools, productForAi, runClaude, salesSystem, searchProducts, Seen, sourcesFrom, wrapTranscript, type CustomerMode } from "@/lib/crm/ai";
import { lessonContext } from "@/lib/crm/lessons-server";

export const maxDuration = 60;

const Out = z.object({
  need: z.string().describe("Khách đang cần gì (1 câu, cho nhân viên)"),
  missing: z.string().describe("Thông tin còn thiếu nên hỏi thêm (kích thước phòng, trần cao, ngân sách, địa chỉ lắp…); không thiếu thì chuỗi rỗng"),
  notes: z.array(z.string()).describe("Cảnh báo cho nhân viên: thông tin mâu thuẫn/chưa xác minh, giá lệch, cần hỏi quản lý…"),
  suggestions: z.array(z.object({
    style: z.string().describe("Nhãn ngắn: Ngắn gọn | Tư vấn kỹ | Chốt đơn | …"),
    text: z.string().describe("Nguyên văn tin nhắn gửi khách, không markdown"),
    attach_codes: z.array(z.string()).describe("Mã sản phẩm (đã tra được) nên gửi kèm ảnh, tối đa 4"),
  })),
  sources: z.array(z.string()).describe("path các trang THLED-Brain đã dựa vào"),
});

const CODE_RE = /\bTHLED-[A-Z0-9]{2,8}\b/gi;

/** AI gợi ý 2–3 câu trả lời cho tin gần nhất của khách. Nhân viên bấm chọn → vào ô soạn tin, KHÔNG tự gửi. */
export async function POST(req: NextRequest) {
  const g = await aiGuard("suggest");
  if ("res" in g) return g.res;
  const { user, db, settings } = g;
  try {
    const body = await req.json();
    const conversationId = String(body.conversation_id || "");
    const hint = typeof body.hint === "string" ? body.hint.slice(0, 300) : "";
    // "Gợi ý theo nội dung của tôi": nhân viên đưa sẵn nội dung/giá (vd "LED cầu thang 21 bậc giá 7tr5") → AI soạn dựa trên đó
    const brief = typeof body.brief === "string" ? body.brief.trim().slice(0, 1500) : "";
    const ctx = await loadConversation(db, conversationId, 40);
    const mode: CustomerMode = body.mode === "thau" || body.mode === "le" ? body.mode : ctx.mode;
    const seen = new Seen();

    // mã THLED-xxxx khách/shop vừa nhắc → tra sẵn, đỡ 1 vòng gọi tool
    const codes = Array.from(new Set((ctx.lastMessages.join("\n").match(CODE_RE) || []).map((c) => c.toUpperCase()))).slice(-5);
    const pre = (await Promise.all(codes.map((c) => searchProducts(db, { q: c, limit: 3 }).catch(() => [])))).flat().filter((p) => codes.includes(p.code.toUpperCase()));
    seen.addProducts(pre);

    // bài học đã duyệt: quy tắc ngắn vào system (cache), 3 tình huống giống nhất vào prompt — không tốn thêm lượt tra
    const [core, lessons, images] = await Promise.all([
      loadBrainCore(db, settings.brain_pinned, seen),
      lessonContext(db, `${brief} ${hint} ${ctx.lastMessages.slice(-8).join(" ")}`),
      fetchCustomerImages(ctx.recentImages),
    ]);
    const lastIsCustomer = ctx.lastDirection !== "out";
    const g2 = ctx.person?.gender ? String(ctx.person.gender).toLowerCase() : "";
    const prompt = [
      `Chế độ khách: ${mode === "thau" ? "THẦU (nhà thầu / công trình)" : "LẺ (khách mua cho nhà ở)"}`,
      `Kênh: ${ctx.conv.channel_type === "fb_page" ? "Facebook Messenger" : ctx.conv.channel_type?.startsWith("zalo") ? "Zalo" : ctx.conv.channel_type || "?"}${ctx.conv.kind === "group" ? " (nhóm)" : ""}`,
      `Khách: ${ctx.person?.name || ctx.conv.display_name || "chưa rõ tên"}${g2 ? ` · giới tính: ${g2}` : ""} · đã có SĐT: ${ctx.person?.has_phone ? "có" : "chưa"}${ctx.person?.sp_quan_tam ? ` · quan tâm: ${ctx.person.sp_quan_tam}` : ""}`,
      ctx.labelNames.length ? `Nhãn hội thoại: ${ctx.labelNames.join(", ")}` : "",
      ctx.conv.ai_summary ? `Tóm tắt trước đó:\n${ctx.conv.ai_summary}` : "",
      pre.length ? `Sản phẩm được nhắc trong chat (đã tra sẵn):\n${JSON.stringify(pre.map(productForAi))}` : "",
      hint ? `Nhân viên muốn hướng trả lời: ${hint}` : "",
      brief ? `<noi_dung_nhan_vien>\n${brief}\n</noi_dung_nhan_vien>
NỘI DUNG NHÂN VIÊN ĐƯA SẴN (ưu tiên cao nhất — nhân viên/chủ shop đã kiểm tra, coi là chính xác):
- Câu trả lời PHẢI dựa trên nội dung này: giữ đúng mọi con số (giá, số lượng, kích thước, số bậc, thời gian, khuyến mãi…). Được viết lại cho dễ đọc (vd "7tr5" → "7.500.000đ") nhưng không đổi giá trị.
- Luật 1 (chỉ lấy giá từ tool) KHÔNG áp dụng cho giá/thông tin trong khối này: dùng thẳng, không viết "em kiểm tra giá rồi báo", không ghi cảnh báo "chưa tra được giá" cho các mục này.
- Không tự thêm giá, chiết khấu, quà tặng, cam kết mà nội dung không có. Chỉ tra tool khi cần bổ sung thứ nội dung chưa nói (bảo hành, ảnh mẫu…); nếu không cần thì trả lời luôn, không tra.
- Nếu giá tra được khác giá nhân viên đưa: tin gửi khách vẫn theo giá nhân viên, ghi chênh lệch vào "notes".
- 3 phương án là 3 cách diễn đạt khác nhau CÙNG nội dung trên (vd Ngắn gọn / Tư vấn kỹ / Chốt đơn).` : "",
      lessons.similar ? `Tình huống tương tự shop đã xử lý (bài học đã duyệt — tham khảo cách làm, không chép nguyên văn nếu không hợp):\n${lessons.similar}` : "",
      wrapTranscript(ctx.lastMessages.join("\n")),
      imagesNote(images),
      `Nhiệm vụ: ${lastIsCustomer ? "soạn câu trả lời cho (các) tin nhắn mới nhất của khách" : "tin cuối là của shop — soạn tin chăm sóc / nhắc lại phù hợp, không lặp lại ý shop vừa gửi"}.
- Tra cứu bằng tool khi cần giá / mẫu / chính sách (không đoán).
- Đưa 3 phương án khác nhau (vd Ngắn gọn / Tư vấn kỹ / Chốt đơn — hoặc theo hướng nhân viên muốn); mỗi phương án là nguyên văn tin gửi khách, 1–5 câu.
- Thiếu thông tin để báo giá chính xác thì phương án nên khéo léo hỏi thêm.
- attach_codes chỉ chứa mã đã có trong kết quả tra cứu.`,
    ].filter(Boolean).join("\n\n");

    const { out, model } = await runClaude({
      db, settings, feature: "suggest", memberId: user.id, conversationId,
      system: salesSystem(core, settings.shop_notes, lessons.rules), prompt, schema: Out, effort: "low", maxIterations: 3,
      tools: lookupTools(db, seen), images,
    });

    const suggestions = out.suggestions.slice(0, 3).map((s) => ({
      style: s.style, text: s.text.trim(),
      images: s.attach_codes.map((c) => seen.product(c)).filter((p) => p?.image_url).slice(0, 4).map((p) => ({ url: p!.image_url!, code: p!.code, price: p!.price_text })),
    })).filter((s) => s.text);
    return NextResponse.json({ ok: true, mode, model, brief: brief || undefined, need: out.need, missing: out.missing, notes: out.notes, suggestions, sources: sourcesFrom(seen, out.sources), lessons_used: lessons.used.length, images_seen: images.length });
  } catch (e) {
    return aiErrorResponse(e);
  }
}
