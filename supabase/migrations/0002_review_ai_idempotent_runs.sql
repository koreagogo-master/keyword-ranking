-- Review AI: 회원별 한도, 요청 멱등성, 건별 차감/결과 저장/실패 환불
--
-- 적용 전 필수 확인:
--   public.deduct_points_dynamic(uuid, text, integer, text)가 json/jsonb 형태로
--   { success: boolean, required?: number }를 반환해야 합니다.
-- 이 마이그레이션은 기존 건당 REVIEW_AI 단가와 차감 순서를 그대로 재사용합니다.
-- pg_cron은 중단된 요청을 클라이언트 접속과 무관하게 자동 환불하는 데 사용합니다.

begin;

-- Supabase 공식 설치 방식: pg_cron은 반드시 pg_catalog에 설치합니다.
create extension if not exists pg_cron with schema pg_catalog;
grant usage on schema cron to postgres;
grant all privileges on all tables in schema cron to postgres;

create table if not exists public.review_ai_requests (
  request_id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  total_items smallint not null check (total_items between 1 and 30),
  member_limit smallint not null check (member_limit in (10, 30)),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists review_ai_requests_user_created_idx
  on public.review_ai_requests (user_id, created_at desc);

create table if not exists public.review_ai_request_items (
  request_id uuid not null references public.review_ai_requests(request_id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  item_key text not null check (length(item_key) between 1 and 100),
  input_hash text not null check (length(input_hash) = 64),
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'succeeded', 'failed')),
  result_text text,
  error_code text,
  charged boolean not null default false,
  refunded boolean not null default false,
  charged_purchased_points bigint not null default 0 check (charged_purchased_points >= 0),
  charged_bonus_points bigint not null default 0 check (charged_bonus_points >= 0),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  attempt_token uuid,
  lease_expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (request_id, item_key)
);

create index if not exists review_ai_request_items_user_status_idx
  on public.review_ai_request_items (user_id, status, updated_at desc);

alter table public.review_ai_requests enable row level security;
alter table public.review_ai_request_items enable row level security;

drop policy if exists "review_ai_requests_select_own" on public.review_ai_requests;
drop policy if exists "review_ai_request_items_select_own" on public.review_ai_request_items;

-- 원장과 결과는 서버의 service_role만 접근합니다. 사용자 세션은 API 인증에만 사용합니다.
revoke all on public.review_ai_requests from public, anon, authenticated;
revoke all on public.review_ai_request_items from public, anon, authenticated;
grant select, insert, update, delete on public.review_ai_requests to service_role;
grant select, insert, update, delete on public.review_ai_request_items to service_role;

