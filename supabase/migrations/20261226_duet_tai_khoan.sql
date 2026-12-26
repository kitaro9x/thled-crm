-- =====================================================================
-- "Claude Duet" như một tài khoản chat trong Hội thoại, CHỈ một người (chủ shop) thấy: nhắn việc, gửi / chuyển tiếp ảnh, lưu trọn lịch sử.
--
-- Vì sao bảng riêng: crm_conversations / crm_messages / crm_settings / crm_members mở cho MỌI nhân sự (policy *_member_all), để khung
-- chat này ở đó thì người khác đọc được. Vì sao ảnh nằm trong bảng: bucket crm-media công khai, ai có link đều mở được.
--
-- Làm sao biết một tin thật sự do chủ shop gửi: không vai trò nào có quyền ghi vào các bảng này, kể cả service role (khoá máy chủ, khoá
-- trên VPS). Cửa vào duy nhất là crm_duet_send, đòi phiên đăng nhập CRM của đúng chủ. Ngoại lệ: người quản trị database.
--
-- Chạy xong file này, tài khoản Duet vẫn ẩn với tất cả mọi người tới khi ghi chủ (docs/DUET.md).
-- =====================================================================

create table if not exists public.crm_duet_owner (
  only_one boolean primary key default true check (only_one),
  user_id uuid not null references auth.users(id) on delete cascade,  -- không trỏ crm_members: bảng đó nhân sự sửa được
  read_at timestamptz not null default now(),                         -- đã đọc tới đâu (số tin chưa đọc)
  created_at timestamptz not null default now()
);

-- một "lượt việc": các tin gửi liền nhau mà Duet chưa nhận được gom vào cùng một lượt
create table if not exists public.crm_duet_jobs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'queued' check (status in ('queued','running','waiting','done','error')),
  need text check (need in ('info','duet')),   -- khi waiting: info = chờ trả lời · duet = chờ duyệt / đăng nhập trong app Claude Duet
  attempts int not null default 0,
  claimed_at timestamptz,
  woken_at timestamptz,                        -- lúc giành quyền gọi Duet dậy (null = chưa gọi)
  wake text,                                   -- 'ok' · 'off' chưa cấu hình · 'lỗi …' gọi không được, chờ lượt mỗi giờ
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists crm_duet_jobs_status_idx on public.crm_duet_jobs(owner_id, status);

