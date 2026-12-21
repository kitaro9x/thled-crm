# THLED CRM — Trạng thái triển khai & Sổ tay vận hành (cập nhật 25/10/2026)

## 1. Hệ thống đang chạy

| Thành phần | Ở đâu | Ghi chú |
|---|---|---|
| Web CRM | https://thled-crm.vercel.app (Vercel, project `thled-crm`, repo GitHub `kitaro9x/thled-crm` — public) | Push lên `main` là tự deploy. Luôn `npm run build` sạch trước khi push. |
| Database | Supabase project `lighting-website` (`crnaymzkkoawgqcnpeub`), bảng `crm_*` | Dùng chung DB với web thled.vn. Migrations đã áp dụng: `crm_01`…`crm_15`. |
| Facebook | Meta app **THLED CRM** (ID 1547504764063226), chế độ **Phát triển** | Page đã kết nối: *Đèn trang trí và quạt trần đèn Đồng Nai* (103305928499577). Webhook `/api/webhooks/facebook` đã xác minh. |
| Zalo cá nhân | Worker `worker/zalo.mjs` trên VPS **Vietnix** (IP Việt Nam) `14.225.206.108`, gói VPS SSD LINUX 1, Ubuntu 24.04, Node 22, pm2 process `zalo`, hostname `thled-zalocrm-idcp` (chuyển từ Vultr Singapore `207.148.73.195` ngày 09/11/2026 vì IP nước ngoài hay bị Zalo thu hồi phiên; Vultr đã dừng, huỷ sau vài ngày) | Tài khoản Zalo **Đèn Quạt Thled Đồng Nai** (uid 1579589065579277234). Code tại `/opt/thled-crm`, env tại `/opt/thled-crm/.env.local`. Portal: portal.vietnix.vn. |
| Admin CRM | thled.vn@gmail.com, lecuong110296@gmail.com (role admin) | Thêm nhân viên: Cài đặt → Nhân sự & Quyền. |

Luồng đã test thành công: FB nhận tin → inbox realtime → trả lời từ CRM → khách nhận; Zalo nhận/gửi (text + ảnh); bắt SĐT → tạo khách + cơ hội "Khởi tạo Lead" (nguồn *Hội thoại Fanpage & Zalo — bắt SĐT*).

## 2. Các lỗi đã gặp khi triển khai (để không lặp lại)

DB dùng chung với web nên các bảng `crm_*` có sẵn mang cấu hình cũ:
- `crm_identities.channel` có CHECK chỉ cho `facebook|zalo_oa|zalo_personal` → đã nới (`crm_13`).
- Bảng `crm_*` chưa GRANT cho role `authenticated` → thread trống dù list có → đã cấp (`crm_14`).
- Chưa bảng nào trong publication `supabase_realtime` → phải F5 mới thấy tin → đã bật cho messages/conversations/leads/activities/zalo_worker/outbox/friend_tasks (`crm_15`).
- Vercel env `SUPABASE_SERVICE_ROLE_KEY` dán nhầm nội dung → lỗi "Cannot convert argument to a ByteString" → dán lại key service_role.
- Kết nối FB qua popup JS SDK không chạy → đổi sang OAuth redirect (`/api/channels/facebook/start` → `/callback`), cần *Valid OAuth Redirect URIs* = `https://thled-crm.vercel.app/api/channels/facebook/callback` trong Meta → Đăng nhập Facebook → Cài đặt.
- Worker: `dotenv` phải ở dependencies; supabase-js cần Node ≥ 22.

## 3. Vận hành VPS (PowerShell trên Windows)

```
ssh root@14.225.206.108          # mật khẩu root VPS Vietnix (gõ không hiện ký tự; tắt Unikey)
pm2 logs zalo                    # xem log, Ctrl+C thoát
pm2 restart zalo                 # khởi động lại worker
pm2 status
cd /opt/thled-crm && git pull && npm i && pm2 restart zalo   # cập nhật code mới

**Kết bạn / chặn Zalo từ CRM** (worker ≥ bản 11/2026): worker đồng bộ danh sách bạn bè → `crm_identities.meta.is_friend` (30s sau khi online, rồi 30 phút/lần); panel khách hiện "Đã là bạn" hoặc nút *Gửi lời mời kết bạn* (hội thoại Zalo thì kết bạn theo UID, không cần SĐT). Menu ⋯ của hội thoại có *Xoá hội thoại khỏi CRM* (ẩn, `is_hidden`, tin mới không hiện/không báo) và *Chặn người này trên Zalo* → ghi `crm_zalo_actions` (block/unblock), worker gọi `blockUser`. Xem lại/khôi phục ở bộ lọc "Đã xoá/chặn". Cần chạy migration `supabase/migrations/20261109_zalo_actions.sql` và cập nhật worker trên VPS.
cat /opt/thled-crm/.env.local    # xem env (URL, service key, CRON_SECRET, APP_URL)
```
Cài lại từ máy trắng (Ubuntu 24.04, **không** chọn mẫu có đuôi EOL/Aapanel/1Panel): `apt-get update -y && apt-get install -y curl` rồi `curl -fsSL https://raw.githubusercontent.com/kitaro9x/thled-crm/main/scripts/install-vps.sh | bash`. Có sẵn 4 dòng env thì tạo thẳng `/opt/thled-crm/.env.local` trước khi chạy script để khỏi phải nhập tay. Chỉ chạy **1 worker** tại một thời điểm (tắt máy cũ `pm2 stop zalo && pm2 save` trước khi bật máy mới), nếu không 2 worker giành phiên và gửi trùng tin.

