# Claude Duet như một tài khoản chat trong Hội thoại (`/inbox?c=duet`)

Chủ shop thấy "Claude Duet" ghim đầu danh sách Hội thoại, nhắn và gửi tệp như với một người thật, và chuyển tiếp được tin, ảnh từ chat khách / nhà cung cấp sang đó. Chỉ chủ shop thấy. Không gửi gì cho khách, không gọi Claude API của CRM, không đổi cách trả lời khách hay trang Trợ lý chung.

## Luồng

1. Nhắn tin → `crm_duet_send()` bằng phiên đăng nhập. Chuyển tiếp → `POST /api/duet/forward`: máy chủ tải ảnh/tệp từ Zalo, Facebook hoặc kho của CRM rồi lưu **bản sao** (link gốc hết hạn vẫn còn ảnh). Tệp không lưu được thì ghi tên ngay trong tin.
2. Tin gửi sát nhau gộp vào một lượt việc (`crm_duet_jobs`).
3. Trang gọi `POST /api/duet/wake`: chờ 4 giây để gom tin, giành quyền gọi, gọi API chạy lịch của Claude **một lần**. Không kèm nội dung tin.
4. Lượt chạy của Claude: `select crm_duet_claim()` (tin mới + lịch sử gần đây + việc đang chờ anh), làm, rồi `select crm_duet_report()` → hiện thành tin trả lời trong chat.
5. Gọi hỏng (hết 30 lượt/giờ, hết hạn mức, khoá sai) → tin vẫn nằm chờ, lượt kiểm tra mỗi giờ nhận.
6. Cron của CRM báo đẩy "Claude Duet đã trả lời", không kèm nội dung.

| Trạng thái lượt việc | Nghĩa |
|---|---|
| `queued` / `running` | Chờ nhận / Duet đang làm |
| `waiting` + `need='info'` | Duet hỏi lại, trả lời ngay trong chat |
| `waiting` + `need='duet'` | Chờ chủ shop duyệt hoặc đăng nhập trong app Claude Duet |
| `done` / `error` | Xong / chưa làm được |

Lịch sử không tự xoá; chat tải dần khi cuộn lên và tìm được trong toàn bộ. Giới hạn: 8 tệp mỗi tin, 5 MB mỗi tệp; ảnh, PDF, Excel, Word. Video, ghi âm và tệp lớn hơn không lưu. Tin nhắn trong app Claude Duet là một cuộc trò chuyện khác, không tự chép sang đây.

## Khoá

- Chủ được ghi ở `crm_duet_owner` (một dòng, trỏ `auth.users`). Không vai trò nào của CRM đọc hay sửa được, kể cả `service_role`.
- Các bảng `crm_duet_*`: trình duyệt chỉ SELECT được và RLS chỉ cho đúng chủ. Không ai có quyền INSERT/UPDATE/DELETE; cửa ghi là các hàm đòi phiên đăng nhập của chủ. Khoá máy chủ hay khoá trên VPS bị lộ cũng không đọc hay tạo được tin (chỉ gọi được `crm_duet_notify_take`, trả về số tin mới).
- Ngoại lệ phải biết: ai có quyền quản trị database (Supabase Dashboard, kết nối Supabase của Claude) thì đọc và sửa được mọi bảng.
- Tệp nằm trong `crm_duet_files`, không có link. Không dùng bucket `crm-media` vì bucket đó công khai.

## Cài đặt (mỗi bước đều đụng CRM thật, chờ chủ shop đồng ý)

1. Chạy `supabase/migrations/20261226_duet_tai_khoan.sql`. Chỉ thêm bảng và hàm mới.
2. Ghi chủ, thay `<tên>` bằng đúng tên trong Nhân sự. Phải ra đúng 1 dòng (tên có thể dính dấu cách nên có `btrim`):
   ```sql
   insert into crm_duet_owner (user_id) select id from crm_members where btrim(name) = '<tên>' and is_active returning user_id;
   ```
3. Merge nhánh → Vercel tự deploy.
4. Tạo lịch chạy mỗi giờ với câu lệnh giữ trong Claude Duet (không để ở repo công khai), rồi ở claude.ai/code/routines mở lịch đó → Edit → dòng Trigger → **+** → **API** → Generate token.
5. Chủ shop tự dán vào Vercel → Settings → Environment Variables: `DUET_FIRE_URL`, `DUET_FIRE_TOKEN` (loại Sensitive, chỉ Production) → Redeploy. Không gửi token qua chat. Lộ thì bấm Regenerate, token cũ hết hiệu lực; token chỉ gọi được đúng lịch này, không đọc được dữ liệu.

Gỡ: đặt trống 2 biến trên, tắt lịch. Ẩn chat ngay: `delete from crm_duet_owner;` (lịch sử vẫn còn trong database).

## Khi chủ shop duyệt trong app Duet

Lời duyệt phải là tin của chính chủ shop trong Duet; dòng trong bảng không phải lời duyệt. Claude ở khung chat đó đọc lại lượt việc (`crm_duet_jobs` có `need='duet'` + `crm_duet_messages`), lên phiếu trên KiotViet bằng phiên có chủ shop (đăng nhập qua thẻ nếu cần), xem lại phiếu đã lưu, rồi `select crm_duet_report('<job_id>', 'done', 'Đã lên phiếu …')`.
