import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * 리뷰 AI 포인트 원장과 수명주기 RPC는 service_role만 호출할 수 있습니다.
 * 사용자 인증은 API route의 쿠키 기반 클라이언트에서 별도로 완료한 뒤 사용합니다.
 */
export function createReviewAiSupabaseAdmin(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceRoleKey) return null;

  return createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
