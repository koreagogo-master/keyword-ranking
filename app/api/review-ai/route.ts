import Anthropic from '@anthropic-ai/sdk';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import {
  REVIEW_BATCH_SIZE,
  type ReviewGenerationResult,
  resolveReviewLimit,
} from '@/app/lib/review-ai/workflow';
import { createReviewAiSupabaseAdmin } from '@/app/lib/review-ai/supabaseAdmin';
import { createClient } from '@/app/utils/supabase/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// ── 요청 타입
interface ReviewItem {
  id: number;
  text: string;
  isPhoto: boolean;
  isNegative: boolean;
  presetName?: string;    // 선택된 제품명 (없으면 undefined)
  presetDesc?: string;    // 선택된 핵심 장점
}

interface RequestBody {
  requestId: string;
  totalCount: number;
  productName?: string;  // 공통 제품명 (프리셋 미선택 시 fallback)
  productDesc?: string;  // 핵심 장점
  tone: string;          // 톤앤매너 id
  isEmojiOff?: boolean;  // 이모지 사용 금지 여부
  reviews: ReviewItem[];
}

interface ClaimResult {
  ok: boolean;
  state?: 'ready' | 'cached' | 'processing';
  code?: string;
  resultText?: string;
  attemptToken?: string;
  required?: number;
  refunded?: boolean;
}

interface CompleteResult {
  ok: boolean;
  state?: 'succeeded' | 'cached';
  code?: string;
  resultText?: string;
}

interface FailResult {
  ok: boolean;
  state?: 'failed' | 'succeeded';
  code?: string;
  resultText?: string;
  refunded?: boolean;
}

interface StoredItem {
  input_hash: string;
  status: 'pending' | 'processing' | 'succeeded' | 'failed';
  result_text: string | null;
  error_code: string | null;
  refunded: boolean;
  attempt_token: string | null;
}

const REQUEST_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_REVIEW_TEXT_LENGTH = 5_000;
const MAX_PRESET_NAME_LENGTH = 500;
const MAX_PRESET_DESC_LENGTH = 2_000;
const ANTHROPIC_TIMEOUT_MS = 30_000;

// ── 톤앤매너 → 한국어 설명 매핑
const TONE_LABELS: Record<string, string> = {
  'friendly-repurchase': '친절하게 공감하면서 재구매를 자연스럽게 유도하는 말투',
  friendly:              '친절하고 공감하는 따뜻한 말투',
  expert:                '전문적이고 신뢰감 있는 말투',
  apologize:             '진심으로 사과하고 문제를 해결하려는 말투',
  repurchase:            '재구매를 자연스럽게 유도하는 말투',
};

// ── Claude 단건 호출 함수
async function generateReply(
  client: Anthropic,
  { productName, productDesc, tone, isEmojiOff, review }: {
    productName?: string;
    productDesc?: string;
    tone: string;
    isEmojiOff?: boolean;
    review: ReviewItem;
  }
): Promise<string> {
  const tonLabel = TONE_LABELS[tone] ?? '친절하고 공감하는 따뜻한 말투';

  const userPrompt = [
    `[제품명]: ${review.presetName || productName || '해당 제품'}`,
    `[핵심 장점]: ${review.presetDesc || productDesc || '없음'}`,
    `[톤앤매너]: ${tonLabel}`,
    isEmojiOff ? '[이모지 규칙]: 이모지(이모티콘)를 절대 사용하지 마세요.' : '',
    review.isPhoto ? '[특이사항]: 사진을 첨부해준 포토 리뷰입니다. 사진 촬영에 대한 감사 표현을 자연스럽게 포함해 주세요.' : '',
    review.isNegative ? '[특이사항]: 3점 이하 부정적 리뷰입니다. 고객의 불만을 진심으로 수용하고 개선 의지를 보여주세요.' : '',
    '',
    `[고객 리뷰 원문]:`,
    review.text.trim() || '(리뷰 내용 없음)',
  ].filter(Boolean).join('\n');

  const body = {
    model: 'claude-sonnet-5-5',
    max_tokens: 512,
    thinking: { type: 'between_tools' },
    output_config: { effort: 'low' },
    system:
      '너는 10년 차 베테랑 쇼핑몰 CS 매니저야. ' +
      '제공된 [제품명, 핵심 장점, 톤앤매너]를 바탕으로, 고객의 리뷰에 대한 맞춤형 답글을 한국어로 작성해. ' +
      '절대 로봇이나 번역기처럼 말하지 말고, 사람처럼 자연스럽고 정중하게 작성해. ' +
      '답변이 한 흐름이면 한 문단으로 작성하고, 감사·공감·안내처럼 내용이 자연스럽게 나뉠 때만 2~3개 문단으로 구분해. ' +
      '문단 사이는 빈 줄 한 번으로 구분하되 문장마다 줄바꿈하거나 짧은 문단을 불필요하게 반복하지 마. ' +
      '불필요한 인사말 없이 "답글 내용"만 출력해.',
    messages: [{ role: 'user', content: userPrompt }],
  };

  const message = await client.post<Anthropic.Message>('/v1/messages', { body });

  // 텍스트 블록만 추출 — 없거나 빈 문자열이면 실패로 처리
  const textBlock = message.content.find(b => b.type === 'text');
  const text =
    textBlock?.type === 'text'
      ? textBlock.text
          .replace(/\r\n?/g, '\n')
          .replace(/[ \t]+\n/g, '\n')
          .replace(/\n{3,}/g, '\n\n')
          .trim()
      : '';
  if (!text) throw new Error('Claude 응답에서 텍스트를 추출하지 못했습니다.');
  return text;
}

