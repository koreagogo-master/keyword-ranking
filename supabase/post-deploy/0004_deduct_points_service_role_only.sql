-- 새 /api/points/deduct 서버 경로 배포와 구버전 클라이언트 종료 확인 후 수동 적용
-- 이 파일은 supabase/migrations 밖에 있으므로 DB 선적용 단계에서 자동 실행되지 않습니다.

begin;

revoke execute on function public.deduct_points_dynamic(uuid, text, integer)
  from authenticated, anon, public;
revoke execute on function public.deduct_points_dynamic(uuid, text, integer, text)
  from authenticated, anon, public;

grant execute on function public.deduct_points_dynamic(uuid, text, integer)
  to service_role;
grant execute on function public.deduct_points_dynamic(uuid, text, integer, text)
  to service_role;

commit;