Worker tự chạy lại khi VPS reboot (pm2 startup đã bật). Session Zalo lưu trong `crm_zalo_worker`; nếu mất (đăng xuất trên điện thoại, Zalo bắt đăng nhập lại) → CRM → Cài đặt → Kết nối kênh → *Lấy mã QR đăng nhập* → quét lại.

## 4. Quy tắc dùng Zalo cá nhân (tránh bị khoá)

- Chỉ dùng **số phụ** (Lyly), không dùng Zalo chính. Không bấm "đăng xuất thiết bị khác" trên điện thoại.
- Kết bạn tự động: `friend_daily_limit` mặc định 15/ngày, delay 20–60s. Tuần đầu nên 5–10.
- Lời chào khi khách đồng ý kết bạn: sửa ở *Cài đặt → Kênh* (`crm_settings.zalo_welcome`; chưa lưu lần nào thì worker dùng mẫu mặc định trong `worker/zalo.mjs`). Luật tự động có điền "Tin nhắn gửi sau lời mời kết bạn" thì ưu tiên tin của luật. Mặc định bỏ qua nếu khách đã từng nhắn với Zalo này. Worker kiểm tra lời mời đã gửi trong 14 ngày, mỗi người ~3 phút/lần, ≤5 người/vòng → lời chào có thể trễ vài phút sau khi khách bấm đồng ý.
- Nếu Zalo báo hạn chế → tắt kết bạn vài ngày (đặt limit = 0), không cố.
- Đã chuyển sang VPS Việt Nam (Vietnix) 09/11/2026 để giảm việc Zalo thu hồi phiên; vẫn có thể bị hỏi "Đó là tôi" trên điện thoại khi đổi IP.
- Phương án dự phòng: chạy worker trên máy tính cửa hàng — code không đổi.

## 5. Việc còn lại

1. Vercel env `CRON_SECRET` phải khớp với VPS (`.env.local`) → Save → Redeploy (để tin hẹn giờ, kịch bản nuôi, trigger theo lịch chạy mỗi phút qua worker).
2. Meta: xác minh doanh nghiệp (Business ID 1208653463059756) + App Review `pages_messaging`, `pages_read_engagement`, `pages_manage_metadata` → chuyển app sang **Chính thức**. Khi chưa chuyển, Fanpage chỉ nhận tin từ admin/tester của app; **khách thật chưa vào CRM qua Facebook** (Zalo thì đã nhận khách thật).
3. Kết nối thêm page THLED Decor nếu cần (bấm Kết nối lại + "Thêm đăng ký" page trong Meta → Messenger).
4. Reset App Secret trên Meta (đã lộ qua chat) → cập nhật `FB_APP_SECRET` Vercel → Redeploy. Cân nhắc xoay service_role key (ảnh hưởng web thled.vn, làm lúc rảnh).
5. Đổi mật khẩu admin tạm; đổi tên 2 tài khoản "THLED Admin" trong Nhân sự.
6. Blacklist SĐT: hiện có hotline 0966931056 (Cài đặt → Số điện thoại); thêm số chi nhánh/nhân viên khác để không tạo khách giả.

## 6. Thông báo đẩy (Web Push) — thêm 28/10/2026
- Mỗi nhân sự tự bật trên từng thiết bị: mở CRM → nút **🔔 Thông báo** (sidebar máy tính / thanh dưới điện thoại) → Cho phép. Bật xong CRM gửi 1 thông báo thử.
- iPhone/iPad: phải **Thêm vào Màn hình chính** (Safari → Chia sẻ) và mở từ icon đó mới có thông báo (iOS 16.4+). Android/Chrome/Edge máy tính: bật trực tiếp.
- Ai nhận: mọi nhân sự đang hoạt động đã bật; hội thoại có nhãn *Chỉ Admin thấy* → chỉ admin. Tắt toàn hệ thống: `crm_settings.notifications.push_enabled=false`; chỉ báo người được giao: `only_assigned=true`.
- Khoá VAPID trong `crm_secrets` (service role). Thiết bị hết hạn (410/404) tự xoá khỏi `crm_push_subscriptions`.
- Bấm thông báo → mở `/inbox?c=<id>` đúng hội thoại.

