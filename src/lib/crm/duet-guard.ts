import "server-only";
import { supabaseServer } from "@/lib/supabase/server";

/**
 * Tài khoản Claude Duet chỉ mở cho đúng tài khoản ghi trong bảng crm_duet_owner (không theo vai trò admin).
 * Chưa chạy migration → rpc lỗi → coi như không phải chủ, ẩn với tất cả mọi người.
 */
export async function isDuetOwner(): Promise<boolean> {
  const sb = await supabaseServer();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return false;
  const { data, error } = await sb.rpc("crm_is_duet_owner");
  return !error && data === true;
}
