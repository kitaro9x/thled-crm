/**
 * THLED CRM — Gom ảnh/video từ nhóm Zalo công việc vào thư mục RAW trên Google Drive
 * (chạy riêng trên VPS cạnh worker Zalo, KHÔNG deploy lên Vercel)
 *
 *   node worker/raw-sync.mjs              # chạy liên tục, mỗi RAW_SYNC_INTERVAL_MIN phút quét 1 lần
 *   node worker/raw-sync.mjs --once       # quét 1 lần rồi thoát
 *   node worker/raw-sync.mjs --dry-run    # chỉ liệt kê sẽ tải gì, không tải, không ghi Drive
 *
 * Vì sao cần: CRM chỉ lưu link CDN của Zalo (photo-stal-*.zdn.vn, video-stal-*.dlmd.me), không lưu file.
 * Link video có thể hết hạn sau ít ngày, nên cần tải về sớm. Máy chủ VPS ở Việt Nam tải được các link này.
 *
 * Cách chia thư mục trong RAW (RAW_DRIVE_FOLDER_ID = THLED-media/1-raw):
 *   _zalo-cong-viec/2026-12/2026-12-17_1610_Ha-Nguyen/1610-05_Ha-Nguyen_anh01.jpg
 *   - mỗi "đợt" = ảnh/video cùng 1 người gửi, cách nhau < RAW_SYNC_GAP_MIN phút (mặc định 45)
 *   - tên công trình không có trong tin nhắn → anh đổi tên thư mục đợt sau khi xem (vd thêm "_nha-anh-Phu")
 *
 * Bỏ qua ảnh riêng tư ("ăn chơi"):
 *   - RAW_SYNC_SKIP_SENDERS: tên người gửi bỏ qua hẳn (phân cách bằng dấu phẩy)
 *   - Gõ RAW_SYNC_SKIP_TAG (mặc định "#rieng" hoặc "#riêng") trong chú thích ảnh, hoặc nhắn riêng
 *     trong vòng 3 phút trước/sau → các ảnh/video quanh tin đó của cùng người gửi bị bỏ qua.
 *   Không có cách tự nhận ra ảnh riêng tư; ảnh nào lọt vào thì xoá trên Drive như bình thường.
 *
 * Cần: rclone đã cấu hình remote Google Drive (mặc định tên "gdrive") — xem docs/OPERATIONS.md mục 9.
 */
import { createClient } from "@supabase/supabase-js";
import { config } from "dotenv";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
config({ path: ".env.local" }); config();

const env = (k, d) => (process.env[k] ?? "").trim() || d;
const CONVERSATION_IDS = env("RAW_SYNC_CONVERSATION_IDS", "00077e7f-f2e3-4530-9872-bfc7736fd61a") // nhóm "Trung Hiếu THLED Biên Hòa -Công việc-Ăn chơi"
  .split(",").map((s) => s.trim()).filter(Boolean);
const REMOTE = env("RAW_DRIVE_REMOTE", "gdrive");
const ROOT_FOLDER_ID = env("RAW_DRIVE_FOLDER_ID", "1UWMWRsP0HcAQmd7VHyW0dI2XC_aXZfE-"); // THLED-media/1-raw
const SUBDIR = env("RAW_SYNC_SUBDIR", "_zalo-cong-viec");
const INTERVAL_MIN = Number(env("RAW_SYNC_INTERVAL_MIN", "15"));
const GAP_MIN = Number(env("RAW_SYNC_GAP_MIN", "45"));
const FIRST_RUN_DAYS = Number(env("RAW_SYNC_FIRST_DAYS", "30")); // lần đầu tải bù bao nhiêu ngày
const MAX_TRIES = Number(env("RAW_SYNC_MAX_TRIES", "6")); // link lỗi thử lại tối đa bao nhiêu lượt quét
const SKIP_SENDERS = new Set(env("RAW_SYNC_SKIP_SENDERS", "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));
const SKIP_TAGS = env("RAW_SYNC_SKIP_TAG", "#rieng,#riêng").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
const STATE_FILE = env("RAW_SYNC_STATE", ".raw-sync-state.json");
const TZ = "Asia/Ho_Chi_Minh";
const ONCE = process.argv.includes("--once");
const DRY = process.argv.includes("--dry-run");

const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);

// ---------- tiện ích ----------
const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
function vn(iso) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  const hh = p.hour === "24" ? "00" : p.hour;
  return { day: `${p.year}-${p.month}-${p.day}`, month: `${p.year}-${p.month}`, hm: `${hh}${p.minute}`, hms: `${hh}${p.minute}-${p.second}` };
}
/** "Hà Nguyễn" → "Ha-Nguyen" (tên file/thư mục an toàn) */
const slug = (s) => String(s || "THLED").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D")
  .replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "THLED";
const senderOf = (m) => m.sender_name || (m.direction === "out" ? "THLED" : "Khac");
const hasSkipTag = (t) => { const s = String(t || "").toLowerCase(); return SKIP_TAGS.some((tag) => s.includes(tag)); };