function badRequest(error: string, code: string) {
  return NextResponse.json({ error, code }, { status: 400 });
}

function hashReviewInput(
  review: ReviewItem,
  productName: string | undefined,
  productDesc: string | undefined,
  tone: string,
  isEmojiOff: boolean | undefined
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        promptVersion: 1,
        productName: productName ?? null,
        productDesc: productDesc ?? null,
        review: {
          id: review.id,
          text: review.text,
          isPhoto: review.isPhoto,
          isNegative: review.isNegative,
          presetName: review.presetName ?? null,
          presetDesc: review.presetDesc ?? null,
        },
        tone,
        isEmojiOff: Boolean(isEmojiOff),
      })
    )
    .digest('hex');
}

async function failAndRefund(
  supabase: SupabaseClient,
  userId: string,
  requestId: string,
  itemKey: string,
  attemptToken: string,
  errorCode: string
): Promise<FailResult> {
  const { data, error } = await supabase.rpc('review_ai_fail_item', {
    p_user_id: userId,
    p_request_id: requestId,
    p_item_key: itemKey,
    p_attempt_token: attemptToken,
    p_error_code: errorCode,
  });

  if (error || !data) {
    console.error('[review-ai] 실패 건 환불 처리 오류 code:', error?.code ?? '-');
    return { ok: false, code: 'refund_error' };
  }
  return data as FailResult;
}

async function readStoredItem(
  supabase: SupabaseClient,
  userId: string,
  requestId: string,
  itemKey: string
): Promise<StoredItem | null> {
  const { data, error } = await supabase
    .from('review_ai_request_items')
    .select('input_hash, status, result_text, error_code, refunded, attempt_token')
    .eq('user_id', userId)
    .eq('request_id', requestId)
    .eq('item_key', itemKey)
    .maybeSingle();

  if (error) {
    console.error('[review-ai] 저장 상태 확인 실패 code:', error.code);
    return null;
  }
  return data as StoredItem | null;
}

function storedItemResult(
  id: number,
  requestId: string,
  item: StoredItem
): ReviewGenerationResult {
  if (item.status === 'succeeded' && item.result_text) {
    return { id, requestId, status: 'succeeded', text: item.result_text };
  }
  if (item.status === 'failed') {
    if (item.error_code === 'point_insufficient') {
      return {
        id,
        requestId,
        status: 'point_insufficient',
        text: '',
        required: 0,
      };
    }
    return {
      id,
      requestId,
      status: 'failed',
      refunded: item.refunded,
      text: item.refunded
        ? '[오류] 답글 생성에 실패하여 차감된 포인트를 반환했습니다.'
        : '[오류] 답글 생성에 실패했습니다. 포인트 반환 상태를 확인해 주세요.',
    };
  }
  return { id, requestId, status: 'processing', text: '' };
}

