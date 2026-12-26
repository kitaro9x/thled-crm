import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { fbSendMessage } from "@/lib/crm/facebook";
import { renderTemplate, runAutomation } from "@/lib/crm/automation";
import { syncDueFeeds } from "@/lib/crm/gcal-sync";
import { processAway } from "@/lib/crm/away-server";
import { pushToMember } from "@/lib/crm/push";
import { archivePendingMedia } from "@/lib/crm/media-archive";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Cron mỗi phút (vercel.json). Việc:
 * 1. Gửi outbox đến hạn (fb_page gửi trực tiếp; zalo để worker)
 * 2. Chạy kịch bản nuôi (sequence enrollments)
 * 3. Trigger theo lịch (scheduled)
 * 4. Đánh dấu online/offline nhân sự
 * 5. Đồng bộ Google Calendar → Công việc (mỗi lịch 5 phút/lần)
 * 6. Lưu bản sao ảnh Zalo/FB còn sót vào Supabase Storage (src/lib/crm/media-archive.ts), tối đa ~10 giây
 * 7. Báo đẩy cho chủ shop khi Claude Duet trả lời (chỉ báo "có tin mới", máy chủ không đọc được nội dung)
 * 8. AI trực thay khi chủ shop nghỉ: mỗi lượt xử lý 1 hội thoại đang chờ (src/lib/crm/away-server.ts)
 */
export async function GET(req: NextRequest) {
  if (req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) return new NextResponse("forbidden", { status: 403 });
  const t0 = Date.now();
  const db = supabaseAdmin();
  const now = new Date().toISOString();
  const report: Record<string, number> = { outbox: 0, sequences: 0, scheduled_rules: 0, gcal_synced: 0, media_saved: 0, away: 0 };

  // 1. outbox (fb only — zalo worker tự lấy)
  const { data: outbox } = await db.from("crm_outbox").select("*, crm_channels(type,credentials)").eq("status", "queued").or(`scheduled_at.is.null,scheduled_at.lte.${now}`).limit(50);
  for (const o of outbox || []) {
    const ch: any = o.crm_channels;
    if (ch?.type !== "fb_page") continue;
    try {
      const res = await fbSendMessage(ch.credentials.page_access_token, o.external_id, o.text, o.attachments?.[0]?.url, "POST_PURCHASE_UPDATE");
      await db.from("crm_messages").insert({ conversation_id: o.conversation_id, direction: "out", type: "text", text: o.text, attachments: o.attachments, external_msg_id: res.message_id, sender_member_id: o.sent_by, status: "sent" });
      await db.from("crm_outbox").update({ status: "sent", sent_at: now }).eq("id", o.id);
      await db.from("crm_conversations").update({ scheduled_message: null }).eq("id", o.conversation_id);
      report.outbox++;
    } catch (e: any) {
      await db.from("crm_outbox").update({ status: "failed", error: e.message }).eq("id", o.id);
    }
  }

  // 2. sequences
  const { data: enrolls } = await db.from("crm_sequence_enrollments").select("*, crm_sequences(*)").eq("status", "running").lte("next_run_at", now).limit(50);
  for (const en of enrolls || []) {
    const seq: any = en.crm_sequences;
    const { data: steps } = await db.from("crm_sequence_steps").select("*, crm_knowledge(content,attachments)").eq("sequence_id", en.sequence_id).order("sort_order");
    const step = steps?.[en.current_step];
    if (!step) { await db.from("crm_sequence_enrollments").update({ status: "done" }).eq("id", en.id); continue; }
    // chọn kênh theo ưu tiên
    const { data: convs } = await db.from("crm_v_conversations").select("id,channel_id,channel_type,external_id").eq("customer_id", en.person_id);
    const pri: Record<string, number> = seq.channel_priority || {};
    const conv = (convs || []).filter((c) => (seq.channel_mode === "fixed" ? c.channel_type === seq.fixed_channel_type : true)).sort((a, b) => (pri[b.channel_type!] || 0) - (pri[a.channel_type!] || 0))[0];
    if (!conv) { await db.from("crm_sequence_enrollments").update({ status: "error", last_error: "không có kênh" }).eq("id", en.id); continue; }
    const { data: person } = await db.from("crm_customers").select("name,gender,phone").eq("id", en.person_id).single();
    const text = renderTemplate(step.content_override || step.crm_knowledge?.content || "", { fullname: person?.name, gender: person?.gender === "Nữ" ? "chị" : "anh", phone: person?.phone });
    await db.from("crm_outbox").insert({ conversation_id: conv.id, channel_id: conv.channel_id, external_id: conv.external_id, text, attachments: step.crm_knowledge?.attachments || [], source: "sequence" });
    const nextStep = steps![en.current_step + 1];
    await db.from("crm_sequence_enrollments").update({
      current_step: en.current_step + 1, sent_count: en.sent_count + 1,
      next_run_at: nextStep ? new Date(Date.now() + (nextStep.delay_minutes || 0) * 60000).toISOString() : null,
      status: nextStep ? "running" : "done",
    }).eq("id", en.id);
    report.sequences++;
  }

  // 3. scheduled rules
  const { data: rules } = await db.from("crm_automation_rules").select("id,pipeline_id,stage_id").eq("event", "scheduled").eq("is_active", true).lte("schedule_at", now);
  for (const r of rules || []) {
    let q = db.from("crm_leads").select("id").eq("pipeline_id", r.pipeline_id).eq("status", "open");
    if (r.stage_id) q = q.eq("stage_id", r.stage_id);
    const { data: leads } = await q.limit(500);
    for (const l of leads || []) await runAutomation(db, l.id, ["scheduled"]);
    await db.from("crm_automation_rules").update({ is_active: false }).eq("id", r.id);
    report.scheduled_rules++;
  }

  // 4. offline sau 5 phút không heartbeat
  await db.from("crm_members").update({ is_online: false }).lt("last_seen_at", new Date(Date.now() - 5 * 60000).toISOString()).eq("is_online", true);

  // 5. Google Calendar → Công việc (lỗi từng lịch đã ghi vào crm_gcal_feeds.last_error, không làm hỏng cron)
  try { report.gcal_synced = (await syncDueFeeds(db, 5 * 60_000)).synced; } catch (e) { console.error("gcal sync", e); }

  // 6. Ảnh Zalo/FB chưa lưu bản sao (lần nhận tin bị lỗi / sót) — giới hạn thời gian để phần còn lại cho AI trực thay
  try { if (Date.now() - t0 < 30_000) report.media_saved = (await archivePendingMedia(db, { days: 3, maxImages: 15, budgetMs: 10_000 })).saved; } catch (e) { console.error("media archive", e); }

  // 7. Claude Duet trả lời → báo đẩy cho đúng chủ shop. Chưa chạy migration Duet thì hàm không tồn tại, bỏ qua.
  try { const { data } = await db.rpc("crm_duet_notify_take"); for (const d of data || []) await pushToMember(db, d.owner_id, { title: "Claude Duet", body: d.n > 1 ? `${d.n} tin mới` : "Đã trả lời anh", url: "/inbox?c=duet", tag: "duet" }); } catch (e) { console.error("duet push", e); }

  // 8. AI trực thay — chạy sau cùng, dùng phần thời gian còn lại của lượt cron (maxDuration 60s)
  try { report.away = (await processAway(db, 55_000 - (Date.now() - t0))).handled; } catch (e) { console.error("away", e); }

  return NextResponse.json({ ok: true, ...report });
}
