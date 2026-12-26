import { notFound } from "next/navigation";
import { isDuetOwner } from "@/lib/crm/duet-guard";
import { DuetClient } from "@/components/DuetClient";

export const dynamic = "force-dynamic";
export const metadata = { title: "Giao việc Duet — THLED CRM" };

/** Khung giao việc riêng của chủ shop cho Claude Duet. Người khác, kể cả admin, thấy trang 404. */
export default async function Page() {
  if (!(await isDuetOwner())) notFound();
  return <DuetClient />;
}