async function reconcileFailedAttempt(
  supabase: SupabaseClient,
  userId: string,
  reviewId: number,
  requestId: string,
  itemKey: string,
  attemptToken: string,
  errorCode: string
): Promise<ReviewGenerationResult> {
  const failed = await failAndRefund(
    supabase,
    userId,
    requestId,
    itemKey,
    attemptToken,
    errorCode
  );
  if (failed.state === 'succeeded' && failed.resultText) {
    return {
      id: reviewId,
      requestId,
      status: 'succeeded',
      text: failed.resultText,
    };
  }

  const stored = await readStoredItem(supabase, userId, requestId, itemKey);
  if (stored) return storedItemResult(reviewId, requestId, stored);

  return {
    id: reviewId,
    requestId,
    status: 'failed',
    refunded: failed.refunded,
    text: failed.refunded
      ? '[오류] 답글 생성에 실패하여 차감된 포인트를 반환했습니다.'
      : '[오류] 답글 생성에 실패했습니다. 포인트 반환 상태를 확인해 주세요.',
  };
}

async function processReview(
  supabase: SupabaseClient,
  client: Anthropic,
  request: {
    userId: string;
    requestId: string;
    totalCount: number;
    productName?: string;
    productDesc?: string;
    tone: string;
    isEmojiOff?: boolean;
    review: ReviewItem;
  }
): Promise<ReviewGenerationResult> {
  const {
    userId,
    requestId,
    totalCount,
    productName,
    productDesc,
    tone,
    isEmojiOff,
    review,
  } = request;
  const itemKey = String(review.id);
  const inputHash = hashReviewInput(review, productName, productDesc, tone, isEmojiOff);

  const { data: claimData, error: claimError } = await supabase.rpc('review_ai_claim_item', {
    p_user_id: userId,
    p_request_id: requestId,
    p_item_key: itemKey,
    p_input_hash: inputHash,
    p_total_items: totalCount,
    p_description: `리뷰 답글 생성 (${itemKey})`,
  });

  if (claimError || !claimData) {
    console.error('[review-ai] 건별 차감 준비 실패 code:', claimError?.code ?? '-');
    const stored = await readStoredItem(supabase, userId, requestId, itemKey);
    if (stored?.input_hash === inputHash) {
      return storedItemResult(review.id, requestId, stored);
    }
    return {
      id: review.id,
      requestId,
      status: 'failed',
      text: '[오류] 답글 생성 준비에 실패했습니다. 잠시 후 다시 시도해 주세요.',
    };
  }

  const claim = claimData as ClaimResult;
  if (!claim.ok) {
    if (claim.code === 'point_insufficient') {
      return {
        id: review.id,
        requestId,
        status: 'point_insufficient',
        text: '',
        required: claim.required,
      };
    }

    return {
      id: review.id,
      requestId,
      status: 'failed',
      text: `[오류] 답글 생성 준비에 실패했습니다. (${claim.code ?? 'billing_error'})`,
    };
  }

  if (claim.state === 'cached' && claim.resultText) {
    return {
      id: review.id,
      requestId,
      status: 'succeeded',
      text: claim.resultText,
    };
  }

  if (claim.state === 'processing') {
    return {
      id: review.id,
      requestId,
      status: 'processing',
      text: '',
    };
  }

  let attemptToken = claim.attemptToken;
  if (!attemptToken || !REQUEST_ID_PATTERN.test(attemptToken)) {
    const stored = await readStoredItem(supabase, userId, requestId, itemKey);
    if (
      stored?.status === 'processing' &&
      stored.input_hash === inputHash &&
      stored.attempt_token &&
      REQUEST_ID_PATTERN.test(stored.attempt_token)
    ) {
      attemptToken = stored.attempt_token;
    } else {
      return {
        id: review.id,
        requestId,
        status: 'processing',
        text: '',
      };
    }
  }

  try {
    const text = await generateReply(client, {
      productName,
      productDesc,
      tone,
      isEmojiOff,
      review,
    });

    const { data: completedData, error: completeError } = await supabase.rpc(
      'review_ai_complete_item',
      {
        p_user_id: userId,
        p_request_id: requestId,
        p_item_key: itemKey,
        p_attempt_token: attemptToken,
        p_result_text: text,
      }
    );

    const completed = completedData as CompleteResult | null;
    if (completeError || !completed?.ok) {
      console.error('[review-ai] 결과 저장 실패 code:', completeError?.code ?? completed?.code ?? '-');
      const stored = await readStoredItem(supabase, userId, requestId, itemKey);
      if (stored?.status === 'succeeded' && stored.result_text) {
        return {
          id: review.id,
          requestId,
          status: 'succeeded',
          text: stored.result_text,
        };
      }
      return reconcileFailedAttempt(
        supabase,
        userId,
        review.id,
        requestId,
        itemKey,
        attemptToken,
        'result_store_failed'
      );
    }

    return {
      id: review.id,
      requestId,
      status: 'succeeded',
      text: completed.resultText ?? text,
    };
  } catch (error) {
    console.error(
      '[review-ai] Claude 생성 실패:',
      error instanceof Error ? error.name : 'unknown'
    );
    return reconcileFailedAttempt(
      supabase,
      userId,
      review.id,
      requestId,
      itemKey,
      attemptToken,
      'generation_failed'
    );
  }
}

