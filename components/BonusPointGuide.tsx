'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, ArrowRight, Clock3, Coins, Gift, Loader2, X } from 'lucide-react';
import { useAuth } from '@/app/contexts/AuthContext';
import { createClient } from '@/app/utils/supabase/client';
import { POINT_TOOL_CATALOG } from '@/app/lib/points/toolCatalog';

interface PointPolicyRow {
  page_type: string;
  page_name: string | null;
  point_cost: number;
}

interface AvailableTool {
  pageType: string;
  name: string;
  href: string;
  unit: string;
  pointCost: number;
}

interface PointBalanceUpdate {
  userId: string;
  purchasedPoints: number;
  bonusPoints: number;
}

interface PointBalanceOverride extends PointBalanceUpdate {
  profileSnapshot: unknown;
}

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const BONUS_POPUP_DELAY_MS = 900;

let pointPolicyCache: PointPolicyRow[] | null = null;
let pointPolicyPromise: Promise<PointPolicyRow[]> | null = null;

function getSessionKey(userId: string) {
  return `bonus_point_guide_closed:${userId}`;
}

function getHiddenUntilKey(userId: string) {
  return `bonus_point_guide_hidden_until:${userId}`;
}

async function loadPointPolicies(): Promise<PointPolicyRow[]> {
  if (pointPolicyCache) return pointPolicyCache;
  if (pointPolicyPromise) return pointPolicyPromise;

  pointPolicyPromise = (async () => {
    const supabase = createClient();
    const { data, error } = await supabase
      .from('point_policies')
      .select('page_type, page_name, point_cost');

    if (error) throw error;

    const rows = (data ?? []).map((row) => ({
      page_type: String(row.page_type),
      page_name: row.page_name ? String(row.page_name) : null,
      point_cost: Number(row.point_cost),
    }));
    pointPolicyCache = rows;
    return rows;
  })();

  try {
    return await pointPolicyPromise;
  } finally {
    pointPolicyPromise = null;
  }
}