create table if not exists public.crm_duet_messages (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity unique,   -- thứ tự tin, dùng để tải tin cũ
  job_id uuid not null references public.crm_duet_jobs(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('user','assistant')),
  body text not null default '',
  fwd_from text,                                    -- chuyển tiếp từ hội thoại nào
  reply_to uuid references public.crm_duet_messages(id) on delete set null,
  notified_at timestamptz,
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists crm_duet_messages_owner_idx on public.crm_duet_messages(owner_id, seq desc);
create index if not exists crm_duet_messages_job_idx on public.crm_duet_messages(job_id);

create table if not exists public.crm_duet_files (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.crm_duet_messages(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  pos int not null default 0,
  name text not null,
  mime text not null,
  bytes int not null,
  data bytea not null,
  created_at timestamptz not null default now()
);
create index if not exists crm_duet_files_msg_idx on public.crm_duet_files(message_id, pos);

-- ---------- khoá ----------
create or replace function public.crm_is_duet_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from crm_duet_owner o join crm_members m on m.id = o.user_id and m.is_active where o.user_id = auth.uid())
$$;

alter table public.crm_duet_owner    enable row level security;
alter table public.crm_duet_jobs     enable row level security;
alter table public.crm_duet_messages enable row level security;
alter table public.crm_duet_files    enable row level security;

-- Supabase tự cấp mọi quyền trên bảng mới → thu hồi hết. Trình duyệt chỉ được SELECT, và RLS chỉ cho đúng chủ.
revoke all on public.crm_duet_owner, public.crm_duet_jobs, public.crm_duet_messages, public.crm_duet_files from public, anon, authenticated, service_role;
grant select on public.crm_duet_jobs, public.crm_duet_messages to authenticated;
grant select (id, message_id, owner_id, pos, name, mime, bytes, created_at) on public.crm_duet_files to authenticated;  -- nội dung lấy qua crm_duet_file()

drop policy if exists crm_duet_jobs_owner_read on public.crm_duet_jobs;
create policy crm_duet_jobs_owner_read on public.crm_duet_jobs for select to authenticated using (owner_id = auth.uid() and crm_is_duet_owner());
drop policy if exists crm_duet_messages_owner_read on public.crm_duet_messages;
create policy crm_duet_messages_owner_read on public.crm_duet_messages for select to authenticated using (owner_id = auth.uid() and crm_is_duet_owner());
drop policy if exists crm_duet_files_owner_read on public.crm_duet_files;
create policy crm_duet_files_owner_read on public.crm_duet_files for select to authenticated using (owner_id = auth.uid() and crm_is_duet_owner());

/** Loại tệp theo nội dung thật, không tin tên hay mime gửi lên. null = không nhận. */
create or replace function public.crm_duet_mime(d bytea, p_name text) returns text
language sql immutable set search_path = public as $$
  select case
    when substring(d from 1 for 3) = '\xffd8ff'::bytea then 'image/jpeg'
    when substring(d from 1 for 8) = '\x89504e470d0a1a0a'::bytea then 'image/png'
    when substring(d from 1 for 4) = '\x47494638'::bytea then 'image/gif'
    when substring(d from 1 for 4) = '\x52494646'::bytea and substring(d from 9 for 4) = '\x57454250'::bytea then 'image/webp'
    when substring(d from 1 for 5) = '\x255044462d'::bytea then 'application/pdf'
    when substring(d from 1 for 4) = '\x504b0304'::bytea and p_name ~* '\.xlsx$' then 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    when substring(d from 1 for 4) = '\x504b0304'::bytea and p_name ~* '\.docx$' then 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    when substring(d from 1 for 4) = '\xd0cf11e0'::bytea and p_name ~* '\.xls$' then 'application/vnd.ms-excel'
    when substring(d from 1 for 4) = '\xd0cf11e0'::bytea and p_name ~* '\.doc$' then 'application/msword'
  end
$$;

-- ---------- phía chủ shop (phiên đăng nhập CRM) ----------
/** Gửi một tin (chữ và/hoặc tối đa 8 tệp 5 MB). Trả mã lượt việc. */
create or replace function public.crm_duet_send(p_text text, p_files jsonb default '[]'::jsonb, p_from text default null, p_reply_to uuid default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_job uuid; v_msg uuid; f jsonb; v_bin bytea; v_mime text; v_name text; v_i int := 0; v_text text := btrim(coalesce(p_text, '')); v_files jsonb := coalesce(p_files, '[]'::jsonb);
begin
  if not crm_is_duet_owner() then raise exception 'Không có quyền' using errcode = '42501'; end if;
  if jsonb_typeof(v_files) <> 'array' or jsonb_array_length(v_files) > 8 then raise exception 'Tối đa 8 tệp mỗi tin'; end if;
  if v_text = '' and jsonb_array_length(v_files) = 0 then raise exception 'Tin trống'; end if;
  if length(v_text) > 8000 then raise exception 'Tin dài quá 8000 ký tự'; end if;
  if p_reply_to is not null and not exists (select 1 from crm_duet_messages where id = p_reply_to and owner_id = auth.uid()) then raise exception 'Không có tin đang trả lời'; end if;
  perform 1 from crm_duet_owner where user_id = auth.uid() for update;  -- hai tin gửi cùng lúc không tạo thành hai lượt

  -- Duet chưa nhận lượt trước → vào chung lượt đó. Đang làm dở → cũng vào chung: lúc báo kết quả, crm_duet_report thấy tin mới sẽ cho đọc tiếp.
  select id into v_job from crm_duet_jobs where owner_id = auth.uid() and status in ('queued','running') order by created_at desc limit 1 for update;
  if v_job is null then
    insert into crm_duet_jobs(owner_id) values (auth.uid()) returning id into v_job;
  else
    update crm_duet_jobs set updated_at = now(),
      status = case when status = 'running' and claimed_at < now() - interval '30 minutes' then 'queued' else status end,
      -- lần gọi trước hỏng, hoặc lượt làm đã im quá lâu → cho gọi lại
      woken_at = case when (status = 'queued' and (wake <> 'ok' or (wake is null and woken_at < now() - interval '1 minute'))) or (status = 'running' and claimed_at < now() - interval '30 minutes') then null else woken_at end
      where id = v_job;
  end if;

  insert into crm_duet_messages(job_id, owner_id, role, body, fwd_from, reply_to) values (v_job, auth.uid(), 'user', v_text, left(nullif(btrim(p_from), ''), 200), p_reply_to) returning id into v_msg;
  for f in select * from jsonb_array_elements(v_files) loop
    v_bin := decode(f->>'data', 'base64'); v_name := left(coalesce(nullif(btrim(f->>'name'), ''), 'tệp'), 160); v_mime := crm_duet_mime(v_bin, v_name);
    if octet_length(v_bin) > 5 * 1024 * 1024 then raise exception 'Mỗi tệp tối đa 5 MB'; end if;
    if v_mime is null then raise exception 'Chỉ nhận ảnh, PDF, Excel, Word'; end if;
    insert into crm_duet_files(message_id, owner_id, pos, name, mime, bytes, data) values (v_msg, auth.uid(), v_i, v_name, v_mime, octet_length(v_bin), v_bin);
    v_i := v_i + 1;
  end loop;
  return v_job;
end $$;

/** Dòng "Claude Duet" trong danh sách hội thoại: tin cuối, số chưa đọc, lượt đang chạy. */
create or replace function public.crm_duet_state() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not crm_is_duet_owner() then raise exception 'Không có quyền' using errcode = '42501'; end if;
  return jsonb_build_object(
    'last', (select jsonb_build_object('seq', m.seq, 'role', m.role, 'body', left(m.body, 160), 'at', m.created_at, 'files', (select count(*) from crm_duet_files f where f.message_id = m.id)) from crm_duet_messages m where m.owner_id = auth.uid() order by m.seq desc limit 1),
    'unread', (select count(*) from crm_duet_messages m join crm_duet_owner o on o.user_id = m.owner_id where m.owner_id = auth.uid() and m.role = 'assistant' and m.created_at > o.read_at),
    'job', (select jsonb_build_object('status', j.status, 'wake', j.wake, 'updated_at', j.updated_at) from crm_duet_jobs j where j.owner_id = auth.uid() and j.status in ('queued','running') order by j.created_at desc limit 1));
end $$;

create or replace function public.crm_duet_read() returns void
language plpgsql security definer set search_path = public as $$
begin
  if not crm_is_duet_owner() then raise exception 'Không có quyền' using errcode = '42501'; end if;
  update crm_duet_owner set read_at = clock_timestamp() where user_id = auth.uid();
end $$;

/** Nội dung một tệp (base64). */
create or replace function public.crm_duet_file(p_id uuid) returns text
language plpgsql stable security definer set search_path = public as $$
declare v text;
begin
  if not crm_is_duet_owner() then raise exception 'Không có quyền' using errcode = '42501'; end if;
  select translate(encode(data, 'base64'), E'\n', '') into v from crm_duet_files where id = p_id and owner_id = auth.uid();
  return v;
end $$;

/** Giành quyền gọi Duet dậy. Nhiều tin gửi sát nhau → chỉ một lượt nhận được mã, nên chỉ gọi một lần (API gọi dậy không có khoá chống trùng). */
create or replace function public.crm_duet_wake_take() returns uuid[]
language plpgsql security definer set search_path = public as $$
declare v uuid[];
begin
  if not crm_is_duet_owner() then raise exception 'Không có quyền' using errcode = '42501'; end if;
  with t as (update crm_duet_jobs set woken_at = now(), wake = null where owner_id = auth.uid() and status = 'queued' and woken_at is null returning id)
  select coalesce(array_agg(id), '{}') into v from t;
  return v;
end $$;

create or replace function public.crm_duet_wake_result(p_jobs uuid[], p_result text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not crm_is_duet_owner() then raise exception 'Không có quyền' using errcode = '42501'; end if;
  update crm_duet_jobs set wake = left(p_result, 100) where owner_id = auth.uid() and id = any(p_jobs);
end $$;

-- ---------- phía máy chủ CRM (cron): chỉ biết "có tin mới cho ai", không thấy nội dung ----------
create or replace function public.crm_duet_notify_take() returns table(owner_id uuid, n bigint)
language plpgsql security definer set search_path = public as $$
begin
  return query with t as (
    update crm_duet_messages m set notified_at = now() from crm_duet_owner o
    where o.user_id = m.owner_id and m.role = 'assistant' and m.notified_at is null returning m.owner_id, m.created_at > o.read_at as chua_doc)
  select t.owner_id, count(*) from t where t.chua_doc group by t.owner_id;
end $$;

-- ---------- phía Claude Duet (chạy SQL qua kết nối Supabase của chủ shop) ----------
/** Nhận lượt việc. Lượt im quá 30 phút được nhận lại, 3 lần không xong thì báo lỗi. Không có việc → null. */
create or replace function public.crm_duet_claim() returns jsonb
language plpgsql set search_path = public as $$
declare g crm_duet_jobs; v_first bigint;
begin
  with dead as (update crm_duet_jobs set status = 'error', updated_at = now() where status = 'running' and claimed_at < now() - interval '30 minutes' and attempts >= 3 returning id, owner_id)
  insert into crm_duet_messages(job_id, owner_id, role, body) select id, owner_id, 'assistant', 'Em nhận việc này 3 lần mà chưa làm xong. Anh nhắn lại giúp em, hoặc nhắn em trong app Claude Duet.' from dead;

  -- không dùng skip locked: đang có tin gửi dở thì đợi, để không bỏ sót
  select j.* into g from crm_duet_jobs j join crm_duet_owner o on o.user_id = j.owner_id
    where j.status = 'queued' or (j.status = 'running' and j.claimed_at < now() - interval '30 minutes')
    order by j.created_at limit 1 for update of j;
  if not found then return null; end if;
  update crm_duet_jobs set status = 'running', need = null, claimed_at = clock_timestamp(), attempts = attempts + 1, updated_at = now() where id = g.id returning * into g;
  select min(seq) into v_first from crm_duet_messages where job_id = g.id;

  return jsonb_build_object('job_id', g.id, 'lan_nhan', g.attempts,
    'tin_moi', (select jsonb_agg(crm_duet_msg_json(m) order by m.seq) from crm_duet_messages m where m.job_id = g.id),
    'lich_su', (select coalesce(jsonb_agg(crm_duet_msg_json(h) order by h.seq), '[]'::jsonb) from (select * from crm_duet_messages x where x.owner_id = g.owner_id and x.seq < v_first order by x.seq desc limit 30) h),
    'dang_cho_anh', (select coalesce(jsonb_agg(jsonb_build_object('job_id', w.id, 'can', w.need, 'da_hoi', (select left(m.body, 1500) from crm_duet_messages m where m.job_id = w.id and m.role = 'assistant' order by m.seq desc limit 1)) order by w.created_at), '[]'::jsonb)
      from crm_duet_jobs w where w.owner_id = g.owner_id and w.status = 'waiting'));
end $$;

create or replace function public.crm_duet_msg_json(m public.crm_duet_messages) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_strip_nulls(jsonb_build_object('tu', case m.role when 'user' then 'chu_shop' else 'duet' end, 'luc', m.created_at, 'noi_dung', left(m.body, 4000), 'chuyen_tiep_tu', m.fwd_from,
    'tra_loi_tin', (select left(r.body, 500) from crm_duet_messages r where r.id = m.reply_to),
    'tep', (select jsonb_agg(jsonb_build_object('file_id', f.id, 'ten', f.name, 'loai', f.mime, 'bytes', f.bytes) order by f.pos) from crm_duet_files f where f.message_id = m.id)))
$$;

/** Trả lời vào khung chat. p_status: done | error | info (hỏi lại) | duet (cần duyệt / đăng nhập trong app Claude Duet). Trả 'queued' nghĩa là vừa có tin mới, nhận tiếp. */
create or replace function public.crm_duet_report(p_job uuid, p_status text, p_text text) returns text
language plpgsql set search_path = public as $$
declare j crm_duet_jobs; v_status text;
begin
  select * into j from crm_duet_jobs where id = p_job for update;
  if not found then raise exception 'Không có lượt việc này'; end if;
  if p_status not in ('done','error','info','duet') then raise exception 'p_status phải là done, error, info hoặc duet'; end if;
  if coalesce(btrim(p_text), '') = '' then raise exception 'Thiếu nội dung trả lời'; end if;
  if j.status not in ('running','waiting') then raise exception 'Lượt việc đang ở trạng thái %, không trả lời được', j.status; end if;
  v_status := case when j.status = 'running' and exists (select 1 from crm_duet_messages m where m.job_id = j.id and m.role = 'user' and m.created_at > j.claimed_at) then 'queued'
    when p_status in ('info','duet') then 'waiting' else p_status end;
  insert into crm_duet_messages(job_id, owner_id, role, body) values (j.id, j.owner_id, 'assistant', left(p_text, 12000));
  update crm_duet_jobs set status = v_status, need = case when v_status = 'waiting' then p_status end, attempts = case when v_status = 'queued' then 0 else attempts end, updated_at = now() where id = j.id;
  return v_status;
end $$;

/** Đóng một việc đang chờ anh khi anh đã trả lời ở tin khác (không thêm tin mới). */
create or replace function public.crm_duet_close(p_job uuid) returns boolean
language plpgsql set search_path = public as $$
begin
  update crm_duet_jobs set status = 'done', need = null, updated_at = now() where id = p_job and status = 'waiting';
  return found;
end $$;

-- quyền gọi hàm: Supabase tự cấp cho mọi vai trò → thu hồi hết rồi mở đúng chỗ
revoke all on function public.crm_is_duet_owner(), public.crm_duet_mime(bytea, text), public.crm_duet_send(text, jsonb, text, uuid), public.crm_duet_state(), public.crm_duet_read(), public.crm_duet_file(uuid),
  public.crm_duet_wake_take(), public.crm_duet_wake_result(uuid[], text), public.crm_duet_notify_take(), public.crm_duet_claim(), public.crm_duet_msg_json(public.crm_duet_messages),
  public.crm_duet_report(uuid, text, text), public.crm_duet_close(uuid) from public, anon, authenticated, service_role;
grant execute on function public.crm_is_duet_owner(), public.crm_duet_send(text, jsonb, text, uuid), public.crm_duet_state(), public.crm_duet_read(), public.crm_duet_file(uuid),
  public.crm_duet_wake_take(), public.crm_duet_wake_result(uuid[], text) to authenticated;
grant execute on function public.crm_duet_notify_take() to service_role;
