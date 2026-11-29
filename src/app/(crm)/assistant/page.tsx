import { AssistantClient } from "@/components/AssistantClient";

export const dynamic = "force-dynamic";
export const metadata = { title: "Trợ lý AI — THLED CRM" };

/** Trang chat riêng với Trợ lý AI: hỏi giá / mẫu / ảnh / chính sách, xem lưới ảnh mẫu cỡ lớn. Đăng nhập do layout (crm) kiểm. */
export default function Page() {
  return <AssistantClient />;
}