export default function BonusPointGuide() {
  const router = useRouter();
  const { user, profile } = useAuth();
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pointAlertActive, setPointAlertActive] = useState(false);
  const [bonusVisibleForUser, setBonusVisibleForUser] = useState<string | null>(null);
  const [toolsVisibleForUser, setToolsVisibleForUser] = useState<string | null>(null);
  const [policies, setPolicies] = useState<PointPolicyRow[] | null>(pointPolicyCache);
  const [loadingPolicies, setLoadingPolicies] = useState(false);
  const [policyError, setPolicyError] = useState('');
  const [policyRetryKey, setPolicyRetryKey] = useState(0);
  const [balanceOverride, setBalanceOverride] = useState<PointBalanceOverride | null>(null);

  const currentBalanceOverride =
    balanceOverride && balanceOverride.userId === user?.id && balanceOverride.profileSnapshot === profile
      ? balanceOverride
      : null;
  const bonusPoints = Math.max(
    0,
    Number(currentBalanceOverride?.bonusPoints ?? profile?.bonus_points ?? 0),
  );
  const purchasedPoints = Math.max(
    0,
    Number(currentBalanceOverride?.purchasedPoints ?? profile?.purchased_points ?? 0),
  );
  const totalPoints = bonusPoints + purchasedPoints;
  const bonusVisible = Boolean(user && bonusPoints > 0 && bonusVisibleForUser === user.id);
  const toolsVisible = Boolean(user && toolsVisibleForUser === user.id);

  const hideForSession = useCallback(() => {
    if (!user || typeof window === 'undefined') return;
    sessionStorage.setItem(getSessionKey(user.id), 'true');
  }, [user]);

  const closeAll = useCallback(() => {
    hideForSession();
    setBonusVisibleForUser(null);
    setToolsVisibleForUser(null);
  }, [hideForSession]);

  useEffect(() => {
    const handlePointAlertVisibility = (event: Event) => {
      const { visible } = (event as CustomEvent<{ visible?: boolean }>).detail ?? {};
      const active = Boolean(visible);
      setPointAlertActive(active);
      if (active) {
        setBonusVisibleForUser(null);
        setToolsVisibleForUser(null);
      }
    };

    const handleOpenTools = () => {
      if (!user) return;
      hideForSession();
      setPointAlertActive(false);
      setBonusVisibleForUser(null);
      setToolsVisibleForUser(user.id);
    };

    const handlePointBalanceUpdate = (event: Event) => {
      const detail = (event as CustomEvent<PointBalanceUpdate>).detail;
      if (!detail || detail.userId !== user?.id) return;
      setBalanceOverride({
        ...detail,
        profileSnapshot: profile,
      });
    };

    window.addEventListener('point-alert-visibility', handlePointAlertVisibility);
    window.addEventListener('open-point-tools', handleOpenTools);
    window.addEventListener('point-balance-updated', handlePointBalanceUpdate);
    return () => {
      window.removeEventListener('point-alert-visibility', handlePointAlertVisibility);
      window.removeEventListener('open-point-tools', handleOpenTools);
      window.removeEventListener('point-balance-updated', handlePointBalanceUpdate);
    };
  }, [hideForSession, profile, user]);

  useEffect(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    if (!user || bonusPoints <= 0 || pointAlertActive || toolsVisible) return;

    const closedForSession = sessionStorage.getItem(getSessionKey(user.id)) === 'true';
    const hiddenUntil = Number(localStorage.getItem(getHiddenUntilKey(user.id)) ?? 0);
    if (closedForSession || hiddenUntil > Date.now()) return;

    if (hiddenUntil > 0) {
      localStorage.removeItem(getHiddenUntilKey(user.id));
    }

    timerRef.current = setTimeout(() => {
      setBonusVisibleForUser(user.id);
    }, BONUS_POPUP_DELAY_MS);

    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [bonusPoints, pointAlertActive, toolsVisible, user]);

  useEffect(() => {
    if (!toolsVisible || policies) return;

    let active = true;
    const loadPolicies = async () => {
      setLoadingPolicies(true);
      setPolicyError('');

      try {
        const rows = await loadPointPolicies();
        if (!active) return;
        setPolicies(rows);
      } catch (error) {
        if (!active) return;
        console.error('포인트 정책 조회 실패:', error);
        setPolicyError('도구별 포인트 정보를 불러오지 못했습니다.');
      }
      setLoadingPolicies(false);
    };

    void loadPolicies();
    return () => {
      active = false;
    };
  }, [policies, policyRetryKey, toolsVisible]);

  const availableTools = useMemo<AvailableTool[]>(() => {
    if (!policies) return [];

    const policyMap = new Map(policies.map((policy) => [policy.page_type, policy]));
    return POINT_TOOL_CATALOG.flatMap((tool) => {
      const policy = policyMap.get(tool.pageType);
      if (!policy || !Number.isFinite(policy.point_cost)) return [];
      if (policy.point_cost <= 0 || policy.point_cost > totalPoints) return [];

      return [{
        pageType: tool.pageType,
        name: policy.page_name?.trim() || tool.name,
        href: tool.href,
        unit: tool.unit,
        pointCost: policy.point_cost,
      }];
    }).sort((a, b) => a.pointCost - b.pointCost || a.name.localeCompare(b.name, 'ko'));
  }, [policies, totalPoints]);

  const openTools = () => {
    if (!user) return;
    hideForSession();
    setBonusVisibleForUser(null);
    setToolsVisibleForUser(user.id);
  };

  const hideForSevenDays = () => {
    if (!user) return;
    localStorage.setItem(getHiddenUntilKey(user.id), String(Date.now() + SEVEN_DAYS_MS));
    hideForSession();
    setBonusVisibleForUser(null);
  };

  const navigateToTool = (href: string) => {
    closeAll();
    router.push(href);
  };

  if ((!bonusVisible && !toolsVisible) || pointAlertActive) return null;

  if (toolsVisible) {
    return (
      <aside
        className="fixed bottom-4 right-4 z-[9998] flex max-h-[min(620px,calc(100vh-2rem))] w-[calc(100vw-2rem)] max-w-[390px] flex-col overflow-hidden rounded-2xl border border-indigo-100 bg-white shadow-2xl"
        aria-label="포인트로 이용 가능한 도구"
      >
        <div className="flex items-start justify-between gap-3 bg-[#4F46E5] px-5 py-4 text-white">
          <div>
            <div className="mb-1 flex items-center gap-2">
              <Coins className="h-5 w-5" aria-hidden="true" />
              <h2 className="font-bold !text-white">포인트로 이용 가능한 도구</h2>
            </div>
            <p className="text-sm text-indigo-100">
              현재 사용 가능 포인트 <strong className="text-white">{totalPoints.toLocaleString()}P</strong>
            </p>
          </div>
          <button
            type="button"
            onClick={closeAll}
            className="rounded-full p-1.5 text-indigo-100 transition-colors hover:bg-white/15 hover:text-white"
            aria-label="닫기"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {loadingPolicies && (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-gray-500">
              <Loader2 className="h-5 w-5 animate-spin text-[#4F46E5]" />
              실제 포인트 정책을 확인하고 있습니다.
            </div>
          )}

          {!loadingPolicies && policyError && (
            <div className="rounded-xl bg-red-50 px-4 py-6 text-center text-sm text-red-700">
              {policyError}
              <button
                type="button"
                onClick={() => {
                  setPolicyError('');
                  setPolicies(null);
                  setPolicyRetryKey((current) => current + 1);
                }}
                className="mt-3 block w-full font-semibold text-red-700 underline"
              >
                다시 시도
              </button>
            </div>
          )}

          {!loadingPolicies && !policyError && policies && availableTools.length === 0 && (
            <div className="rounded-xl bg-gray-50 px-4 py-8 text-center text-sm text-gray-600">
              현재 포인트로 이용 가능한 유료 도구가 없습니다.
            </div>
          )}

          {!loadingPolicies && !policyError && availableTools.length > 0 && (
            <ul className="space-y-2">
              {availableTools.map((tool) => (
                <li key={tool.pageType}>
                  <button
                    type="button"
                    onClick={() => navigateToTool(tool.href)}
                    className="group flex w-full items-center justify-between gap-3 rounded-xl border border-gray-200 px-3.5 py-2.5 text-left transition-colors hover:border-indigo-200 hover:bg-indigo-50"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-sm font-semibold text-gray-900">{tool.name}</span>
                      <span className="shrink-0 text-xs text-gray-500">{tool.unit}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      <strong className="text-sm text-[#4F46E5]">{tool.pointCost.toLocaleString()}P</strong>
                      <ArrowRight className="h-4 w-4 text-gray-400 transition-transform group-hover:translate-x-0.5 group-hover:text-[#4F46E5]" />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="border-t border-gray-100 bg-gray-50 px-4 py-3">
          {bonusPoints > 0 ? (
            <button
              type="button"
              onClick={() => {
                setToolsVisibleForUser(null);
                if (user) setBonusVisibleForUser(user.id);
              }}
              className="flex items-center gap-1 text-xs font-medium text-gray-600 hover:text-[#4F46E5]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              가입 혜택 안내로 돌아가기
            </button>
          ) : (
            <button
              type="button"
              onClick={closeAll}
              className="text-xs font-medium text-gray-600 hover:text-[#4F46E5]"
            >
              닫기
            </button>
          )}
        </div>
      </aside>
    );
  }

  return (
    <aside
      className="fixed bottom-4 right-4 z-[9998] w-[calc(100vw-2rem)] max-w-[390px] overflow-hidden rounded-2xl border border-indigo-100 bg-white shadow-2xl"
      aria-label="가입 보너스 포인트 안내"
      aria-live="polite"
    >
      <div className="relative bg-gradient-to-br from-[#4F46E5] to-[#6366F1] px-5 py-3.5 text-white">
        <button
          type="button"
          onClick={closeAll}
          className="absolute right-3 top-3 rounded-full p-1.5 text-indigo-100 transition-colors hover:bg-white/15 hover:text-white"
          aria-label="닫기"
        >
          <X className="h-5 w-5" />
        </button>

        <Gift className="mx-auto mb-1.5 h-6 w-6 text-indigo-100" aria-hidden="true" />
        <h2 className="px-8 text-center text-[16px] !font-medium leading-snug !text-white">
          아직 사용하지 않은 혜택이 있습니다!
        </h2>
        <div className="mt-2 flex items-center justify-center gap-2 text-indigo-100">
          <span className="text-sm">보유 보너스 포인트</span>
          <strong className="text-[22px] font-semibold leading-none text-white">
            {bonusPoints.toLocaleString()}P
          </strong>
        </div>
      </div>

      <div className="p-5">
        <p className="text-sm leading-6 text-gray-600 !text-center">
          보유 포인트로 다양한 마케팅 도구를 체험해 보세요.
        </p>
        <button
          type="button"
          onClick={openTools}
          className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-[#4F46E5] px-4 py-3 text-sm font-bold text-white transition-colors hover:bg-[#4338CA]"
        >
          포인트로 이용 가능한 도구 보기
          <ArrowRight className="h-4 w-4" />
        </button>
        <div className="mt-3 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={hideForSevenDays}
            className="flex items-center gap-1.5 text-xs font-medium text-gray-500 hover:text-[#4F46E5]"
          >
            <Clock3 className="h-3.5 w-3.5" />
            7일간 보지 않기
          </button>
          <button
            type="button"
            onClick={closeAll}
            className="text-xs font-medium text-gray-500 hover:text-gray-800"
          >
            닫기
          </button>
        </div>
      </div>
    </aside>
  );
}
