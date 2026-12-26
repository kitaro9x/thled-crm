import { NextResponse } from "next/server";
import { supabaseServer } from "@/lib/supabase/server";
import { isDuetOwner } from "@/lib/crm/duet-guard";

export const runtime = "nodejs";
export const maxDuration = 30;

/** Chỉ gọi đúng API chạy lịch của Claude, không gửi khoá đi nơi khác dù biến môi trường bị điền nhầm. */
const FIRE_URL = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_[A-Za-z0-9]+\/fire$/;
/** Chờ gom các tin gửi sát nhau thành một lượt (giới hạn 30 lượt gọi / giờ). */
const GROUP_MS = 4_000;

/**
 * Gọi Claude Duet dậy ngay sau khi chủ shop giao việc. Chỉ gửi mã việc, không gửi nội dung hay ảnh: lượt chạy tự đọc trong database.
 * Gọi tối đa một lần cho mỗi việc, không tự thử lại: API không có khoá chống trùng, thử lại dễ thành hai lượt cùng làm.
 */
export async function POST() {
  if (!(await isDuetOwner())) return NextResponse.json({ error: "Không tìm thấy" }, { status: 404 });
  const sb = await supabaseServer();
  await new Promise((r) => setTimeout(r, GROUP_MS));
  const { data: jobs, error } = await sb.rpc("crm_duet_wake_take");
  if (error) return NextResponse.json({ error: "Không đọc được hàng đợi" }, { status: 500 });
  if (!jobs?.length) return NextResponse.json({ ok: true, fired: false });

  const url = (process.env.DUET_FIRE_URL || "").trim(); const token = (process.env.DUET_FIRE_TOKEN || "").trim();
  let result: string;
  if (!url || !token) result = "off";
  else if (!FIRE_URL.test(url)) result = "lỗi cấu hình DUET_FIRE_URL";
  else {
    try {
      const r = await fetch(url, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
        headers: { authorization: `Bearer ${token}`, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ text: `Việc mới trong hàng đợi CRM: ${(jobs as string[]).join(", ")}` }),
      });
      result = r.ok ? "ok" : `lỗi ${r.status}`;
    } catch { result = "lỗi kết nối"; }
  }
  await sb.rpc("crm_duet_wake_result", { p_jobs: jobs, p_result: result });
  return NextResponse.json({ ok: true, fired: result === "ok" });
}