// ── 저장된 요청 결과 조회 및 만료 건 환불
export async function GET(req: NextRequest) {
  const requestId = req.nextUrl.searchParams.get('requestId') ?? '';
  if (!REQUEST_ID_PATTERN.test(requestId)) {
    return badRequest('요청 ID가 올바르지 않습니다.', 'invalid_request_id');
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: '인증되지 않은 사용자입니다.' }, { status: 401 });
  }

  const supabaseAdmin = createReviewAiSupabaseAdmin();
  if (!supabaseAdmin) {
    return NextResponse.json(
      { error: '리뷰 AI 원장 연결이 설정되지 않았습니다.', code: 'ledger_not_configured' },
      { status: 500 }
    );
  }

  // pg_cron이 기본 복구를 담당하고, 상태 조회 시에도 만료 원장을 한 번 더 정리합니다.
  await supabaseAdmin.rpc('review_ai_refund_stale_items', { p_limit: 200 });

  const { data, error } = await supabaseAdmin
    .from('review_ai_request_items')
    .select('item_key, status, result_text, error_code, refunded')
    .eq('request_id', requestId)
    .eq('user_id', user.id)
    .order('created_at', { ascending: true });

  if (error) {
    return NextResponse.json(
      { error: '저장된 생성 결과를 불러오지 못했습니다.', code: 'result_read_failed' },
      { status: 500 }
    );
  }

  const results = (data ?? []).reduce<ReviewGenerationResult[]>((items, item) => {
      const id = Number(item.item_key);
      if (!Number.isSafeInteger(id)) return items;

      if (item.status === 'succeeded') {
        items.push({
          id,
          requestId,
          status: 'succeeded' as const,
          text: item.result_text ?? '',
        });
      } else if (item.status === 'failed') {
        if (item.error_code === 'point_insufficient') {
          items.push({
            id,
            requestId,
            status: 'point_insufficient' as const,
            text: '',
            required: 0,
          });
          return items;
        }
        items.push({
          id,
          requestId,
          status: 'failed' as const,
          refunded: Boolean(item.refunded),
          text:
            item.error_code === 'generation_timeout'
              ? '[오류] 생성 시간이 초과되어 포인트를 반환했습니다.'
              : '[오류] 답글 생성에 실패하여 포인트를 반환했습니다.',
        });
      } else {
        items.push({
          id,
          requestId,
          status: 'processing' as const,
          text: '',
        });
      }
      return items;
    }, []);

  return NextResponse.json({ requestId, results });
}

