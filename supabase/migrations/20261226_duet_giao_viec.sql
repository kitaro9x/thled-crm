-- =====================================================================
-- Giao việc riêng cho Claude Duet (trang /duet): đơn KiotViet, đơn khách, thu chi… kèm ảnh.
-- CHỈ đúng một tài khoản đọc và giao việc được, admin khác cũng không. Không đụng gì tới hội thoại / gửi tin khách.
--
-- Vì sao bảng riêng: crm_conversations / crm_settings / crm_members mở cho MỌI nhân sự (policy *_member_all), nên không
-- thể để khung chat riêng hay "ai là chủ" ở đó. Vì sao ảnh nằm trong bảng: bucket crm-media công khai, ai có link đều mở được.
--
-- Làm sao biết một việc thật sự do chủ shop giao: các bảng này KHÔNG cấp quyền ghi cho ai, kể cả service role (khoá máy chủ,
-- khoá trên VPS). Cửa vào duy nhất là crm_duet_submit / crm_duet_reply, hai hàm này đòi phiên đăng nhập CRM của đúng chủ shop.
-- Ngoại lệ: người có quyền quản trị database (SQL Editor, kết nối Supabase) vẫn sửa được mọi bảng.
--
-- Chạy xong file này trang vẫn đóng với tất cả mọi người, tới khi ghi chủ (docs/DUET.md).
-- =====================================================================

create table if not exists public.crm_duet_owner (
  only_one boolean primary key default true check (only_one),
  user_id uuid not null references auth.users(id) on delete cascade,  -- không trỏ crm_members: bảng đó nhân sự sửa được
  created_at timestamptz not null default now()
);

create table if not exists public.crm_duet_jobs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('nhap_hang','don_khach','thu_chi','khac')),
  -- queued chờ nhận · running Duet đã nhận · waiting chờ chủ shop · done · error · cancelled
  status text not null default 'queued' check (status in ('queued','running','waiting','done','error','cancelled')),
  need text check (need in ('info','duet')),         -- khi waiting: info = trả lời ngay trong CRM · duet = duyệt / đăng nhập trong app Duet
  attempts int not null default 0,
  claimed_at timestamptz,
  woken_at timestamptz,                              -- lúc đã giành quyền gọi Duet dậy cho việc này (null = chưa gọi)
  wake text,                                         -- 'ok' = đã gọi · 'off' = chưa cấu hình · 'lỗi …' = gọi không được, chờ lượt theo giờ
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists crm_duet_jobs_open_idx on public.crm_duet_jobs(created_at) where status in ('queued','running');
create index if not exists crm_duet_jobs_owner_idx on public.crm_duet_jobs(owner_id, created_at desc);