create or replace function public.review_ai_claim_item(
  p_user_id uuid,
  p_request_id uuid,
  p_item_key text,
  p_input_hash text,
  p_total_items integer,
  p_description text
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_user_id uuid := p_user_id;
  v_grade text;
  v_limit integer;
  v_request public.review_ai_requests%rowtype;
  v_item public.review_ai_request_items%rowtype;
  v_attempt_token uuid;
  v_item_count integer;
  v_expected_cost bigint;
  v_before_purchased bigint;
  v_before_bonus bigint;
  v_after_purchased bigint;
  v_after_bonus bigint;
  v_deduct_result jsonb;
begin
  if v_user_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_user');
  end if;

  if p_request_id is null
    or p_item_key is null
    or length(p_item_key) not between 1 and 100
    or p_input_hash is null
    or p_input_hash !~ '^[0-9a-f]{64}$'
    or p_total_items is null
    or p_total_items not between 1 and 30 then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- 같은 사용자의 동시 차감을 직렬화하고, 서버가 클라이언트 등급을 신뢰하지 않도록 합니다.
  select lower(coalesce(nullif(trim(grade::text), ''), 'free')),
         coalesce(purchased_points, 0)::bigint,
         coalesce(bonus_points, 0)::bigint
    into v_grade, v_before_purchased, v_before_bonus
    from public.profiles
   where id = v_user_id
   for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'profile_not_found');
  end if;

  v_limit := case when v_grade <> 'free' then 30 else 10 end;
  if p_total_items > v_limit then
    return jsonb_build_object(
      'ok', false,
      'code', 'review_limit_exceeded',
      'memberLimit', v_limit
    );
  end if;

  select point_cost::bigint
    into v_expected_cost
    from public.point_policies
   where page_type = 'REVIEW_AI';

  if not found or v_expected_cost < 0 then
    return jsonb_build_object('ok', false, 'code', 'point_policy_missing');
  end if;

  insert into public.review_ai_requests (
    request_id, user_id, total_items, member_limit
  )
  values (
    p_request_id, v_user_id, p_total_items, v_limit
  )
  on conflict (request_id) do nothing;

  select *
    into v_request
    from public.review_ai_requests
   where request_id = p_request_id;

  if not found
    or v_request.user_id <> v_user_id
    or v_request.total_items <> p_total_items
    or v_request.member_limit <> v_limit then
    return jsonb_build_object('ok', false, 'code', 'request_conflict');
  end if;

  select *
    into v_item
    from public.review_ai_request_items
   where request_id = p_request_id
     and item_key = p_item_key
   for update;

  if found then
    if v_item.user_id <> v_user_id or v_item.input_hash <> p_input_hash then
      return jsonb_build_object('ok', false, 'code', 'item_conflict');
    end if;

    if v_item.status = 'succeeded' then
      return jsonb_build_object(
        'ok', true,
        'state', 'cached',
        'resultText', v_item.result_text,
        'charged', v_item.charged,
        'refunded', v_item.refunded
      );
    end if;

    if v_item.status = 'processing' and v_item.lease_expires_at > now() then
      return jsonb_build_object('ok', true, 'state', 'processing');
    end if;

    -- 타임아웃 뒤 같은 요청을 재개할 때는 이미 차감한 포인트를 다시 차감하지 않습니다.
    if v_item.status = 'processing' and v_item.charged and not v_item.refunded then
      update public.review_ai_request_items
         set lease_expires_at = now() + interval '45 seconds',
             attempt_token = gen_random_uuid(),
             attempt_count = attempt_count + 1,
             updated_at = now()
       where request_id = p_request_id
         and item_key = p_item_key
      returning attempt_token into v_attempt_token;

      return jsonb_build_object(
        'ok', true,
        'state', 'ready',
        'charged', true,
        'attemptToken', v_attempt_token
      );
    end if;

    if v_item.status = 'failed' and not v_item.refunded then
      return jsonb_build_object('ok', false, 'code', 'refund_pending');
    end if;
  else
    select count(*)
      into v_item_count
      from public.review_ai_request_items
     where request_id = p_request_id;

    if v_item_count >= v_request.total_items then
      return jsonb_build_object('ok', false, 'code', 'request_item_limit_exceeded');
    end if;

    insert into public.review_ai_request_items (
      request_id, user_id, item_key, input_hash, status
    )
    values (
      p_request_id, v_user_id, p_item_key, p_input_hash, 'pending'
    );
  end if;

  -- 기존 포인트 정책과 차감 우선순위를 그대로 사용합니다.
  select to_jsonb(public.deduct_points_dynamic(
    v_user_id,
    'REVIEW_AI',
    1,
    coalesce(nullif(p_description, ''), '리뷰 답글 생성 (1건)')
  ))
  into v_deduct_result;

  if v_deduct_result is null
    or coalesce((v_deduct_result ->> 'success')::boolean, false) is false then
    update public.review_ai_request_items
       set status = 'failed',
           error_code = 'point_insufficient',
           charged = false,
           refunded = true,
           charged_purchased_points = 0,
           charged_bonus_points = 0,
           attempt_token = null,
           lease_expires_at = null,
           updated_at = now()
     where request_id = p_request_id
       and item_key = p_item_key;

    return jsonb_build_object(
      'ok', false,
      'code', 'point_insufficient',
      'required', coalesce((v_deduct_result ->> 'required')::bigint, 0)
    );
  end if;

  select coalesce(purchased_points, 0)::bigint,
         coalesce(bonus_points, 0)::bigint
    into v_after_purchased, v_after_bonus
    from public.profiles
   where id = v_user_id;

  if v_before_purchased - v_after_purchased < 0
    or v_before_bonus - v_after_bonus < 0
    or (v_before_purchased - v_after_purchased)
       + (v_before_bonus - v_after_bonus) <> v_expected_cost then
    raise exception 'unexpected REVIEW_AI point delta';
  end if;

  update public.review_ai_request_items
     set status = 'processing',
         error_code = null,
         charged = true,
         refunded = false,
         charged_purchased_points = greatest(0, v_before_purchased - v_after_purchased),
         charged_bonus_points = greatest(0, v_before_bonus - v_after_bonus),
         attempt_count = attempt_count + 1,
         attempt_token = gen_random_uuid(),
         lease_expires_at = now() + interval '45 seconds',
         updated_at = now()
   where request_id = p_request_id
     and item_key = p_item_key
  returning attempt_token into v_attempt_token;

  update public.review_ai_requests
     set updated_at = now()
   where request_id = p_request_id;

  return jsonb_build_object(
    'ok', true,
    'state', 'ready',
    'charged', true,
    'attemptToken', v_attempt_token
  );