## 7. Tin Zalo "đang gửi" mãi / không gửi được — thêm 09/11/2026
**Sự cố**: 11:51 09/11 phiên đăng nhập Zalo của worker bị thu hồi (lỗi Zalo trả về `zpw_sek bị thiếu hoặc không đúng`). Worker vẫn báo *online* (heartbeat chỉ chứng tỏ vòng lặp còn chạy), mọi tin gửi từ CRM rơi vào `crm_outbox.status=failed` nhưng `crm_messages` vẫn `queued` → CRM hiện "đang gửi" mãi; tin khách nhắn tới cũng không vào CRM.

**Đã sửa (code)**:
- Worker: gửi lỗi → đánh dấu tin tương ứng `failed` + lưu lý do vào `raw.error`; lỗi phiên → tự kiểm tra `fetchAccountInfo`, nếu chết → `state=need_qr`, kênh `disconnected`, thoát để pm2 khởi động lại vào luồng QR. Kiểm tra phiên mỗi 5 phút; websocket đóng hẳn → thoát để pm2 khởi động lại. Khởi động → đồng bộ lại các tin còn "đang gửi" của outbox đã thất bại.
- API gửi: Zalo không *online* hoặc heartbeat > 3 phút → trả lỗi 409 ngay (không xếp hàng). Hỗ trợ `retry_of` để gửi lại tin lỗi (xoá bản lỗi cũ).
- Inbox: bong bóng lỗi màu đỏ + lý do + nút **Gửi lại**; banner vàng trên ô nhập khi Zalo mất kết nối (kèm link Cài đặt → Kết nối kênh).

**Xử lý khi gặp lại**: CRM → Cài đặt → Kết nối kênh → QR hiện ra → quét bằng Zalo Lyly trên điện thoại → trạng thái *online* → vào từng tin đỏ bấm **Gửi lại**. Nếu QR không hiện sau 1 phút: `ssh root@14.225.206.108` → `pm2 logs zalo`.

## 8. Việc cần làm sau khi chuyển VPS (09/11/2026)
- Huỷ VPS Vultr `207.148.73.195` sau 2–3 ngày nếu Vietnix ổn (đang `pm2 stop`).
- **Đổi khoá** `SUPABASE_SERVICE_ROLE_KEY` và `CRON_SECRET`: đã lộ qua ảnh chụp màn hình khi cài. Thứ tự: Supabase → tạo key mới → cập nhật Vercel (CRM + web thled.vn nếu dùng chung) → `/opt/thled-crm/.env.local` trên Vietnix → `pm2 restart zalo` → thu hồi key cũ. Làm lúc vắng khách.

## 9. Công việc từ hội thoại & Kho lưu trữ — thêm 12/11/2026
**Tạo công việc ngay trong chat** (lưu vào bảng `crm_activities` = mục **Hành động**, không có bảng riêng):
- Rê chuột lên tin (điện thoại: nhấn giữ) → icon 📋+ *Tạo công việc từ tin này*. Thông tin nằm rải nhiều tin (ảnh + chữ) → bấm ☐ chọn nhiều tin → *Tạo công việc* trên thanh "Đã chọn": tên việc lấy câu dài nhất khách viết, mô tả = trích nguyên văn các tin kèm giờ, ảnh trong tin được đính kèm.
- Hoặc menu ⋯ → *Tạo công việc…*, hoặc nút ＋ ở mục *Công việc* trong panel khách.
- Tự gắn khách (`person_id`), hội thoại (`conversation_id`) và **cơ hội đang mở** (`lead_id`) → trigger DB cập nhật `next_activity_at` của cơ hội. Giao cho người khác → người đó nhận thông báo đẩy (nếu đã bật 🔔), bấm mở đúng hội thoại.
- Việc chưa xong hiện: chip "n việc đang mở / quá hạn" trên khung chat, mục *Công việc* trong panel khách, trang Hành động (có link *Mở chat*). Tick = xong.
- Không cần migration (bảng `crm_activities` đã có `attachments`, `conversation_id`). Loại việc dùng enum sẵn có: `follow_up` (Bám đuổi, mặc định), `call`, `meeting` (Hẹn gặp / lắp đặt), `email`.

