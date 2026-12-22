// app/hooks/usePoint.ts
'use client';

import { useRouter, usePathname } from 'next/navigation';
import { createClient } from '@/app/utils/supabase/client';
import {
  PAID_ONLY_PAGE_TYPES,
  POINT_PAGE_TYPE_BY_PATH,
} from '@/app/lib/points/deductionPolicy';

interface DeductionResult {
  success?: boolean;
  required?: number;
  error?: string;
}

export const usePoint = () => {
  const router = useRouter();
  const pathname = usePathname();
  const supabase = createClient();

  const deductPoints = async (userId: string | undefined, fallbackPoints: number, itemCount: number = 1, keyword: string = "") => {
    const pageType = POINT_PAGE_TYPE_BY_PATH[pathname];
    let freeCountExhausted = false;

    if (!pageType) {
       console.error("포인트 정책 맵핑이 누락된 페이지입니다:", pathname);
       return false;
    }

    // ====================================================================
    // 🌟 1. 비로그인 사용자 처리 (IP 기반 1일 1회 무료 검색)
    // ====================================================================
    if (!userId) {
      // ⚠️ 유료 전용 기능은 비로그인 시 즉시 차단
      if (PAID_ONLY_PAGE_TYPES.has(pageType)) {
        alert("해당 기능은 회원가입 및 로그인 후 이용하실 수 있습니다.");
        router.push('/login');
        return false;
      }

      try {
        // 접속자 IP 가져오기
        const ipRes = await fetch('https://api.ipify.org?format=json');
        const ipData = await ipRes.json();
        const clientIp = ipData.ip;

        if (!clientIp) throw new Error("IP 주소를 확인할 수 없습니다.");

        // DB에 해당 IP가 오늘 검색했는지 확인
        const { data: isAllowed } = await supabase.rpc('check_guest_limit', { user_ip: clientIp });

        if (isAllowed) {
          console.log(`✅ 비회원 1일 1회 무료 검색 통과 (IP: ${clientIp})`);
          // 비회원 무료 사용 기록 (fire-and-forget: 실패해도 검색 흐름 유지)
          fetch('/api/log-guest-free', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pageType, keyword: keyword || null }),
          }).catch((err) => console.error('비회원 무료 사용 기록 실패:', err));
          return true; // 1회 무료 통과!
        } else {
          // 이미 1회를 사용했다면 랭킹프로 스타일 안내 모달 표시
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('show-guest-limit-modal'));
          }
          return false;
        }
      } catch (err) {
        console.error("비로그인 사용자 IP 체크 중 에러:", err);
        alert("일시적인 오류가 발생했습니다. 잠시 후 다시 시도해주세요.");
        return false;
      }
    }

    // ====================================================================
    // 🌟 2. 로그인 사용자 처리 (매일 5회 무료 검색)
    // ====================================================================
    if (!PAID_ONLY_PAGE_TYPES.has(pageType)) {
      try {
        const res = await fetch('/api/use-free-count', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userId, itemCount, pageType, keyword: keyword || null }),
        });

        if (res.ok) {
          const data = await res.json();
          if (data.success === true) {
            console.log(`✅ 회원 무료 검색 통과! (남은 횟수: ${data.newCount}회)`);
            return true; // 회원 5회 무료 통과!
          }
          // success === false && reason === 'exhausted' → 유료 포인트 단계로 계속 진행
          freeCountExhausted = data.reason === 'exhausted';
        }
        // API 호출 실패(네트워크 오류 등) → 유료 포인트 단계로 계속 진행
      } catch (error) {
        console.error("회원 무료 횟수 체크 중 오류 발생:", error);
        // 오류 발생 시에도 유료 포인트 단계로 계속 진행
      }
    }

    // ====================================================================
    // 🌟 3. 유료 결제 로직 (무료 횟수를 다 썼거나 유료 전용 페이지인 경우)
    // ====================================================================
    const description = keyword ? `[${keyword}] 검색 (${itemCount}건)` : `${itemCount}건 조회`;

    let data: DeductionResult | null = null;
    let deductionError = false;

    try {
      const response = await fetch('/api/points/deduct', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pageType,
          itemCount,
          description,
        }),
      });
      data = (await response.json()) as DeductionResult;
      deductionError = !response.ok;
    } catch (error) {
      console.error('포인트 차감 API 호출 실패:', error);
      deductionError = true;
    }

    if (deductionError || !data || data.success === false) {
      const totalRequired = data?.required || fallbackPoints;
      let remaining = 0;

      // 차감 실패 시에만 실제 잔액을 확인해 안내 문구의 정확성을 보장합니다.
      const { data: currentProfile } = await supabase
        .from('profiles')
        .select('purchased_points, bonus_points')
        .eq('id', userId)
        .maybeSingle();
      if (currentProfile) {
        remaining = (currentProfile.purchased_points || 0) + (currentProfile.bonus_points || 0);
        window.dispatchEvent(new CustomEvent('point-balance-updated', {
          detail: {
            userId,
            purchasedPoints: currentProfile.purchased_points || 0,
            bonusPoints: currentProfile.bonus_points || 0,
          }
        }));
      }

      // 🌟 window.confirm 대신 커스텀 알림창 (0P 소진)
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('show-point-alert', {
          detail: { level: 0, remaining, required: totalRequired }
        }));
      }

      return false;
    }

    // ====================================================================
    // 🌟 4. [수정됨] 철벽 보안을 뚫고 안전한 RPC 통로로 IP 기록하기
    // ====================================================================
    try {
      const ipRes = await fetch('https://api.ipify.org?format=json');
      const ipData = await ipRes.json();
      const currentIp = ipData.ip;

      if (currentIp) {
        // 보안이 뚫려있는 전용 통로(RPC)를 통해 안전하게 IP만 쏙 집어넣습니다.
        await supabase.rpc('update_latest_history_ip', {
          p_user_id: userId,
          p_ip: currentIp
        });
        console.log(`✅ 포인트 차감 완료 (IP 기록 완료: ${currentIp})`);
      }
    } catch (ipErr) {
      console.warn("IP 기록 업데이트 실패:", ipErr);
    }

    // ====================================================================
    // 🌟 5. 잔액 임계값 알림 체크 (시스템 설정 기반)
    // ====================================================================
    try {
      const { data: profile } = await supabase
        .from('profiles')
        .select('purchased_points, bonus_points')
        .eq('id', userId)
        .single();

      if (profile && typeof window !== 'undefined') {
        const remaining = (profile.purchased_points || 0) + (profile.bonus_points || 0);
        window.dispatchEvent(new CustomEvent('point-balance-updated', {
          detail: {
            userId,
            purchasedPoints: profile.purchased_points || 0,
            bonusPoints: profile.bonus_points || 0,
          }
        }));

        // 무료 횟수 소진 안내는 회원별로 하루 한 번만 표시합니다.
        // 현재 요청의 포인트 차감이 끝난 뒤 조회한 실제 잔액을 사용합니다.
        if (freeCountExhausted && remaining > 0) {
          const today = new Date().toISOString().slice(0, 10);
          const noticeKey = `free_count_exhausted_notice:${userId}:${today}`;
          if (!localStorage.getItem(noticeKey)) {
            localStorage.setItem(noticeKey, 'true');
            window.dispatchEvent(new CustomEvent('show-point-alert', {
              detail: { level: -1, remaining, type: 'free-exhausted' }
            }));
            return true;
          }
        }
        
        // 시스템 설정에서 임계값 가져오기
        const { data: alertData } = await supabase
          .from('system_settings')
          .select('*')
          .in('setting_key', ['alert_threshold_low', 'alert_threshold_mid']);
          
        let lowThreshold = 500;
        let midThreshold = 1000;
        
        if (alertData) {
          const lowStr = alertData.find(d => d.setting_key === 'alert_threshold_low')?.setting_value;
          const midStr = alertData.find(d => d.setting_key === 'alert_threshold_mid')?.setting_value;
          if (lowStr) lowThreshold = parseInt(lowStr, 10);
          if (midStr) midThreshold = parseInt(midStr, 10);
        }

        const thresholds = [lowThreshold, midThreshold].sort((a, b) => a - b); // 낮은 것부터 확인

        // 가장 낮은 미표시 알림 하나 찾기
        for (const threshold of thresholds) {
          if (remaining <= threshold) {
            const key = `point_alert_shown_${threshold}`;
            // 사용자가 'X'를 눌러서 강제로 닫은 기록이 없으면 알림 띄움
            if (!localStorage.getItem(key)) {
              window.dispatchEvent(new CustomEvent('show-point-alert', {
                detail: { level: threshold, remaining }
              }));
              break;
            }
          }
        }
      }
    } catch (err) {
      console.warn('포인트 잔액 알림 체크 실패:', err);
    }

    return true;
  };

  return { deductPoints };
};