create table if not exists public.crm_duet_messages (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.crm_duet_jobs(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('user','assistant')),
  body text not null default '',
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists crm_duet_messages_job_idx on public.crm_duet_messages(job_id, created_at);

create table if not exists public.crm_duet_files (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.crm_duet_messages(id) on delete cascade,
  job_id uuid not null references public.crm_duet_jobs(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  mime text not null check (mime in ('image/jpeg','application/pdf')),
  bytes int not null,
  data bytea not null,
  created_at timestamptz not null default now()
);
create index if not exists crm_duet_files_job_idx on public.crm_duet_files(job_id);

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
grant select (id, message_id, job_id, owner_id, name, mime, bytes, created_at) on public.crm_duet_files to authenticated;  -- nội dung ảnh lấy qua crm_duet_file()

drop policy if exists crm_duet_jobs_owner_read on public.crm_duet_jobs;
create policy crm_duet_jobs_owner_read on public.crm_duet_jobs for select to authenticated using (owner_id = auth.uid() and crm_is_duet_owner());
drop policy if exists crm_duet_messages_owner_read on public.crm_duet_messages;
create policy crm_duet_messages_owner_read on public.crm_duet_messages for select to authenticated using (owner_id = auth.uid() and crm_is_duet_owner());
drop policy if exists crm_duet_files_owner_read on public.crm_duet_files;
create policy crm_duet_files_owner_read on public.crm_duet_files for select to authenticated using (owner_id = auth.uid() and crm_is_duet_owner());

-- ---------- phía chủ shop (gọi từ trang /duet bằng phiên đăng nhập) ----------
create or replace function public.crm_duet_add_message(p_job uuid, p_text text, p_files jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_msg uuid; f jsonb; v_bin bytea; v_text text := btrim(coalesce(p_text, '')); v_files jsonb := coalesce(p_files, '[]'::jsonb);
begin
  if jsonb_typeof(v_files) <> 'array' or jsonb_array_length(v_files) > 8 then raise exception 'Tối đa 8 ảnh mỗi lần gửi'; end if;
  if v_text = '' and jsonb_array_length(v_files) = 0 then raise exception 'Anh chưa nhập nội dung'; end if;
  if length(v_text) > 4000 then raise exception 'Dài quá 4000 ký tự'; end if;
  insert into crm_duet_messages(job_id, owner_id, role, body) values (p_job, auth.uid(), 'user', v_text) returning id into v_msg;
  for f in select * from jsonb_array_elements(v_files) loop
    v_bin := decode(f->>'data', 'base64');
    if octet_length(v_bin) = 0 or octet_length(v_bin) > 3 * 1024 * 1024 then raise exception 'Mỗi ảnh tối đa 3 MB'; end if;
    -- xem đúng loại tệp bằng nội dung, không tin tên hay mime gửi lên
    if not ((f->>'mime' = 'image/jpeg' and substring(v_bin from 1 for 3) = '\xffd8ff'::bytea) or (f->>'mime' = 'application/pdf' and substring(v_bin from 1 for 5) = '\x255044462d'::bytea)) then
      raise exception 'Chỉ nhận ảnh hoặc PDF'; end if;
    insert into crm_duet_files(message_id, job_id, owner_id, name, mime, bytes, data)
      values (v_msg, p_job, auth.uid(), left(coalesce(nullif(btrim(f->>'name'), ''), 'tệp'), 120), f->>'mime', octet_length(v_bin), v_bin);
  end loop;
  return v_msg;
end $$;

/** Giao một việc mới. */
create or replace function public.crm_duet_submit(p_kind text, p_text text, p_files jsonb default '[]'::jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_job uuid;
begin
  if not crm_is_duet_owner() then raise exception 'Không có quyền' using errcode = '42501'; end if;
  insert into crm_duet_jobs(owner_id, kind) values (auth.uid(), p_kind) returning id into v_job;
  perform crm_duet_add_message(v_job, p_text, p_files);
  return v_job;
end $$;

/** Nhắn thêm vào một việc: trả lời câu hỏi, bổ sung ảnh, hoặc giao lại việc lỗi / đã xong. */
create or replace function public.crm_duet_reply(p_job uuid, p_text text, p_files jsonb default '[]'::jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare v_status text;
begin
  if not crm_is_duet_owner() then raise exception 'Không có quyền' using errcode = '42501'; end if;
  select status into v_status from crm_duet_jobs where id = p_job and owner_id = auth.uid() for update;
  if not found then raise exception 'Không có việc này'; end if;
  perform crm_duet_add_message(p_job, p_text, p_files);
  -- Duet đang làm dở thì để yên: lúc Duet báo kết quả, crm_duet_report thấy có tin mới sẽ tự đưa việc về hàng đợi
  if v_status <> 'running' then
    update crm_duet_jobs set status = 'queued', need = null, attempts = 0, claimed_at = null, woken_at = null, wake = null, updated_at = now() where id = p_job returning status into v_status;
  end if;
  return v_status;
end $$;

/** Huỷ việc Duet chưa nhận hoặc đang chờ chủ shop. */
create or replace function public.crm_duet_cancel(p_job uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not crm_is_duet_owner() then raise exception 'Không có quyền' using errcode = '42501'; end if;
  update crm_duet_jobs set status = 'cancelled', need = null, updated_at = now() where id = p_job and owner_id = auth.uid() and status in ('queued','waiting','error');
  return found;
end $$;

/** Nội dung một ảnh (base64) để hiện trong khung chat. */
create or replace function public.crm_duet_file(p_id uuid) returns text
language plpgsql stable security definer set search_path = public as $$
declare v text;
begin
  if not crm_is_duet_owner() then raise exception 'Không có quyền' using errcode = '42501'; end if;
  select translate(encode(data, 'base64'), E'\n', '') into v from crm_duet_files where id = p_id and owner_id = auth.uid();
  return v;
end $$;

/**
 * Giành quyền gọi Duet dậy cho MỌI việc đang chờ mà chưa gọi. Nhiều tin gửi sát nhau → chỉ lượt đầu nhận được danh sách,
 * các lượt sau nhận mảng rỗng, nên chỉ gọi một lần (API gọi dậy không có khoá chống trùng).
 */
create or replace function public.crm_duet_wake_take() returns uuid[]
language plpgsql security definer set search_path = public as $$
declare v uuid[];
begin
  if not crm_is_duet_owner() then raise exception 'Không có quyền' using errcode = '42501'; end if;
  with t as (update crm_duet_jobs set woken_at = now() where owner_id = auth.uid() and status = 'queued' and woken_at is null returning id)
  select coalesce(array_agg(id), '{}') into v from t;
  return v;
end $$;

create or replace function public.crm_duet_wake_result(p_jobs uuid[], p_result text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not crm_is_duet_owner() then raise exception 'Không có quyền' using errcode = '42501'; end if;
  update crm_duet_jobs set wake = left(p_result, 100) where owner_id = auth.uid() and id = any(p_jobs);
end $$;

-- ---------- phía Claude Duet (chạy SQL qua kết nối Supabase của chủ shop) ----------
/** Nhận việc. Việc "đang làm" im quá 2 giờ được nhận lại, 3 lần không xong thì báo lỗi. */
create or replace function public.crm_duet_claim(p_limit int default 5) returns jsonb
language plpgsql set search_path = public as $$
declare v jsonb;
begin
  with dead as (
    update crm_duet_jobs set status = 'error', updated_at = now()
    where status = 'running' and claimed_at < now() - interval '2 hours' and attempts >= 3 returning id, owner_id)
  insert into crm_duet_messages(job_id, owner_id, role, body)
    select id, owner_id, 'assistant', 'Em nhận việc này 3 lần mà chưa làm xong. Anh nhắn thêm bên dưới để giao lại, hoặc nhắn em trong app Duet.' from dead;

  with pick as (
    select j.id from crm_duet_jobs j join crm_duet_owner o on o.user_id = j.owner_id
    where j.status = 'queued' or (j.status = 'running' and j.claimed_at < now() - interval '2 hours')
    order by j.updated_at limit greatest(1, least(p_limit, 20)) for update of j skip locked),
  got as (
    update crm_duet_jobs j set status = 'running', need = null, claimed_at = clock_timestamp(), attempts = j.attempts + 1, updated_at = now()
    from pick where j.id = pick.id returning j.*)
  select coalesce(jsonb_agg(jsonb_build_object(
    'job_id', g.id, 'loai', g.kind, 'giao_luc', g.created_at, 'lan_nhan', g.attempts,
    'tin', (select jsonb_agg(jsonb_build_object('tu', case m.role when 'user' then 'chu_shop' else 'duet' end, 'luc', m.created_at, 'noi_dung', m.body,
        'tep', (select coalesce(jsonb_agg(jsonb_build_object('file_id', f.id, 'ten', f.name, 'loai', f.mime, 'bytes', f.bytes) order by f.created_at, f.id), '[]'::jsonb) from crm_duet_files f where f.message_id = m.id)
      ) order by m.created_at) from crm_duet_messages m where m.job_id = g.id)
  ) order by g.created_at), '[]'::jsonb) into v from got g;
  return v;
end $$;

/** Báo lại vào khung chat. p_status: done | error | info (hỏi thêm, trả lời trong CRM) | duet (cần duyệt / đăng nhập trong app Duet). */
create or replace function public.crm_duet_report(p_job uuid, p_status text, p_text text) returns text
language plpgsql set search_path = public as $$
declare j crm_duet_jobs; v_new boolean; v_status text;
begin
  select * into j from crm_duet_jobs where id = p_job for update;
  if not found then raise exception 'Không có việc này'; end if;
  if p_status not in ('done','error','info','duet') then raise exception 'p_status phải là done, error, info hoặc duet'; end if;
  if coalesce(btrim(p_text), '') = '' then raise exception 'Thiếu nội dung báo lại'; end if;
  -- việc chờ duyệt trong app Duet được báo xong sau khi chủ shop đã duyệt ở đó
  if not (j.status = 'running' or (j.status = 'waiting' and j.need = 'duet')) then raise exception 'Việc đang ở trạng thái %, không báo được', j.status; end if;
  v_new := exists (select 1 from crm_duet_messages m where m.job_id = j.id and m.role = 'user' and m.created_at > j.claimed_at);
  insert into crm_duet_messages(job_id, owner_id, role, body) values (j.id, j.owner_id, 'assistant', left(p_text, 12000));
  v_status := case when v_new then 'queued' when p_status in ('info','duet') then 'waiting' else p_status end;
  update crm_duet_jobs set status = v_status, need = case when v_status = 'waiting' then p_status end, updated_at = now() where id = j.id;
  return v_status;
end $$;

-- quyền gọi hàm: Supabase tự cấp cho mọi vai trò → thu hồi hết rồi mở đúng chỗ
revoke all on function public.crm_is_duet_owner(), public.crm_duet_add_message(uuid, text, jsonb), public.crm_duet_submit(text, text, jsonb), public.crm_duet_reply(uuid, text, jsonb),
  public.crm_duet_cancel(uuid), public.crm_duet_file(uuid), 
  public.crm_duet_wake_take(), public.crm_duet_wake_result(uuid[], text), public.crm_duet_claim(int), public.crm_duet_report(uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function public.crm_is_duet_owner(), public.crm_duet_submit(text, text, jsonb), public.crm_duet_reply(uuid, text, jsonb), public.crm_duet_cancel(uuid), public.crm_duet_file(uuid),
  public.crm_duet_wake_take(), public.crm_duet_wake_result(uuid[], text) to authenticated;
