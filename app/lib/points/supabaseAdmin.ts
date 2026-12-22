import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * 포인트 차감 RPC 전용 서버 클라이언트입니다.
 * 사용자 인증은 API route의 쿠키 기반 클라이언트에서 먼저 확인해야 합니다.
 */
export function createPointSupabaseAdmin(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceRoleKey) return null;

  return createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