// ── 최대 5건 생성
export async function POST(req: NextRequest) {
  try {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      return NextResponse.json(
        { error: 'ANTHROPIC_API_KEY가 설정되지 않았습니다.', code: 'ai_not_configured' },
        { status: 500 }
      );
    }

    const body = (await req.json()) as Partial<RequestBody>;
    const { requestId, totalCount, productName, productDesc, tone, isEmojiOff, reviews } = body;

    if (!requestId || !REQUEST_ID_PATTERN.test(requestId)) {
      return badRequest('요청 ID가 올바르지 않습니다.', 'invalid_request_id');
    }
    if (!Number.isInteger(totalCount) || !totalCount || totalCount < 1 || totalCount > 30) {
      return badRequest('전체 리뷰 수가 올바르지 않습니다.', 'invalid_total_count');
    }
    if (!Array.isArray(reviews) || reviews.length === 0 || reviews.length > REVIEW_BATCH_SIZE) {
      return badRequest(
        `리뷰는 한 번에 1~${REVIEW_BATCH_SIZE}개까지 처리할 수 있습니다.`,
        'invalid_batch_size'
      );
    }
    if (typeof tone !== 'string' || !Object.hasOwn(TONE_LABELS, tone)) {
      return badRequest('답변 톤앤매너가 올바르지 않습니다.', 'invalid_tone');
    }
    if (
      (productName !== undefined &&
        (typeof productName !== 'string' || productName.length > MAX_PRESET_NAME_LENGTH)) ||
      (productDesc !== undefined &&
        (typeof productDesc !== 'string' || productDesc.length > MAX_PRESET_DESC_LENGTH))
    ) {
      return badRequest('공통 제품 정보 형식이 올바르지 않습니다.', 'invalid_product');
    }

    if (
      reviews.some(
        review =>
          !review ||
          typeof review.id !== 'number' ||
          !Number.isSafeInteger(review.id) ||
          typeof review.text !== 'string' ||
          review.text.length > MAX_REVIEW_TEXT_LENGTH ||
          typeof review.isPhoto !== 'boolean' ||
          typeof review.isNegative !== 'boolean' ||
          (review.presetName !== undefined &&
            (typeof review.presetName !== 'string' ||
              review.presetName.length > MAX_PRESET_NAME_LENGTH)) ||
          (review.presetDesc !== undefined &&
            (typeof review.presetDesc !== 'string' ||
              review.presetDesc.length > MAX_PRESET_DESC_LENGTH))
      )
    ) {
      return badRequest('리뷰 데이터 형식이 올바르지 않습니다.', 'invalid_review');
    }

    const validReviews = reviews.filter(review => review.text.trim() !== '');
    if (validReviews.length === 0) {
      return badRequest('리뷰 데이터가 없습니다.', 'empty_reviews');
    }
    if (validReviews.length > totalCount) {
      return badRequest('전체 리뷰 수보다 많은 항목이 전달되었습니다.', 'invalid_total_count');
    }
    if (new Set(validReviews.map(review => review.id)).size !== validReviews.length) {
      return badRequest('중복된 리뷰 식별자가 있습니다.', 'duplicate_review_id');
    }

    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: '인증되지 않은 사용자입니다.' }, { status: 401 });
    }

    const supabaseAdmin = createReviewAiSupabaseAdmin();
    if (!supabaseAdmin) {
      return NextResponse.json(
        { error: '리뷰 AI 원장 연결이 설정되지 않았습니다.', code: 'ledger_not_configured' },
        { status: 500 }
      );
    }

    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('grade')
      .eq('id', user.id)
      .single();

    if (profileError || !profile) {
      return NextResponse.json(
        { error: '회원 등급을 확인하지 못했습니다.', code: 'profile_read_failed' },
        { status: 500 }
      );
    }

    const memberLimit = resolveReviewLimit(profile.grade);
    if (totalCount > memberLimit) {
      return NextResponse.json(
        {
          error: `현재 회원 등급은 리뷰를 최대 ${memberLimit}개까지 생성할 수 있습니다.`,
          code: 'review_limit_exceeded',
          memberLimit,
        },
        { status: 403 }
      );
    }

    const client = new Anthropic({
      apiKey,
      timeout: ANTHROPIC_TIMEOUT_MS,
      // 긴 자동 재시도 대신 실패 건을 즉시 환불하고 관리자가 개별 재생성합니다.
      maxRetries: 0,
    });

    const { error: sweepError } = await supabaseAdmin.rpc('review_ai_refund_stale_items', {
      p_limit: 50,
    });
    if (sweepError) {
      console.error('[review-ai] 만료 원장 정리 실패 code:', sweepError.code);
    }

    const results = await Promise.all(
      validReviews.map(review =>
        processReview(supabaseAdmin, client, {
          userId: user.id,
          requestId,
          totalCount,
          productName,
          productDesc,
          tone,
          isEmojiOff,
          review,
        })
      )
    );

    return NextResponse.json({
      requestId,
      memberLimit,
      results,
      pointInsufficient: results.some(result => result.status === 'point_insufficient'),
    });
  } catch (error) {
    console.error('[review-ai API 오류]', error instanceof Error ? error.name : 'unknown');
    return NextResponse.json(
      { error: '답글 생성 중 서버 오류가 발생했습니다.', code: 'server_error' },
      { status: 500 }
    );
  }
}
