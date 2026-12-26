# Trang giao việc riêng cho Claude Duet (`/duet`)

Chủ shop ghi việc hoặc gửi ảnh phiếu ngay trong CRM, Claude Duet nhận, làm và báo lại vào đúng việc đó. Trang này không gửi gì cho khách, không gọi Claude API của CRM, không đụng hội thoại hay trang Trợ lý chung.

## Luồng

1. Trang gọi `crm_duet_submit()` bằng phiên đăng nhập → lưu việc + ảnh vào database.
2. Trang gọi `POST /api/duet/wake`. Máy chủ chờ 4 giây để gom tin gửi sát nhau, giành quyền gọi (`crm_duet_wake_take`), rồi gọi API chạy lịch của Claude **một lần**, chỉ kèm mã việc.
3. Lượt chạy của Claude nhận việc bằng `select crm_duet_claim()`, làm, báo lại bằng `select crm_duet_report()`.
4. Gọi hỏng (hết 30 lượt/giờ, hết hạn mức, khoá sai) → việc vẫn nằm trong hàng đợi, lượt kiểm tra mỗi giờ nhận.

| Trạng thái | Nghĩa |
|---|---|
| `queued` | Chờ Duet nhận (`wake='ok'` = đã gọi) |
| `running` | Duet đã nhận |
| `waiting` + `need='info'` | Thiếu thông tin, chủ shop trả lời ngay trong CRM, việc quay lại hàng đợi |
| `waiting` + `need='duet'` | Chờ chủ shop duyệt hoặc đăng nhập trong app Claude Duet |
| `done` / `error` / `cancelled` | Xong / chưa làm được / đã huỷ |

## Khoá

- Chủ được ghi ở `crm_duet_owner` (một dòng, trỏ `auth.users`). Không vai trò nào của CRM đọc hay sửa được bảng này, kể cả `service_role`.
- Các bảng `crm_duet_*`: trình duyệt chỉ SELECT được và RLS chỉ cho đúng chủ. Không ai có quyền INSERT/UPDATE/DELETE; cửa vào duy nhất là các hàm `crm_duet_submit/reply/cancel`, đòi phiên đăng nhập của chủ. Vì vậy khoá máy chủ hay khoá trên VPS bị lộ cũng không đọc hay tạo được việc.
- Ngoại lệ phải biết: ai có quyền quản trị database (Supabase Dashboard, kết nối Supabase của Claude) thì đọc và sửa được mọi bảng.
- Ảnh nằm trong `crm_duet_files`, không có link. Không dùng bucket `crm-media` vì bucket đó công khai.

## Cài đặt (mỗi bước đều đụng CRM thật, chờ chủ shop đồng ý)

1. Chạy `supabase/migrations/20261226_duet_giao_viec.sql`. Chỉ thêm bảng và hàm mới.
2. Ghi chủ, thay `<tên>` bằng đúng tên trong Nhân sự. Phải ra đúng 1 dòng (tên có thể dính dấu cách nên có `btrim`):
   ```sql
   insert into crm_duet_owner (user_id) select id from crm_members where btrim(name) = '<tên>' and is_active returning user_id;
   ```
3. Merge nhánh → Vercel tự deploy.
4. Tạo lịch chạy mỗi giờ với câu lệnh giữ trong Claude Duet (không để ở repo công khai), rồi ở claude.ai/code/routines mở lịch đó → Edit → dòng Trigger → **+** → **API** → Generate token.
5. Chủ shop tự dán vào Vercel → Settings → Environment Variables: `DUET_FIRE_URL`, `DUET_FIRE_TOKEN` (loại Sensitive, chỉ Production) → Redeploy. Không gửi token qua chat. Lộ thì bấm Regenerate, token cũ hết hiệu lực; token chỉ gọi được đúng lịch này, không đọc được dữ liệu.

Gỡ: đặt trống 2 biến trên, tắt lịch. Khoá trang ngay: `delete from crm_duet_owner;` (việc cũ vẫn còn).

## Khi chủ shop duyệt trong app Duet

Lời duyệt phải là tin của chính chủ shop trong Duet. Claude ở khung chat đó đọc lại việc (`crm_duet_jobs` có `need='duet'` + `crm_duet_messages`), lên phiếu trên KiotViet bằng phiên có chủ shop (đăng nhập qua thẻ nếu cần), xem lại phiếu đã lưu, rồi `select crm_duet_report('<job_id>', 'done', 'Đã lên phiếu …')`.