**Thư viện → Kho lưu trữ ở cột phải** (giống Zalo): bấm *Thư viện* trên header → cột phải chuyển sang ảnh / video / file / link (lọc theo người gửi), chat vẫn hiện bên cạnh. Nút 💬 trên ảnh/file/link hoặc trong trình xem ảnh → nhảy tới tin gốc (tự tải thêm tin cũ nếu cần). Đổi hội thoại → cột phải về hồ sơ khách.

## 10. Gom ảnh/video nhóm công việc vào RAW Drive — thêm 21/12/2026

Script `worker/raw-sync.mjs` chạy trên VPS cạnh worker Zalo: cứ 15 phút đọc `crm_messages` của nhóm *Trung Hiếu THLED Biên Hòa -Công việc-Ăn chơi*, tải ảnh/video từ CDN Zalo (CRM chỉ lưu link, link video có thể hết hạn) rồi đẩy lên Google Drive bằng **rclone** vào `THLED-media/1-raw/_zalo-cong-viec/`:

```
_zalo-cong-viec/2026-12/2026-12-17_1610_Ha-Nguyen/1610-05_Ha-Nguyen_anh01.jpg
                                                 1613-40_Ha-Nguyen_video01.mp4
```
Mỗi thư mục là 1 "đợt" (cùng người gửi, cách nhau < 45 phút). Tên công trình không có trong tin → đổi tên thư mục đợt khi xem (vd `..._Ha-Nguyen_nha-anh-Phu`). Lần chạy đầu tải bù 30 ngày (`RAW_SYNC_FIRST_DAYS`).

**Cài (1 lần, trên VPS):**
```bash
cd /opt/thled-crm && git pull && npm i
apt-get install -y rclone          # hoặc: curl https://rclone.org/install.sh | bash
rclone config                       # n → tên: gdrive → storage: drive → bỏ trống client_id/secret → scope: 1 (drive)
                                    # → root_folder_id: để trống → "Use web browser to automatically authenticate?": n
                                    # → làm theo hướng dẫn: chạy `rclone authorize "drive"` trên máy Windows (đã cài rclone),
                                    #   đăng nhập Google thled.vn@gmail.com, dán mã trả về vào VPS
node worker/raw-sync.mjs --dry-run  # chỉ liệt kê, không tải: kiểm tra đọc được Supabase
node worker/raw-sync.mjs --once     # chạy thật 1 lượt, xem file trên Drive
pm2 start worker/raw-sync.mjs --name raw-sync --time && pm2 save
```

**Tuỳ chỉnh trong `.env.local`** (đều có mặc định): `RAW_SYNC_CONVERSATION_IDS` (id hội thoại, nhiều nhóm cách nhau dấu phẩy), `RAW_DRIVE_FOLDER_ID` (mặc định id thư mục 1-raw), `RAW_SYNC_SUBDIR`, `RAW_SYNC_INTERVAL_MIN`, `RAW_SYNC_GAP_MIN`, `RAW_SYNC_SKIP_SENDERS` (tên người gửi bỏ qua), `RAW_SYNC_SKIP_TAG` (mặc định `#rieng,#riêng`).

**Ảnh riêng tư ("ăn chơi"):** không tự nhận ra được. Gõ `#riêng` trong chú thích ảnh hoặc nhắn `#riêng` trong vòng 3 phút trước/sau khi gửi → ảnh/video của người đó quanh lúc ấy bị bỏ qua. Ảnh lọt vào thì xoá trên Drive.

**Lưu ý:**
- Mã rclone cho VPS quyền đọc/ghi **toàn bộ** Drive thled.vn@gmail.com (giới hạn thư mục chỉ là cấu hình). Giữ VPS an toàn; muốn thu hồi: myaccount.google.com → Bảo mật → Ứng dụng bên thứ ba → rclone.
- Trạng thái lưu ở `/opt/thled-crm/.raw-sync-state.json` (tin nào đã tải). Xoá file này = tải lại từ đầu (sẽ trùng file trên Drive).
- Link lỗi thử lại 6 lượt (~1,5 giờ) rồi bỏ, log ghi "BỎ". Xem log: `pm2 logs raw-sync`.
- Drive miễn phí 15 GB; video công trình nhiều sẽ đầy nhanh — dọn định kỳ hoặc mua thêm dung lượng.
- Supabase gói Free có thể tạm dừng (21/12/2026 đã bị) → script chỉ báo lỗi đọc, tự chạy lại khi DB lên; tin trong lúc DB dừng thì CRM cũng không ghi được.
