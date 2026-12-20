-- Trợ lý AI: tìm sản phẩm không cần gõ dấu, và không bắt buộc khớp MỌI chữ.
-- v2 dùng LIKE ALL trên chữ có dấu: "den chum pha le" → 0 mẫu, "đèn chùm phòng khách" → 0 mẫu.
-- v3: bỏ dấu cả câu hỏi lẫn dữ liệu, chấm điểm theo số chữ khớp, lấy mẫu khớp >= 60% số chữ,
-- xếp mẫu khớp nhiều chữ nhất lên trước. Chỉ thêm hàm mới, không đổi v2 (code tự quay về v2 nếu chưa chạy file này).

create or replace function public.crm_vn_fold(s text)
returns text language sql immutable parallel safe as $$
  select translate(lower(normalize(coalesce(s, ''), NFC)),
    'àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ',
    'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd')
$$;

create or replace function public.crm_ai_search_products_v3(q text, p_line text default null, p_min bigint default null, p_max bigint default null, p_limit integer default 8, p_co_den boolean default null)
returns table(source text, code text, line text, line_name text, url text, price_text text, price_from bigint, image_url text, specs jsonb, categories text[])
language sql stable security definer set search_path to 'public' as $function$
  with words as (
    select coalesce(array_agg(distinct w), '{}') as ws
    from regexp_split_to_table(crm_vn_fold(trim(coalesce(q, ''))), '\s+') w where w <> ''
  ),
  items as (
    select 'landing_items'::text as source, i.model as code, i.line, l.name as line_name,
           'https://www.thled.vn' || coalesce(l.path, '') as url, i.gia as price_text, i.gia_tu as price_from,
           crm_ai_abs_url(i.image_url) as image_url, i.specs, i.categories,
           crm_vn_fold(concat_ws(' ', i.model, i.slug, i.gia, i.specs::text, array_to_string(i.categories, ' '), l.name)) as hay,
           null::boolean as co_den
    from landing_items i left join landing_lines l on l.code = i.line
    where i.active
    union all
    select 'landing_fans', f.model, 'quat-tran', 'Quạt trần', 'https://www.thled.vn/quattrandongnai', f.gia, f.gia_tu,
           crm_ai_abs_url(coalesce(f.image_url, f.thumb_url)),
           jsonb_strip_nulls(jsonb_build_object('mau_sac', f.mau_sac, 'chieu_cao', f.chieu_cao, 'duong_kinh', f.duong_kinh,
             'dong_co', f.dong_co, 'den', f.den, 'co_den', f.co_den, 'bao_hanh', f.bao_hanh, 'so_canh', f.so_canh)),
           f.categories,
           crm_vn_fold(concat_ws(' ', f.model, f.slug, f.gia, f.mau_sac, f.chieu_cao, f.duong_kinh, f.dong_co, f.den, f.bao_hanh,
             array_to_string(f.categories, ' '), 'quạt trần', f.so_canh::text || ' cánh',
             case when f.co_den then 'có đèn' when f.co_den = false then 'không đèn' end)),
           f.co_den
    from landing_fans f where f.active
  ),
  scored as (
    select it.*, (select count(*) from unnest(w.ws) x where it.hay like '%' || x || '%') as diem, cardinality(w.ws) as so_chu
    from items it, words w
  )
  select s.source, s.code, s.line, s.line_name, s.url, s.price_text, s.price_from, s.image_url, s.specs, s.categories
  from scored s
  where (s.so_chu = 0 or s.diem >= greatest(1, ceil(s.so_chu * 0.6)))
    and (p_line is null or s.line = p_line)
    and (p_min is null or s.price_from >= p_min)
    and (p_max is null or s.price_from <= p_max)
    and (p_co_den is null or s.co_den = p_co_den)
  order by (crm_vn_fold(s.code) = crm_vn_fold(trim(coalesce(q, '')))) desc, s.diem desc, (s.price_from is null), s.price_from
  limit least(greatest(coalesce(p_limit, 8), 1), 20);
$function$;

revoke all on function public.crm_ai_search_products_v3(text, text, bigint, bigint, integer, boolean) from public, anon, authenticated;
grant execute on function public.crm_ai_search_products_v3(text, text, bigint, bigint, integer, boolean) to service_role;