exception
  when others then
    raise warning '[review_ai_claim_item] %', sqlerrm;
    return jsonb_build_object('ok', false, 'code', 'billing_error');
end;
$$;

create or replace function public.review_ai_complete_item(
  p_user_id uuid,
  p_request_id uuid,
  p_item_key text,
  p_attempt_token uuid,
  p_result_text text
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_user_id uuid := p_user_id;
  v_item public.review_ai_request_items%rowtype;
begin
  if v_user_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_user');
  end if;

  if p_attempt_token is null or nullif(trim(p_result_text), '') is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_completion');
  end if;

  -- 모든 수명주기 RPC는 profiles → item 순서로 잠가 교착을 방지합니다.
  perform 1
    from public.profiles
   where id = v_user_id
   for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'profile_not_found');
  end if;

  select *
    into v_item
    from public.review_ai_request_items
   where request_id = p_request_id
     and item_key = p_item_key
     and user_id = v_user_id
   for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'item_not_found');
  end if;

  if v_item.status = 'succeeded' then
    return jsonb_build_object('ok', true, 'state', 'cached', 'resultText', v_item.result_text);
  end if;

  if v_item.attempt_token is distinct from p_attempt_token then
    return jsonb_build_object('ok', false, 'code', 'stale_attempt');
  end if;

  if v_item.status <> 'processing' or v_item.refunded then
    return jsonb_build_object('ok', false, 'code', 'item_not_processing');
  end if;

  update public.review_ai_request_items
     set status = 'succeeded',
         result_text = p_result_text,
         error_code = null,
         lease_expires_at = null,
         updated_at = now()
   where request_id = p_request_id
     and item_key = p_item_key;

  update public.review_ai_requests
     set updated_at = now()
   where request_id = p_request_id;

  return jsonb_build_object('ok', true, 'state', 'succeeded', 'resultText', p_result_text);
end;
$$;

