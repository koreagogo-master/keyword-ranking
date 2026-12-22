'use client';

import { useState, useEffect, useRef, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from "@/app/contexts/AuthContext";
import {
  MAX_PRODUCT_PRESETS,
  chunkReviewItems,
  hasPointInsufficientResult,
  isPaidMemberGrade,
  mergeReviewResults,
  resolveAddCount,
  resolveReviewLimit,
  type ReviewGenerationResult,
} from '@/app/lib/review-ai/workflow';
import { createClient } from "@/app/utils/supabase/client";
import SavedSearchesDrawer from "@/components/SavedSearchesDrawer";
import AiTabs from "@/components/AiTabs";
import HelpButton from "@/components/HelpButton";

// ─── 인라인 SVG 아이콘 (lucide-react 미설치 → 직접 구현) ─────
// width/height를 16px로 통일 — 버튼 내 아이콘이 확실히 보이도록
const IconPlus = () => (
  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24"
    fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
    style={{ display: 'inline-block', verticalAlign: 'middle', flexShrink: 0 }}>
    <line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" />
  </svg>
);
const IconTrash = () => (
  <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24"
    fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
    style={{ display: 'inline-block', verticalAlign: 'middle', flexShrink: 0 }}>
    <polyline points="3 6 5 6 21 6" /><path d="M19 6l-1 14H6L5 6" />
    <path d="M10 11v6" /><path d="M14 11v6" /><path d="M9 6V4h6v2" />
  </svg>
);

// ─── 제품 컬러 팔레트 (파스텔톤, 인덱스 순서) ────────────────
const PRESET_COLORS = [
  { dot: 'bg-blue-400', selectBg: 'bg-blue-50', border: 'border-blue-300', text: '!text-blue-700' },
  { dot: 'bg-green-400', selectBg: 'bg-green-50', border: 'border-green-300', text: '!text-green-700' },
  { dot: 'bg-yellow-400', selectBg: 'bg-yellow-50', border: 'border-yellow-300', text: '!text-yellow-700' },
  { dot: 'bg-purple-400', selectBg: 'bg-purple-50', border: 'border-purple-300', text: '!text-purple-700' },
  { dot: 'bg-orange-400', selectBg: 'bg-orange-50', border: 'border-orange-300', text: '!text-orange-700' },
] as const;

// ─── 타입 정의 ────────────────────────────────────────────────
interface ProductPreset {
  id: number;
  name: string;
  url: string;
  desc: string;       // 제품 핵심 장점
  isUrlAnalysisOn: boolean; // URL 심층 분석 토글 (프리셋별)
  colorIdx: number;   // PRESET_COLORS 인덱스
}

interface ReviewCard {
  id: number;
  text: string;
  presetId: number | null;
  isPhoto: boolean;
  isNegative: boolean;
}

type AiResult = ReviewGenerationResult;

interface ReviewApiResponse {
  requestId: string;
  results: AiResult[];
  pointInsufficient?: boolean;
  error?: string;
  code?: string;
}

const TONE_OPTIONS = [
  { id: 'friendly-repurchase', label: '친절 + 재구매' },
  { id: 'friendly', label: '친절/공감' },
  { id: 'repurchase', label: '재구매 유도' },
  { id: 'expert', label: '전문/신뢰' },
  { id: 'apologize', label: '정중한 사과' },
] as const;

type ToneId = typeof TONE_OPTIONS[number]['id'];

const createPreset = (id: number, colorIdx: number): ProductPreset =>
  ({ id, name: '', url: '', desc: '', isUrlAnalysisOn: false, colorIdx });

const createCard = (id: number): ReviewCard =>
  ({ id, text: '', presetId: null, isPhoto: false, isNegative: false });

const INITIAL_PRESETS: ProductPreset[] = [createPreset(1, 0)];
const INITIAL_CARDS: ReviewCard[] = [1, 2].map(createCard);

// ─── 메인 컴포넌트 ─────────────────────────────────────────────
function ReviewAiContent() {

  // ── 제품 프리셋 상태
  const [presets, setPresets] = useState<ProductPreset[]>(INITIAL_PRESETS);

  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [saveToast, setSaveToast] = useState(false);
  const { user, profile, isLoading: authLoading, refreshProfile } = useAuth();
  const router = useRouter();
  const [isLoginModalOpen, setIsLoginModalOpen] = useState(false);
  const isPaidUser = isPaidMemberGrade(profile?.grade);
  const maxReviewCards = resolveReviewLimit(profile?.grade);

  useEffect(() => {
    if (authLoading) return;
    setIsLoginModalOpen(!user);
  }, [authLoading, user]);

  const searchParams = useSearchParams();
  const historyId = searchParams.get('id');

  useEffect(() => {
    if (historyId) {
      const fetchHistoryData = async () => {
        const supabase = createClient();
        const { data } = await supabase
          .from('saved_searches')
          .select('settings')
          .eq('id', historyId)
          .single();

        if (data && data.settings) {
          const settings = typeof data.settings === 'string' ? JSON.parse(data.settings) : data.settings;
          if (settings.presets && Array.isArray(settings.presets)) {
            const limitedPresets = settings.presets.slice(0, MAX_PRODUCT_PRESETS);
            setPresets(limitedPresets.length > 0 ? limitedPresets : INITIAL_PRESETS);
          }
        }
      };
      fetchHistoryData();
    }
  }, [historyId]);

  const handleSaveCurrentSetting = async () => {
    if (!user) {
      setIsLoginModalOpen(true);
      return;
    }
    const hasName = presets.some(p => p.name.trim());
    if (!hasName) {
      alert('최소 하나 이상의 제품명을 입력한 후 저장해 주세요.');
      return;
    }
    const presetNames = presets
      .map(p => p.name.trim())
      .filter(Boolean)
      .join(', ');
    const title = `리뷰 답글 AI - ${presetNames}`;
    const settingsToSave = { presets, selectedTone, isEmojiOff };
    const supabase = createClient();
    const { error } = await supabase.from('saved_searches').insert({
      user_id: user.id,
      page_type: 'REVIEW_AI',
      nickname: '',
      keyword: title,
      settings: settingsToSave,
    });
    if (!error) {
      setSaveToast(true);
      setTimeout(() => setSaveToast(false), 3000);
    } else {
      alert(`저장 실패: ${error.message}`);
    }
  };

  const handleApplySavedSetting = (item: { settings?: unknown; [key: string]: unknown }) => {
    setIsDrawerOpen(false);
    let raw: Record<string, unknown> | null = null;
    const src = item?.settings ?? item;
    if (typeof src === 'string') {
      try { raw = JSON.parse(src); } catch { raw = null; }
    } else if (src && typeof src === 'object') {
      raw = src as Record<string, unknown>;
    }
    if (!raw) { alert('저장된 설정을 불러오지 못했습니다.'); return; }

    // 프리셋 복원
    if (Array.isArray(raw.presets)) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const normalized = (raw.presets as any[])
        .slice(0, MAX_PRODUCT_PRESETS)
        .map((p, idx) => ({
          id: p.id ?? idx + 1,
          name: p.name ?? '',
          url: p.url ?? '',
          desc: p.desc ?? '',
          isUrlAnalysisOn: p.isUrlAnalysisOn ?? false,
          colorIdx: p.colorIdx ?? idx % PRESET_COLORS.length,
        } as ProductPreset));
      setPresets(normalized.length > 0 ? normalized : INITIAL_PRESETS);
      setResults([]);
      setGenerationProgress({ completed: 0, total: 0 });
      setIsGenerated(false);
    }
    // 톤앤매너 복원
    const toneIds = TONE_OPTIONS.map(t => t.id);
    if (typeof raw.selectedTone === 'string' && toneIds.includes(raw.selectedTone as ToneId)) {
      setSelectedTone(raw.selectedTone as ToneId);
    }
    // 이모지 복원
    if (typeof raw.isEmojiOff === 'boolean') {
      setIsEmojiOff(raw.isEmojiOff);
    }
  };

  const addPreset = () => {
    setPresets(prev => {
      if (prev.length >= MAX_PRODUCT_PRESETS) return prev;
      const nextId = Math.max(0, ...prev.map(preset => preset.id)) + 1;
      const colorIdx = prev.length % PRESET_COLORS.length;
      return [...prev, createPreset(nextId, colorIdx)];
    });
  };

  const removePreset = (id: number) => {
    if (presets.length <= 1) return;
    setPresets(prev => prev.filter(p => p.id !== id));
    setCards(prev => prev.map(c => c.presetId === id ? { ...c, presetId: null } : c));
    setResults([]);
    setGenerationProgress({ completed: 0, total: 0 });
    setIsGenerated(false);
  };

  const updatePreset = (id: number, patch: Partial<Omit<ProductPreset, 'id' | 'colorIdx'>>) => {
    setPresets(prev => prev.map(p => p.id === id ? { ...p, ...patch } : p));
    setResults([]);
    setGenerationProgress({ completed: 0, total: 0 });
    setIsGenerated(false);
  };

  // ── 톤앤매너 / 공통 설정
  const [selectedTone, setSelectedTone] = useState<ToneId>('friendly-repurchase');
  const [isEmojiOff, setIsEmojiOff] = useState(true);

  // ── 리뷰 카드 상태
  const [cards, setCards] = useState<ReviewCard[]>(INITIAL_CARDS);
  const [results, setResults] = useState<AiResult[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [retryingIds, setRetryingIds] = useState<Set<number>>(new Set());
  const [allCopied, setAllCopied] = useState(false);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [isGenerated, setIsGenerated] = useState(false);
  const [generationProgress, setGenerationProgress] = useState({ completed: 0, total: 0 });
  const requestTotalsRef = useRef(new Map<string, number>());
  const generationLockRef = useRef(false);
  const retryLockRef = useRef(new Set<number>());

  const resetGeneratedResults = () => {
    setResults([]);
    setGenerationProgress({ completed: 0, total: 0 });
    setIsGenerated(false);
  };

  const handleToneChange = (tone: ToneId) => {
    setSelectedTone(tone);
    resetGeneratedResults();
  };

  const handleEmojiToggle = () => {
    setIsEmojiOff(previous => !previous);
    resetGeneratedResults();
  };

  const addCards = (requestedCount: number) => {
    setCards(prev => {
      const addCount = resolveAddCount(prev.length, requestedCount, maxReviewCards);
      if (addCount === 0) return prev;
      const nextId = Math.max(0, ...prev.map(card => card.id)) + 1;
      const added = Array.from({ length: addCount }, (_, index) => createCard(nextId + index));
      return [...prev, ...added];
    });
    setIsGenerated(false);
  };
  const removeLastCard = () => {
    if (cards.length <= 1) return;
    const removedCardId = cards[cards.length - 1]?.id;
    setCards(prev => prev.slice(0, -1));
    if (removedCardId !== undefined) {
      setResults(prev => prev.filter(result => result.id !== removedCardId));
    }
    setIsGenerated(false);
  };
  const updateCard = (id: number, patch: Partial<Omit<ReviewCard, 'id'>>) => {
    setCards(prev => prev.map(c => c.id === id ? { ...c, ...patch } : c));
    setResults(prev => prev.filter(result => result.id !== id));
    setIsGenerated(false);
  };

  const showPointChargePopup = (required = 0) => {
    window.dispatchEvent(
      new CustomEvent('show-point-alert', {
        detail: { level: 0, remaining: 0, required },
      })
    );
  };

  const recoverStoredResults = async (
    requestId: string,
    waitForTerminal = false
  ): Promise<AiResult[]> => {
    let latestResults: AiResult[] = [];
    const maxAttempts = waitForTerminal ? 24 : 1;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        const response = await fetch(
          `/api/review-ai?requestId=${encodeURIComponent(requestId)}`,
          { cache: 'no-store' }
        );
        if (response.ok) {
          const data = (await response.json()) as ReviewApiResponse;
          latestResults = Array.isArray(data.results) ? data.results : [];
          if (!latestResults.some(result => result.status === 'processing')) {
            return latestResults;
          }
        }
      } catch {
        // 다음 폴링에서 저장 결과나 만료 환불 상태를 다시 확인합니다.
      }

      if (attempt < maxAttempts - 1) {
        await new Promise(resolve => setTimeout(resolve, 2_000));
      }
    }

    return latestResults;
  };

  const sendReviewBatch = async (
    requestId: string,
    totalCount: number,
    reviews: Array<{
      id: number;
      text: string;
      isPhoto: boolean;
      isNegative: boolean;
      presetName?: string;
      presetDesc?: string;
    }>
  ): Promise<ReviewApiResponse> => {
    const response = await fetch('/api/review-ai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestId,
        totalCount,
        tone: selectedTone,
        isEmojiOff,
        reviews,
      }),
    });

    const data = (await response.json()) as ReviewApiResponse;
    if (!response.ok) {
      throw new Error(data.error || `HTTP 오류 ${response.status}`);
    }
    return data;
  };

  // ── 생성 핸들러 — 빈 입력을 제외하고 최대 5건씩 순차 요청
  const handleGenerate = async () => {
    if (generationLockRef.current) return;
    if (!user) {
      setIsLoginModalOpen(true);
      return;
    }

    let effectiveResults = results;
    const processingRequestIds = [
      ...new Set(
        results
          .filter(result => result.status === 'processing')
          .map(result => result.requestId)
      ),
    ];
    if (processingRequestIds.length > 0) {
      generationLockRef.current = true;
      try {
        for (const activeRequestId of processingRequestIds) {
          const recovered = await recoverStoredResults(activeRequestId, true);
          effectiveResults = mergeReviewResults(effectiveResults, recovered);
        }
        setResults(effectiveResults);
      } finally {
        generationLockRef.current = false;
      }

      if (effectiveResults.some(result => result.status === 'processing')) {
        alert('이전 요청의 처리 상태가 아직 확정되지 않았습니다. 잠시 후 다시 시도해 주세요.');
        return;
      }
    }

    const validCards = cards.filter(card => card.text.trim() !== '');
    if (validCards.length === 0) {
      alert('답글을 생성할 리뷰를 입력해주세요.');
      return;
    }
    if (validCards.length > maxReviewCards) {
      alert(`현재 회원 등급은 리뷰를 최대 ${maxReviewCards}개까지 생성할 수 있습니다.`);
      return;
    }
    if (
      processingRequestIds.length > 0 &&
      validCards.every(card =>
        effectiveResults.some(
          result => result.id === card.id && result.status === 'succeeded'
        )
      )
    ) {
      setGenerationProgress({ completed: validCards.length, total: validCards.length });
      setIsGenerated(true);
      await refreshProfile?.();
      return;
    }

    const isPresetMissing = validCards.some(card => {
      if (card.presetId === null) return true;
      const preset = presets.find(item => item.id === card.presetId);
      return !preset || preset.name.trim() === '';
    });
    if (isPresetMissing) {
      alert('리뷰에 해당하는 제품명을 선택해 주세요.');
      return;
    }

    const presetMap = new Map(
      presets.map(preset => [
        preset.id,
        {
          name: preset.name.trim() || `제품 ${preset.id}`,
          desc: preset.desc.trim(),
        },
      ])
    );
    const validReviews = validCards.map(card => ({
      id: card.id,
      text: card.text,
      isPhoto: card.isPhoto,
      isNegative: card.isNegative,
      presetName:
        card.presetId !== null ? (presetMap.get(card.presetId)?.name ?? undefined) : undefined,
      presetDesc:
        card.presetId !== null ? (presetMap.get(card.presetId)?.desc ?? undefined) : undefined,
    }));

    const succeededIds = new Set(
      effectiveResults
        .filter(result => result.status === 'succeeded')
        .map(result => result.id)
    );
    const isPartialResume =
      succeededIds.size > 0 && succeededIds.size < validReviews.length;
    const reviewsForRun = isPartialResume
      ? validReviews.filter(review => !succeededIds.has(review.id))
      : validReviews;

    const requestId = crypto.randomUUID();
    requestTotalsRef.current.set(requestId, validReviews.length);
    const batches = chunkReviewItems(reviewsForRun);

    generationLockRef.current = true;
    setIsLoading(true);
    setIsGenerated(false);
    if (isPartialResume) {
      setResults(effectiveResults.filter(result => result.status === 'succeeded'));
    } else {
      setResults([]);
    }
    setGenerationProgress({
      completed: isPartialResume ? succeededIds.size : 0,
      total: validReviews.length,
    });

    let completed = isPartialResume ? succeededIds.size : 0;
    let stoppedForPoints = false;
    let waitedForProcessing = false;

    try {
      for (const batch of batches) {
        const data = await sendReviewBatch(requestId, validReviews.length, batch);
        let batchResults = Array.isArray(data.results) ? data.results : [];
        if (batchResults.some(result => result.status === 'processing')) {
          waitedForProcessing = true;
          const recovered = await recoverStoredResults(requestId, true);
          const recoveredById = new Map(recovered.map(result => [result.id, result]));
          batchResults = batchResults.map(
            result => recoveredById.get(result.id) ?? result
          );
        }
        const visibleResults = batchResults.filter(
          result => result.status !== 'point_insufficient'
        );

        setResults(previous => mergeReviewResults(previous, visibleResults));
        completed += batchResults.filter(
          result => result.status === 'succeeded' || result.status === 'failed'
        ).length;
        setGenerationProgress({
          completed: Math.min(completed, validReviews.length),
          total: validReviews.length,
        });

        if (data.pointInsufficient || hasPointInsufficientResult(batchResults)) {
          const required =
            batchResults.find(result => result.status === 'point_insufficient')?.required ?? 0;
          showPointChargePopup(required);
          stoppedForPoints = true;
          break;
        }

        if (batchResults.some(result => result.status === 'processing')) {
          throw new Error('일부 답글의 처리 상태가 확정되지 않았습니다. 잠시 후 개별 재생성해 주세요.');
        }
      }

      setIsGenerated(!stoppedForPoints && completed >= validReviews.length);
    } catch (error) {
      const recovered = await recoverStoredResults(requestId, !waitedForProcessing);
      if (recovered.length > 0) {
        setResults(previous => mergeReviewResults(previous, recovered));
      }
      const message = error instanceof Error ? error.message : '알 수 없는 오류';
      alert(
        `답글 생성이 중단되었습니다. 완료된 답글은 유지됩니다.\n${message}`
      );
    } finally {
      try {
        await refreshProfile?.();
      } finally {
        setIsLoading(false);
        generationLockRef.current = false;
      }
    }
  };

  // ── 실패 건 단건 재생성 — 다시 차감하되 실패하면 같은 건을 즉시 환불
  const handleRetry = async (cardId: number) => {
    if (retryLockRef.current.has(cardId)) return;
    const card = cards.find(item => item.id === cardId);
    if (!card || card.text.trim() === '') return;

    const previousResult = results.find(result => result.id === cardId);
    const requestId = previousResult?.requestId ?? crypto.randomUUID();
    const totalCount = requestTotalsRef.current.get(requestId) ?? 1;
    requestTotalsRef.current.set(requestId, totalCount);
    const preset =
      card.presetId !== null ? presets.find(item => item.id === card.presetId) : null;

    retryLockRef.current.add(cardId);
    setRetryingIds(previous => new Set(previous).add(cardId));

    try {
      const data = await sendReviewBatch(requestId, totalCount, [
        {
          id: card.id,
          text: card.text,
          isPhoto: card.isPhoto,
          isNegative: card.isNegative,
          presetName: preset ? preset.name.trim() || `제품 ${preset.id}` : undefined,
          presetDesc: preset ? preset.desc.trim() : undefined,
        },
      ]);
      let apiResults = Array.isArray(data.results) ? data.results : [];

      if (data.pointInsufficient || hasPointInsufficientResult(apiResults)) {
        const required =
          apiResults.find(result => result.status === 'point_insufficient')?.required ?? 0;
        showPointChargePopup(required);
        return;
      }

      if (apiResults.some(result => result.status === 'processing')) {
        const recovered = await recoverStoredResults(requestId, true);
        const recoveredById = new Map(recovered.map(result => [result.id, result]));
        apiResults = apiResults.map(result => recoveredById.get(result.id) ?? result);
      }

      setResults(previous => mergeReviewResults(previous, apiResults));
      if (apiResults.some(result => result.status === 'processing')) {
        alert('재생성 상태가 아직 확정되지 않았습니다. 잠시 후 다시 시도해 주세요.');
      }
    } catch (error) {
      const recovered = await recoverStoredResults(requestId, true);
      if (recovered.length > 0) {
        setResults(previous => mergeReviewResults(previous, recovered));
      }
      const message = error instanceof Error ? error.message : '알 수 없는 오류';
      alert(`답글 재생성 중 오류가 발생했습니다:\n${message}`);
    } finally {
      try {
        await refreshProfile?.();
      } finally {
        retryLockRef.current.delete(cardId);
        setRetryingIds(previous => {
          const next = new Set(previous);
          next.delete(cardId);
          return next;
        });
      }
    }
  };

  // ── 복사
  const copyAll = () => {
    const validCards = cards
      .map((card, index) => ({ card, displayNumber: index + 1 }))
      .filter(({ card }) => card.text.trim() !== '');
    const lines = validCards.map(({ card, displayNumber }) => {
      const preset = card.presetId !== null ? presets.find(p => p.id === card.presetId) : null;
      const productName = preset
        ? (preset.name.trim() || `제품 ${preset.id}`)
        : '제품 미선택';
      const resultText = results.find(r => r.id === card.id)?.text ?? '';
      const isError = resultText.startsWith('[오류]');
      const replyLine = (!resultText || isError)
        ? '--> "답변 생성 실패 또는 미생성"'
        : `--> "${resultText}"`;
      return `#${displayNumber} [${productName}]\n"${card.text}"\n${replyLine}`;
    });
    navigator.clipboard.writeText(lines.join('\n\n')).then(() => {
      setAllCopied(true);
      setTimeout(() => setAllCopied(false), 2500);
    }).catch(() => { });
  };
  const copyOne = (text: string, id: number) => {
    navigator.clipboard.writeText(text).then(() => {
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 2000);
    }).catch(() => { });
  };

  // ── 헬퍼: presetId → colorIdx
  const getColor = (presetId: number | null) => {
    if (presetId === null) return null;
    const p = presets.find(x => x.id === presetId);
    return p ? PRESET_COLORS[p.colorIdx] : null;
  };

  const presetLabel = (p: ProductPreset) =>
    p.name.trim() ? p.name.trim() : `제품 ${p.id}`;

  const resultMap = new Map(results.map(result => [result.id, result]));
  const validCardsCount = cards.filter(c => c.text.trim() !== '').length;

  return (
    <>
      {/* review-ai 저장 기능 비활성화: saveToast 알림 주석 처리 */}
      {/* {saveToast && (
        <div className="fixed top-24 right-12 z-[9999] flex items-center gap-3 bg-[#5244e8]/80 text-white text-[15px] font-bold px-7 py-4 rounded-2xl shadow-[0_10px_40px_-10px_rgba(82,68,232,0.6)] border border-indigo-400/30 animate-fade-in-down backdrop-blur-sm">
          <svg className="w-6 h-6 text-indigo-100 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          현재 설정이 성공적으로 저장되었습니다.
        </div>
      )} */}
      <link
        href="https://cdn.jsdelivr.net/gh/moonspam/NanumSquare@2.0/nanumsquare.css"
        rel="stylesheet"
        type="text/css"
      />

      <div
        className="flex min-h-screen bg-[#f8f9fa] !text-[#3c4043] antialiased tracking-tight"
        style={{ fontFamily: "'NanumSquare', sans-serif" }}
      >
        <main className="flex-1 ml-64 px-10 pt-10 pb-32 relative">
          <div className="max-w-7xl mx-auto">
            <AiTabs />

            {/* ── 페이지 헤더 */}
            <div className="flex justify-between items-start mb-6">
              <div>
                <div className="flex items-center gap-2 mb-2">
                  <h1 className="!text-2xl font-bold !text-gray-900">리뷰 답글 AI 어시스턴트</h1>
                  <HelpButton href="https://blog.naver.com/lboll/224297740359" tooltip="도움말" />
                </div>
                <p className="!text-sm !text-slate-500 leading-relaxed">
                  제품 프리셋을 등록하고 고객 리뷰를 붙여넣으면 AI가 브랜드 톤앤매너에 맞는 답글을 자동으로 작성합니다.<br />
                  포토 리뷰나 악플 대응 옵션을 활용해 상황에 꼭 맞는 맞춤형 답변을 생성해 보세요!
                </p>

                <p className="text-sm text-slate-500 mt-2 leading-relaxed">
                  자주 사용하는 리뷰 답변 생성 설정은{" "}
                  <span className="font-bold text-slate-700">&#39;현재 설정 저장&#39;</span>으로 보관할 수 있습니다.
                  <br />
                  다음 생성 시{" "}
                  <span className="font-bold text-slate-700">&#39;저장된 목록 보기&#39;</span>에서 불러와 같은 조건으로 빠르게 다시 사용할 수 있습니다.{" "}
                  <span className="font-bold text-[#5244e8]">저장 기능은 로그인 후 사용할 수 있습니다.</span>
                </p>
              </div>
              <div className="flex items-center gap-2 mt-1 shrink-0">
                <button
                  onClick={handleSaveCurrentSetting}
                  className="px-4 py-2 text-sm font-bold text-white bg-slate-400 rounded-md shadow-sm hover:bg-slate-500 transition-colors flex items-center gap-1.5"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M8 7H5a2 2 0 00-2 2v9a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-3m-1 4l-3 3m0 0l-3-3m3 3V4" /></svg>
                  현재 설정 저장
                </button>
                <button
                  onClick={() => {
                    if (!user) { setIsLoginModalOpen(true); return; }
                    setIsDrawerOpen(true);
                  }}
                  className="px-4 py-2 text-sm font-bold text-white bg-slate-700 rounded-md hover:bg-slate-800 transition-colors shadow-sm flex items-center gap-1.5"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M5 19a2 2 0 01-2-2V7a2 2 0 012-2h4l2 2h4a2 2 0 012 2v1M5 19h14a2 2 0 002-2v-5a2 2 0 00-2-2H9a2 2 0 00-2 2v5a2 2 0 01-2 2z" /></svg>
                  저장된 목록 보기
                </button>
              </div>

              {/* 저장 완료 토스트 */}
              {saveToast && (
                <div className="fixed bottom-6 right-6 z-50 bg-slate-800 text-white text-sm font-bold px-5 py-3 rounded-xl shadow-lg flex items-center gap-2 animate-in fade-in slide-in-from-bottom-2 duration-300">
                  <svg className="w-4 h-4 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg>
                  현재 설정이 저장되었습니다.
                </div>
              )}
            </div>

            {/* ══════════════════════════════════════════
                상단 옵션 바 (프리셋 + 톤앤매너 + 토글)
            ══════════════════════════════════════════ */}
            <h2 className="!text-sm font-bold !text-gray-700 mb-2">
              AI 기본 설정
            </h2>
            <div className="bg-white border border-gray-200 shadow-sm rounded-sm p-5 mb-6">



              {/* 프리셋 목록 */}
              {/* 프리셋 목록 */}
              <div className="mb-5">
                <label className="block !text-sm font-bold !text-gray-600 mb-1.5">
                  제품 프리셋 (최대 {MAX_PRODUCT_PRESETS}개)
                </label>
                <div className="flex flex-wrap items-center gap-3">
                  {presets.map((p) => {
                    const color = PRESET_COLORS[p.colorIdx];
                    return (
                      <div key={p.id} className="relative w-48 shrink-0">
                        <input
                          id={`preset-name-${p.id}`}
                          type="text"
                          value={p.name}
                          onChange={e => updatePreset(p.id, { name: e.target.value })}
                          disabled={isLoading}
                          placeholder="제품명 입력"
                          spellCheck={false}
                          autoCorrect="off"
                          autoCapitalize="off"
                          className={`w-full p-2.5 pr-8 h-[38px] rounded-sm border !text-sm !text-gray-900
                                     focus:outline-none focus:border-[#5244e8] focus:ring-1 focus:ring-[#5244e8]
                                     transition-all shadow-sm ${color.selectBg} ${color.border}`}
                        />
                        {presets.length > 1 && (
                          <button
                            id={`remove-preset-${p.id}`}
                            onClick={() => removePreset(p.id)}
                            disabled={isLoading}
                            className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center justify-center rounded-sm
                                       !text-gray-400 hover:text-red-500 transition-colors bg-transparent"
                            title="삭제"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                          </button>
                        )}
                      </div>
                    );
                  })}
                  
                  {/* 제품 추가 버튼 (인라인 배치) */}
                  {presets.length < MAX_PRODUCT_PRESETS && (
                    <button
                      id="add-preset-btn"
                      onClick={addPreset}
                      disabled={isLoading}
                      className="flex items-center justify-center gap-1.5 px-3 h-[38px] !text-xs font-bold border border-dashed
                                 rounded-sm transition-all shadow-sm shrink-0 border-gray-300 !text-gray-600 
                                 hover:border-[#5244e8] hover:!text-[#5244e8] hover:bg-blue-50 !bg-white"
                    >
                      <IconPlus />
                      제품 추가 ({presets.length}/{MAX_PRODUCT_PRESETS})
                    </button>
                  )}
                </div>
              </div>



              {/* 구분선 — 답변 톤앤매너 + 이모지 유무 */}
              <div className="border-t border-gray-100 pt-4">
                <div className="flex items-end gap-4">
                  {/* 톤앤매너 버튼 그룹 */}
                  <div className="flex-1">
                    <label className="block !text-sm font-bold !text-gray-600 mb-1.5">답변 톤앤매너</label>
                    <div className="flex w-full gap-2">
                      {TONE_OPTIONS.map(t => (
                        <button
                          key={t.id}
                          id={`tone-${t.id}`}
                          onClick={() => handleToneChange(t.id)}
                          disabled={isLoading}
                          className={`flex-1 !text-center py-2 h-[38px] rounded-sm !text-sm font-bold transition-all border
                            ${selectedTone === t.id
                              ? 'bg-[#5244e8] border-[#5244e8] !text-white shadow-sm'
                              : 'bg-white border-gray-300 !text-gray-500 hover:border-[#5244e8] hover:!text-[#5244e8]'
                            }`}
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* 구분 세로선 */}
                  <div className="w-px bg-gray-200" style={{ height: '55px' }} />

                  {/* 이모지 유/무 토글 */}
                  <div className="shrink-0">
                    <label className="block !text-sm font-bold !text-gray-600 mb-1.5">이모지 (유/무)</label>
                    <button
                      id="toggle-emoji-off"
                      onClick={handleEmojiToggle}
                      disabled={isLoading}
                      className={`w-[120px] !text-center h-[38px] rounded-sm !text-sm font-bold transition-all border
                        ${isEmojiOff
                          ? 'bg-red-50 border-red-400 !text-red-600 shadow-sm'
                          : 'bg-white border-gray-300 !text-gray-500 hover:border-red-400 hover:!text-red-500'
                        }`}
                    >
                      {isEmojiOff ? '🚫 이모지 없음' : '😊 이모지 허용'}
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* ══════════════════════════════════════════
                헤더 행 (입력 / AI 답글 라벨 + 버튼)
            ══════════════════════════════════════════ */}
            <div className="grid grid-cols-2 gap-6 mb-2 items-center">
              <div className="flex items-center justify-between">
                <h2 className="!text-sm font-bold !text-gray-700">
                  고객 리뷰 입력
                  <span className="ml-2 !text-xs font-normal !text-slate-400">
                    {cards.length}/{maxReviewCards}개
                  </span>
                  {isPaidUser && (
                    <span className="ml-2 !text-[11px] font-bold !text-[#4F46E5]">유료회원</span>
                  )}
                </h2>
              </div>
              <div className="flex items-center justify-between">
                <h2 className="!text-sm font-bold !text-gray-700">AI 생성 답글</h2>
              </div>
            </div>

            {/* ══════════════════════════════════════════
                행(Row) 단위 카드 쌍 — 높이 1:1 동기화
            ══════════════════════════════════════════ */}
            <div className="flex flex-col gap-3">
              {cards.map((card, idx) => {
                const color = getColor(card.presetId);
                const result = resultMap.get(card.id);
                const resultText = result?.text ?? '';
                const isError = resultText.startsWith('[오류]');
                const isProcessing = result?.status === 'processing';
                const isCopied = copiedId === card.id;
                const isRetrying = retryingIds.has(card.id);

                // select 배경 클래스 동적 결정
                const selectBgClass = color
                  ? `${color.selectBg} ${color.border}`
                  : 'bg-gray-50 border-gray-200';

                return (
                  // 각 행: 좌(입력)+중(컨트롤버튼)+우(결과)
                  <div
                    key={card.id}
                    className="grid items-stretch"
                    style={{ gridTemplateColumns: '1fr 1fr', gap: '0 12px' }}
                  >
                    {/* ── 좌측: 입력 카드 */}
                    <div className="bg-white border border-gray-200 rounded-sm shadow-sm p-3 flex flex-col">
                      {/* 카드 상단 */}
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <div className="flex items-center gap-2 flex-1">
                          <span className="!text-xs font-bold !text-[#5244e8] shrink-0">
                          #{idx + 1}
                        </span>

                        {/* 제품 선택 드롭다운 */}
                        <select
                          id={`card-preset-${card.id}`}
                          value={card.presetId ?? ''}
                          disabled={isLoading}
                          onChange={e =>
                            updateCard(card.id, {
                              presetId: e.target.value ? Number(e.target.value) : null,
                            })
                          }
                          className={`flex-1 h-[30px] px-2 rounded-sm border !text-xs !text-gray-700
                                     focus:outline-none focus:border-[#5244e8] transition-all ${selectBgClass}`}
                        >
                          <option value="">제품 선택</option>
                          {presets.map(p => (
                            <option key={p.id} value={p.id}>
                              {presetLabel(p)}
                            </option>
                          ))}
                        </select>

                        {/* 옵션 버튼 */}
                        <button
                          id={`photo-btn-${card.id}`}
                          onClick={() => updateCard(card.id, { isPhoto: !card.isPhoto })}
                          disabled={isLoading}
                          className={`px-2 py-1 h-[30px] rounded-sm border !text-xs transition-all shrink-0
                            ${card.isPhoto
                              ? 'border-[#5244e8] !text-[#5244e8] font-bold bg-blue-50'
                              : 'border-gray-200 !text-gray-400 font-normal bg-white hover:border-gray-400'
                            }`}
                        >
                          포토 리뷰
                        </button>
                        <button
                          id={`negative-btn-${card.id}`}
                          onClick={() => updateCard(card.id, { isNegative: !card.isNegative })}
                          disabled={isLoading}
                          className={`px-2 py-1 h-[30px] rounded-sm border !text-xs transition-all shrink-0
                            ${card.isNegative
                              ? 'border-red-400 !text-red-500 font-bold bg-red-50'
                              : 'border-gray-200 !text-gray-400 font-normal bg-white hover:border-gray-400'
                            }`}
                        >
                          악플 대응
                        </button>
                        </div>
                      </div>

                      {/* 리뷰 원문 Textarea */}
                      <textarea
                        id={`review-text-${card.id}`}
                        value={card.text}
                        onChange={e => updateCard(card.id, { text: e.target.value })}
                        disabled={isLoading}
                        placeholder="고객 리뷰 원문을 붙여넣어 주세요..."
                        rows={2}
                        maxLength={5000}
                        spellCheck={false}
                        autoCorrect="off"
                        autoCapitalize="off"
                        className="w-full flex-1 p-2.5 rounded-sm border border-gray-300
                                   focus:outline-none focus:border-[#5244e8] focus:ring-1 focus:ring-[#5244e8]
                                   !text-sm !text-gray-900 resize-none overflow-y-auto transition-all"
                        style={{ maxHeight: '80px' }}
                      />
                    </div>



                    {/* ── 우측: 결과 카드 */}
                    <div className={`bg-white rounded-sm shadow-sm p-4 flex flex-col border
                      ${isError ? 'border-red-300' : 'border-gray-200'}`}>
                      <div className="flex items-center justify-between mb-2.5 shrink-0">
                        <div className="flex items-center gap-2">
                          <span className="!text-xs font-bold !text-[#5244e8]">
                            답글 #{idx + 1}
                          </span>
                          {card.isPhoto && (
                            <span className="!text-[11px] px-2 py-0.5 rounded-full bg-blue-50 !text-blue-600
                                             font-bold border border-blue-100">포토 리뷰</span>
                          )}
                          {card.isNegative && (
                            <span className="!text-[11px] px-2 py-0.5 rounded-full bg-red-50 !text-red-500
                                             font-bold border border-red-100">악플 대응</span>
                          )}
                          {isError && (
                            <span className="!text-[11px] px-2 py-0.5 rounded-full bg-red-100 !text-red-600
                                             font-bold border border-red-200">생성 실패</span>
                          )}
                        </div>
                        {/* 복사 버튼 — 오류 상태이면 비활성 */}
                        <button
                          id={`copy-one-${card.id}`}
                          onClick={() => copyOne(resultText, card.id)}
                          disabled={!resultText || isError}
                          className={`px-3 py-1.5 !text-xs font-bold rounded-sm border transition-all
                            ${isCopied
                              ? 'bg-green-600 border-green-600 !text-white'
                              : resultText && !isError
                                ? 'bg-[#5244e8] border-[#5244e8] !text-white hover:bg-[#4336c9] hover:!text-white'
                                : 'bg-gray-100 border-gray-200 !text-gray-400 cursor-not-allowed'
                            }`}
                        >
                          {isCopied ? '복사됨!' : '복사'}
                        </button>
                      </div>

                      {/* 본문 — 오류/정상/미생성 분기 */}
                      {isError ? (
                        <div className="flex-1 flex flex-col gap-2">
                          <div className="bg-red-50 border border-red-200 rounded-sm px-3 py-2.5">
                            <p className="!text-xs font-bold !text-red-600 mb-1">답글 생성에 실패했습니다.</p>
                            <p className="!text-xs !text-red-400 leading-relaxed whitespace-pre-wrap break-all">
                              {resultText.replace(/^\[오류\]\s*답글 생성에 실패했습니다:\s*/, '')}
                            </p>
                          </div>
                          <button
                            id={`retry-btn-${card.id}`}
                            onClick={() => handleRetry(card.id)}
                            disabled={isRetrying || isLoading}
                            className={`w-full py-2 rounded-sm border !text-xs font-bold transition-all flex items-center justify-center gap-1.5
                              ${isRetrying
                                ? 'bg-gray-100 border-gray-200 !text-gray-400 cursor-not-allowed'
                                : 'bg-red-500 border-red-500 !text-white hover:bg-red-600 hover:border-red-600 hover:!text-white'
                              }`}
                          >
                            {isRetrying ? (
                              <>
                                <svg className="animate-spin h-3 w-3 !text-gray-400" viewBox="0 0 24 24" fill="none">
                                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
                                </svg>
                                재생성 중...
                              </>
                            ) : (
                              <>
                                <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24"
                                  fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                  <path d="M1 4v6h6"/><path d="M23 20v-6h-6"/>
                                  <path d="M20.49 9A9 9 0 0 0 5.64 5.64L1 10m22 4l-4.64 4.36A9 9 0 0 1 3.51 15"/>
                                </svg>
                                이 답글 다시 생성
                              </>
                            )}
                          </button>
                        </div>
                      ) : (
                        <p className="!text-sm !text-gray-700 leading-relaxed whitespace-pre-wrap flex-1 min-h-[40px]">
                          {isProcessing ? (
                            <span className="!text-[#5244e8] font-bold">서버에서 처리 상태를 확인하는 중입니다...</span>
                          ) : resultText ? resultText : (
                            <span className="!text-gray-300 italic">생성 버튼을 눌러 답글을 생성해 주세요.</span>
                          )}
                        </p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* ── 하단 컨트롤 영역 (2단 그리드) */}
            <div className="grid items-start mb-6 !mt-6" style={{ gridTemplateColumns: '1fr 1fr', gap: '0 12px' }}>
              {/* 좌측 하단: 리뷰 추가 / 삭제 버튼 */}
              <div className="flex gap-2">
                <button
                  id="add-card-btn"
                  onClick={() => addCards(1)}
                  disabled={cards.length >= maxReviewCards || isLoading}
                  className={`flex-1 py-3 rounded-sm border border-dashed !text-sm font-bold flex items-center justify-center gap-2 transition-all
                    ${cards.length >= maxReviewCards || isLoading
                      ? '!bg-gray-50 border-gray-200 !text-gray-300 cursor-not-allowed'
                      : '!bg-gray-100 border-gray-300 !text-gray-700 hover:border-[#5244e8] hover:!text-[#5244e8] hover:!bg-gray-200'
                    }`}
                >
                  <IconPlus />
                  리뷰추가
                </button>
                {isPaidUser && (
                  <button
                    id="add-five-cards-btn"
                    onClick={() => addCards(5)}
                    disabled={cards.length >= maxReviewCards || isLoading}
                    className={`flex-1 py-3 rounded-sm border border-dashed !text-sm font-bold flex items-center justify-center gap-2 transition-all
                      ${cards.length >= maxReviewCards || isLoading
                        ? '!bg-gray-50 border-gray-200 !text-gray-300 cursor-not-allowed'
                        : '!bg-indigo-50 border-indigo-200 !text-[#4F46E5] hover:border-[#4F46E5] hover:!bg-indigo-100'
                      }`}
                  >
                    <IconPlus />
                    리뷰추가 5ea
                  </button>
                )}
                {cards.length > 1 && (
                  <button
                    id="remove-last-card-btn"
                    onClick={removeLastCard}
                    disabled={isLoading}
                    className="flex-1 py-3 rounded-sm border border-dashed border-gray-300 !text-gray-700 !text-sm font-bold flex items-center justify-center gap-2 hover:border-red-400 hover:!text-red-500 hover:!bg-gray-200 transition-all !bg-gray-100 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <IconTrash />
                    리뷰 삭제
                  </button>
                )}
              </div>

              {/* 우측 하단: 전체 결과 복사 버튼 */}
              <div className="flex justify-end gap-2">
                {results.length > 0 ? (
                  <button
                    id="copy-all-btn"
                    onClick={copyAll}
                    className={`w-[calc(50%-4px)] py-3 !text-sm font-bold rounded-sm border transition-all flex items-center justify-center
                      ${allCopied
                        ? 'bg-green-600 border-green-600 !text-white hover:!text-white'
                        : 'bg-[#5244e8] border-[#5244e8] !text-white hover:bg-[#4336c9] hover:border-[#4336c9] hover:!text-white'
                      }`}
                  >
                    {allCopied ? '✓ 전체 복사 완료!' : '전체 결과 복사'}
                  </button>
                ) : (
                  <div className="w-[calc(50%-4px)]"></div>
                )}
              </div>
            </div>

            {generationProgress.total > 0 && (
              <div className="w-2/3 max-w-md mx-auto mb-4">
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[12px] font-bold text-slate-500">전체 진행 상황</span>
                  <span className="text-[12px] font-bold text-[#4F46E5]">
                    {generationProgress.completed}/{generationProgress.total}
                  </span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-slate-200">
                  <div
                    className="h-full bg-[#4F46E5] transition-[width] duration-300"
                    style={{
                      width: `${Math.min(
                        100,
                        (generationProgress.completed / generationProgress.total) * 100
                      )}%`,
                    }}
                  />
                </div>
              </div>
            )}

            {/* ── AI 생성 버튼 */}
            <div className="flex justify-center mb-8">
              <button
                id="generate-replies-btn"
                onClick={handleGenerate}
                disabled={isLoading}
                className={`w-2/3 max-w-md py-4 rounded-sm font-bold !text-white !text-base transition-all shadow-md
                            flex items-center justify-center gap-2
                  ${isLoading
                    ? 'bg-gray-400 cursor-not-allowed'
                    : isGenerated
                      ? '!bg-green-600 hover:!bg-green-700'
                      : 'bg-[#5244e8] hover:bg-[#4336c9]'
                  }`}
              >
                {isLoading ? (
                  <>
                    <svg className="animate-spin h-4 w-4 !text-white" viewBox="0 0 24 24" fill="none">
                      <circle className="opacity-25" cx="12" cy="12" r="10"
                        stroke="currentColor" strokeWidth="4" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
                    </svg>
                    AI 답글 생성 중... ({generationProgress.completed}/{generationProgress.total})
                  </>
                ) : isGenerated ? (
                  '답글 생성 완료'
                ) : (
                  `AI 답글 생성하기 (${validCardsCount}개)`
                )}
              </button>
            </div>

          </div>
        </main>
      </div>
      <SavedSearchesDrawer
        isOpen={isDrawerOpen}
        onClose={() => setIsDrawerOpen(false)}
        pageType="REVIEW_AI"
        onSelect={handleApplySavedSetting}
      />

      {/* ── 로그인 필요 모달 — 오버레이 클릭으로 닫히지 않음 / 나중에 보기 없음 */}
      {isLoginModalOpen && (
        <div className="fixed top-16 left-64 right-0 bottom-0 z-[9999] flex items-center justify-center">
          <div className="absolute inset-0 bg-black/50" />
          <div className="relative bg-white rounded-2xl shadow-2xl w-full max-w-sm mx-4 p-8 flex flex-col items-center">
            <div className="w-14 h-14 rounded-full bg-indigo-50 flex items-center justify-center mb-5">
              <svg xmlns="http://www.w3.org/2000/svg" className="w-7 h-7 !text-[#5244e8]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
              </svg>
            </div>
            <h2 className="text-xl font-black !text-gray-900 mb-3 text-center">로그인이 필요한 메뉴입니다</h2>
            <p className="text-sm !text-gray-500 text-center leading-relaxed mb-7">
              이 기능은 로그인 후 이용할 수 있습니다.<br />
              회원가입 후 매일 무료 검색 5회와<br />
              3,000 Point를 받을 수 있습니다.
            </p>
            <div className="flex flex-col w-full gap-3">
              <button
                onClick={() => router.push('/login?redirect=/review-ai')}
                className="w-full py-3 bg-[#5244e8] rounded-lg font-bold !text-white hover:bg-[#4336c9] transition-colors"
              >
                로그인하기
              </button>
              <button
                onClick={() => router.push('/signup')}
                className="w-full py-3 bg-white border-2 border-[#5244e8] rounded-lg font-bold !text-[#5244e8] hover:bg-indigo-50 transition-colors"
              >
                무료 회원가입
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export default function ReviewAiPage() {
  return (
    <Suspense fallback={<div className="min-h-screen flex items-center justify-center font-bold text-slate-500">데이터를 불러오는 중입니다...</div>}>
      <ReviewAiContent />
    </Suspense>
  );
}
