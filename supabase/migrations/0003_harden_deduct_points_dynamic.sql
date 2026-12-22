-- 기존 포인트 차감 함수 보강
--
-- 목적:
--   1) 기존 3인자/4인자 함수의 반환 형식, 보너스 우선 차감, 이력 기록 차이를 유지
--   2) profiles 행을 먼저 잠가 동시 요청의 초과 차감을 차단
--   3) 현재 배포된 클라이언트 호환을 위해 authenticated는 본인 ID에만 호출 허용
--   4) 신규 서버 API와 review-ai는 service_role로 호출
--
-- 새 서버 API 배포와 구버전 클라이언트 종료 확인 후
-- supabase/post-deploy/0004_deduct_points_service_role_only.sql을 별도로 적용합니다.

begin;

do $$
begin
  if to_regprocedure('public.deduct_points_dynamic(uuid,text,integer)') is null
     and to_regprocedure('public.deduct_points_dynamic_legacy_3(uuid,text,integer)') is null then
    raise exception 'missing deduct_points_dynamic(uuid,text,integer)';
  end if;

  if to_regprocedure('public.deduct_points_dynamic(uuid,text,integer,text)') is null
     and to_regprocedure('public.deduct_points_dynamic_legacy_4(uuid,text,integer,text)') is null then
    raise exception 'missing deduct_points_dynamic(uuid,text,integer,text)';
  end if;

  if to_regprocedure('public.deduct_points_dynamic_legacy_3(uuid,text,integer)') is null then
    alter function public.deduct_points_dynamic(uuid, text, integer)
      rename to deduct_points_dynamic_legacy_3;
  end if;

  if to_regprocedure('public.deduct_points_dynamic_legacy_4(uuid,text,integer,text)') is null then
    alter function public.deduct_points_dynamic(uuid, text, integer, text)
      rename to deduct_points_dynamic_legacy_4;
  end if;
end;
$$;

revoke all on function public.deduct_points_dynamic_legacy_3(uuid, text, integer)
  from public, anon, authenticated, service_role;
revoke all on function public.deduct_points_dynamic_legacy_4(uuid, text, integer, text)
  from public, anon, authenticated, service_role;

create or replace function public.deduct_points_dynamic(
  p_user_id uuid,
  p_page_type text,
  p_item_count integer
)
returns json
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_jwt_role text := coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    auth.role()
  );
  v_auth_user_id uuid := auth.uid();
  v_bonus_points integer;
  v_purchased_points integer;
  v_result json;
begin
  if v_jwt_role = 'authenticated'
     and (v_auth_user_id is null or v_auth_user_id is distinct from p_user_id) then
    return json_build_object(
      'success', false,
      'error', 'forbidden_user',
      'deducted', 0
    );
  end if;

  if p_user_id is null then
    return json_build_object(
      'success', false,
      'error', 'invalid_user',
      'deducted', 0
    );
  end if;

  if p_page_type is null or nullif(trim(p_page_type), '') is null then
    return json_build_object(
      'success', false,
      'error', 'invalid_page_type',
      'deducted', 0
    );
  end if;

  if p_item_count is null or p_item_count <= 0 or p_item_count > 10000 then
    return json_build_object(
      'success', false,
      'error', 'invalid_item_count',
      'deducted', 0
    );
  end if;

  select bonus_points, purchased_points
    into v_bonus_points, v_purchased_points
    from public.profiles
   where id = p_user_id
   for update;

  if not found then
    return json_build_object(
      'success', false,
      'error', 'profile_not_found',
      'deducted', 0
    );
  end if;

  -- 기존 NULL 값은 0으로 정규화하되 정상적인 0P 정책은 기존 함수에 그대로 위임합니다.
  if v_bonus_points is null or v_purchased_points is null then
    update public.profiles
       set bonus_points = coalesce(bonus_points, 0),
           purchased_points = coalesce(purchased_points, 0)
     where id = p_user_id;
  end if;

  select public.deduct_points_dynamic_legacy_3(
    p_user_id,
    p_page_type,
    p_item_count
  )::json
  into v_result;

  return v_result;
end;
$$;

create or replace function public.deduct_points_dynamic(
  p_user_id uuid,
  p_page_type text,
  p_item_count integer,
  -- 기존 클라이언트는 항상 설명을 전달합니다. 기본값을 제거해 3인자 오버로드 모호성을 방지합니다.
  p_description text
)
returns json
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_jwt_role text := coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    auth.role()
  );
  v_auth_user_id uuid := auth.uid();
  v_bonus_points integer;
  v_purchased_points integer;
  v_result json;
begin
  if v_jwt_role = 'authenticated'
     and (v_auth_user_id is null or v_auth_user_id is distinct from p_user_id) then
    return json_build_object(
      'success', false,
      'error', 'forbidden_user',
      'deducted', 0
    );
  end if;

  if p_user_id is null then
    return json_build_object(
      'success', false,
      'error', 'invalid_user',
      'deducted', 0
    );
  end if;

  if p_page_type is null or nullif(trim(p_page_type), '') is null then
    return json_build_object(
      'success', false,
      'error', 'invalid_page_type',
      'deducted', 0
    );
  end if;

  if p_item_count is null or p_item_count <= 0 or p_item_count > 10000 then
    return json_build_object(
      'success', false,
      'error', 'invalid_item_count',
      'deducted', 0
    );
  end if;

  select bonus_points, purchased_points
    into v_bonus_points, v_purchased_points
    from public.profiles
   where id = p_user_id
   for update;

  if not found then
    return json_build_object(
      'success', false,
      'error', 'profile_not_found',
      'deducted', 0
    );
  end if;

  if v_bonus_points is null or v_purchased_points is null then
    update public.profiles
       set bonus_points = coalesce(bonus_points, 0),
           purchased_points = coalesce(purchased_points, 0)
     where id = p_user_id;
  end if;

  -- 4인자 기존 함수가 차감과 USE 이력 기록을 한 트랜잭션에서 처리합니다.
  select public.deduct_points_dynamic_legacy_4(
    p_user_id,
    p_page_type,
    p_item_count,
    p_description
  )::json
  into v_result;

  return v_result;
end;
$$;

alter function public.deduct_points_dynamic(uuid, text, integer) owner to postgres;
alter function public.deduct_points_dynamic(uuid, text, integer, text) owner to postgres;

revoke all on function public.deduct_points_dynamic(uuid, text, integer)
  from public, anon;
revoke all on function public.deduct_points_dynamic(uuid, text, integer, text)
  from public, anon;

grant execute on function public.deduct_points_dynamic(uuid, text, integer)
  to authenticated, service_role;
grant execute on function public.deduct_points_dynamic(uuid, text, integer, text)
  to authenticated, service_role;

commit;