create or replace function public.review_ai_fail_item(
  p_user_id uuid,
  p_request_id uuid,
  p_item_key text,
  p_attempt_token uuid,
  p_error_code text default 'generation_failed'
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_user_id uuid := p_user_id;
  v_item public.review_ai_request_items%rowtype;
  v_refund bigint;
begin
  if v_user_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_user');
  end if;

  if p_attempt_token is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_attempt');
  end if;

  perform 1
    from public.profiles
   where id = v_user_id
   for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'profile_not_found');
  end if;

  select *
    into v_item
    from public.review_ai_request_items
   where request_id = p_request_id
     and item_key = p_item_key
     and user_id = v_user_id
   for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'item_not_found');
  end if;

  if v_item.status = 'succeeded' then
    return jsonb_build_object('ok', true, 'state', 'succeeded', 'resultText', v_item.result_text);
  end if;

  if v_item.attempt_token is distinct from p_attempt_token then
    return jsonb_build_object('ok', false, 'code', 'stale_attempt');
  end if;

  if v_item.refunded then
    return jsonb_build_object('ok', true, 'state', 'failed', 'refunded', true);
  end if;

  v_refund := v_item.charged_purchased_points + v_item.charged_bonus_points;

  if v_item.charged and v_refund > 0 then
    update public.profiles
       set purchased_points = coalesce(purchased_points, 0) + v_item.charged_purchased_points,
           bonus_points = coalesce(bonus_points, 0) + v_item.charged_bonus_points
     where id = v_user_id;

    insert into public.point_history (
      user_id,
      change_type,
      change_amount,
      page_type,
      description
    )
    values (
      v_user_id,
      'REFUND',
      v_refund,
      'REVIEW_AI',
      '[자동 환불] 리뷰 답글 생성 실패 (' || p_item_key || ')'
    );
  end if;

  update public.review_ai_request_items
     set status = 'failed',
         result_text = null,
         error_code = coalesce(nullif(p_error_code, ''), 'generation_failed'),
         refunded = true,
         lease_expires_at = null,
         updated_at = now()
   where request_id = p_request_id
     and item_key = p_item_key;

  update public.review_ai_requests
     set updated_at = now()
   where request_id = p_request_id;

  return jsonb_build_object(
    'ok', true,
    'state', 'failed',
    'refunded', true,
    'refundAmount', v_refund
  );
exception
  when others then
    raise warning '[review_ai_fail_item] %', sqlerrm;
    return jsonb_build_object('ok', false, 'code', 'refund_error');
end;
$$;

create or replace function public.review_ai_refund_stale_items(
  p_limit integer default 200
)
returns integer
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_item record;
  v_refunded integer := 0;
  v_result jsonb;
begin
  if p_limit is null or p_limit not between 1 and 1000 then
    raise exception 'p_limit must be between 1 and 1000';
  end if;

  for v_item in
    select request_id, user_id, item_key, attempt_token
      from public.review_ai_request_items
     where status = 'processing'
       and attempt_token is not null
       and lease_expires_at <= now()
     order by user_id, request_id, item_key
     limit p_limit
  loop
    v_result := public.review_ai_fail_item(
      v_item.user_id,
      v_item.request_id,
      v_item.item_key,
      v_item.attempt_token,
      'generation_timeout'
    );
    if coalesce((v_result ->> 'refunded')::boolean, false) then
      v_refunded := v_refunded + 1;
    end if;
  end loop;

  return v_refunded;
end;
$$;

revoke all on function public.review_ai_claim_item(uuid, uuid, text, text, integer, text)
  from public, anon, authenticated;
revoke all on function public.review_ai_complete_item(uuid, uuid, text, uuid, text)
  from public, anon, authenticated;
revoke all on function public.review_ai_fail_item(uuid, uuid, text, uuid, text)
  from public, anon, authenticated;
revoke all on function public.review_ai_refund_stale_items(integer)
  from public, anon, authenticated;

grant execute on function public.review_ai_claim_item(uuid, uuid, text, text, integer, text)
  to service_role;
grant execute on function public.review_ai_complete_item(uuid, uuid, text, uuid, text)
  to service_role;
grant execute on function public.review_ai_fail_item(uuid, uuid, text, uuid, text)
  to service_role;
grant execute on function public.review_ai_refund_stale_items(integer)
  to service_role;

-- 같은 이름의 작업이 있으면 pg_cron이 일정을 갱신하므로 재실행해도 중복 작업이 생기지 않습니다.
select cron.schedule(
  'review-ai-stale-refund',
  '* * * * *',
  'select public.review_ai_refund_stale_items(200);'
);

commit;

-- 롤백 순서:
-- 1) 애플리케이션을 기존 route로 되돌립니다.
-- 2) processing 행을 모두 완료 또는 환불하고 cron.unschedule('review-ai-stale-refund')을 실행합니다.
-- 3) review_ai_* 함수와 테이블을 제거합니다. 처리 중 원장이 있는 상태에서는 테이블을 삭제하지 않습니다.