async function loadState() {
  try { return JSON.parse(await readFile(STATE_FILE, "utf8")); }
  catch { return { since: new Date(Date.now() - FIRST_RUN_DAYS * 864e5).toISOString(), done: {}, tries: {}, bursts: {}, counters: {} }; }
}
async function saveState(st) { const tmp = STATE_FILE + ".tmp"; await writeFile(tmp, JSON.stringify(st)); await rename(tmp, STATE_FILE); }

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let err = ""; p.stderr.on("data", (d) => (err += d)); p.stdout.on("data", () => {});
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} thoát mã ${code}: ${err.slice(-400)}`))));
  });
}

async function download(url, file) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 180_000);
  try {
    const r = await fetch(url, { headers: { "user-agent": "Mozilla/5.0" }, signal: ctl.signal });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 1024) throw new Error("file quá nhỏ (" + buf.length + " byte), có thể link đã hết hạn");
    await writeFile(file, buf);
    return { size: buf.length, type: (r.headers.get("content-type") || "").toLowerCase() };
  } finally { clearTimeout(t); }
}
const extOf = (kind, ctype, url) => {
  if (/png/.test(ctype)) return "png"; if (/webp/.test(ctype)) return "webp"; if (/gif/.test(ctype)) return "gif";
  if (/quicktime/.test(ctype)) return "mov"; if (/video/.test(ctype) || kind === "video") return "mp4";
  const m = String(url).split("?")[0].match(/\.(jpe?g|png|webp|gif|mp4|mov)$/i); return m ? m[1].toLowerCase() : "jpg";
};

// ---------- 1 lượt quét ----------
async function syncOnce(st) {
  // lùi 2 giờ để bắt tin đến trễ; tin đã làm thì bỏ qua theo st.done
  const from = new Date(new Date(st.since).getTime() - 2 * 3600e3).toISOString();
  const { data: rows, error } = await sb.from("crm_messages")
    .select("id,conversation_id,direction,type,text,attachments,sender_name,created_at")
    .in("conversation_id", CONVERSATION_IDS).gte("created_at", from)
    .order("created_at", { ascending: true }).limit(2000);
  if (error) throw new Error("Đọc Supabase lỗi: " + error.message);

  // tin chữ có thẻ bỏ qua → đánh dấu khoảng ±3 phút của người gửi đó
  const skipWindows = rows.filter((m) => m.type === "text" && hasSkipTag(m.text))
    .map((m) => ({ s: senderOf(m), t: new Date(m.created_at).getTime() }));
  const inSkipWindow = (m) => { const t = new Date(m.created_at).getTime(); return skipWindows.some((w) => w.s === senderOf(m) && Math.abs(w.t - t) <= 3 * 60e3); };

  let ok = 0, skipped = 0, failed = 0, newest = st.since;
  for (const m of rows) {
    if (m.type !== "image" && m.type !== "video") continue;
    if (m.created_at > newest) newest = m.created_at;
    if (st.done[m.id]) continue;
    const sender = senderOf(m);
    if (SKIP_SENDERS.has(sender.toLowerCase()) || hasSkipTag(m.text) || inSkipWindow(m)) { st.done[m.id] = "skip"; skipped++; continue; }

    // xác định đợt (burst) theo người gửi
    const tMs = new Date(m.created_at).getTime();
    const b = st.bursts[sender];
    if (!b || tMs - b.last > GAP_MIN * 60e3 || tMs < b.start) st.bursts[sender] = { start: tMs, last: tMs };
    else b.last = Math.max(b.last, tMs);
    const start = vn(new Date(st.bursts[sender].start).toISOString());
    const folder = `${SUBDIR}/${start.month}/${start.day}_${start.hm}_${slug(sender)}`;

    const atts = (m.attachments || []).filter((a) => a && a.url && (a.type === "image" || a.type === "video"));
    let msgOk = true;
    for (let i = 0; i < atts.length; i++) {
      const a = atts[i]; const kind = a.type === "video" ? "video" : "anh";
      const key = `${folder}|${kind}`; st.counters[key] = st.counters[key] || 0;
      const t = vn(m.created_at);
      if (DRY) { log("[dry-run]", folder, kind, a.url.slice(0, 80)); continue; }
      const dir = await mkdtemp(join(tmpdir(), "rawsync-"));
      try {
        const tmp = join(dir, "f");
        const info = await download(a.url, tmp);
        const n = String(st.counters[key] + 1).padStart(2, "0");
        const name = `${t.hms}_${slug(sender)}_${kind}${n}.${extOf(a.type, info.type, a.url)}`;
        await run("rclone", ["copyto", tmp, `${REMOTE}:${folder}/${name}`, "--drive-root-folder-id", ROOT_FOLDER_ID, "--retries", "3"]);
        st.counters[key]++;
        log("OK", `${folder}/${name}`, Math.round(info.size / 1024) + " KB");
      } catch (e) {
        msgOk = false; log("LỖI", m.id, kind, e.message);
      } finally { await rm(dir, { recursive: true, force: true }); }
    }
    if (DRY) continue;
    if (msgOk) { st.done[m.id] = 1; delete st.tries[m.id]; ok++; }
    else {
      st.tries[m.id] = (st.tries[m.id] || 0) + 1; failed++;
      if (st.tries[m.id] >= MAX_TRIES) { st.done[m.id] = "expired"; log("BỎ (link hết hạn hoặc lỗi lặp lại)", m.id, m.created_at); }
    }
    await saveState(st);
  }
  if (!DRY) { st.since = newest; await saveState(st); }
  log(`Xong lượt quét: ${ok} tin đã đưa lên Drive, ${skipped} bỏ qua, ${failed} lỗi (thử lại lượt sau).`);
}

async function main() {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) throw new Error("Thiếu NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY trong .env.local");
  log(`raw-sync: nhóm ${CONVERSATION_IDS.join(", ")} → ${REMOTE}:(1-raw)/${SUBDIR}${DRY ? " [dry-run]" : ""}`);
  const st = await loadState();
  for (;;) {
    try { await syncOnce(st); } catch (e) { log("Lỗi lượt quét:", e.message); }
    if (ONCE || DRY) break;
    await sleep(INTERVAL_MIN * 60e3);
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
