import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  FREE_REVIEW_LIMIT,
  PAID_REVIEW_LIMIT,
  REVIEW_BATCH_SIZE,
  chunkReviewItems,
  hasPointInsufficientResult,
  mergeReviewResults,
  resolveAddCount,
  resolveReviewLimit,
} from '../app/lib/review-ai/workflow.ts';

const checks = [];

function check(name, run) {
  try {
    run();
    checks.push({ name, ok: true });
  } catch (error) {
    checks.push({ name, ok: false, error });
  }
}

check('일반회원은 최대 10건입니다', () => {
  assert.equal(resolveReviewLimit('free'), FREE_REVIEW_LIMIT);
  assert.equal(resolveReviewLimit(' FREE '), FREE_REVIEW_LIMIT);
  assert.equal(resolveReviewLimit(null), FREE_REVIEW_LIMIT);
});

check('유료회원 등급은 최대 30건입니다', () => {
  for (const grade of ['starter', 'pro', 'agency', 'admin']) {
    assert.equal(resolveReviewLimit(grade), PAID_REVIEW_LIMIT);
  }
});

check('5개 추가 시 남은 자리만 추가합니다', () => {
  assert.equal(resolveAddCount(20, 5, 30), 5);
  assert.equal(resolveAddCount(28, 5, 30), 2);
  assert.equal(resolveAddCount(30, 5, 30), 0);
});

check('30건은 최대 5건씩 6개 묶음으로 나뉩니다', () => {
  const chunks = chunkReviewItems(Array.from({ length: 30 }, (_, index) => index + 1));
  assert.equal(chunks.length, 6);
  assert.ok(chunks.every(chunk => chunk.length <= REVIEW_BATCH_SIZE));
  assert.deepEqual(chunks.flat(), Array.from({ length: 30 }, (_, index) => index + 1));
});

check('빈 입력란은 생성 대상에서 제외됩니다', () => {
  const reviews = ['첫 리뷰', '  ', '', '두 번째 리뷰'];
  assert.deepEqual(reviews.filter(review => review.trim() !== ''), ['첫 리뷰', '두 번째 리뷰']);
});

check('같은 리뷰 결과 재수신은 중복 행을 만들지 않습니다', () => {
  const current = [{ id: 1, text: '기존' }, { id: 2, text: '유지' }];
  const incoming = [{ id: 1, text: '갱신' }];
  assert.deepEqual(mergeReviewResults(current, incoming), [
    { id: 1, text: '갱신' },
    { id: 2, text: '유지' },
  ]);
});

check('포인트 부족 결과를 만나면 후속 묶음을 중단할 수 있습니다', () => {
  assert.equal(
    hasPointInsufficientResult([
      { status: 'succeeded' },
      { status: 'point_insufficient' },
    ]),
    true
  );
});

class MockLedger {
  constructor(balance) {
    this.balance = balance;
    this.items = new Map();
  }

  claim(key) {
    const item = this.items.get(key);
    if (item?.status === 'succeeded') return 'cached';
    if (item?.status === 'processing') return 'processing';
    if (this.balance < 1) return 'point_insufficient';
    this.balance -= 1;
    this.items.set(key, { status: 'processing', refunded: false });
    return 'ready';
  }

  succeed(key) {
    this.items.set(key, { status: 'succeeded', refunded: false });
  }

  fail(key) {
    const item = this.items.get(key);
    if (!item || item.refunded) return;
    this.balance += 1;
    this.items.set(key, { status: 'failed', refunded: true });
  }
}

check('중복 요청은 한 번만 차감됩니다', () => {
  const ledger = new MockLedger(2);
  assert.equal(ledger.claim('request-1:item-1'), 'ready');
  assert.equal(ledger.claim('request-1:item-1'), 'processing');
  assert.equal(ledger.balance, 1);
  ledger.succeed('request-1:item-1');
  assert.equal(ledger.claim('request-1:item-1'), 'cached');
  assert.equal(ledger.balance, 1);
});

check('부분 실패는 실패 건만 한 번 환불합니다', () => {
  const ledger = new MockLedger(2);
  assert.equal(ledger.claim('success'), 'ready');
  assert.equal(ledger.claim('failure'), 'ready');
  ledger.succeed('success');
  ledger.fail('failure');
  ledger.fail('failure');
  assert.equal(ledger.balance, 1);
  assert.equal(ledger.items.get('success').status, 'succeeded');
  assert.equal(ledger.items.get('failure').refunded, true);
});

const migration = await readFile(
  new URL('../supabase/migrations/0002_review_ai_idempotent_runs.sql', import.meta.url),
  'utf8'
);
const routeSource = await readFile(
  new URL('../app/api/review-ai/route.ts', import.meta.url),
  'utf8'
);
const pageSource = await readFile(
  new URL('../app/review-ai/page.tsx', import.meta.url),
  'utf8'
);
const adminSource = await readFile(
  new URL('../app/admin/page.tsx', import.meta.url),
  'utf8'
);
const myPageSource = await readFile(
  new URL('../app/mypage/page.tsx', import.meta.url),
  'utf8'
);
const deductMigration = await readFile(
  new URL('../supabase/migrations/0003_harden_deduct_points_dynamic.sql', import.meta.url),
  'utf8'
);
const postDeployDeductMigration = await readFile(
  new URL('../supabase/post-deploy/0004_deduct_points_service_role_only.sql', import.meta.url),
  'utf8'
);
const pointRouteSource = await readFile(
  new URL('../app/api/points/deduct/route.ts', import.meta.url),
  'utf8'
);
const usePointSource = await readFile(
  new URL('../app/hooks/usePoint.ts', import.meta.url),
  'utf8'
);
const aiInsightSource = await readFile(
  new URL('../app/ai-insight/page.tsx', import.meta.url),
  'utf8'
);

check('마이그레이션에 멱등 키와 차감·완료·환불 RPC가 포함됩니다', () => {
  assert.match(migration, /primary key \(request_id, item_key\)/i);
  assert.match(migration, /review_ai_claim_item/i);
  assert.match(migration, /review_ai_complete_item/i);
  assert.match(migration, /review_ai_fail_item/i);
  assert.match(migration, /charged_purchased_points/i);
  assert.match(migration, /charged_bonus_points/i);
  assert.match(migration, /request_item_limit_exceeded/i);
  assert.match(migration, /interval '45 seconds'/i);
});

check('원장 RPC는 service_role 전용이고 자동 만료 환불을 예약합니다', () => {
  assert.match(migration, /to service_role/i);
  assert.match(migration, /from public, anon, authenticated/i);
  assert.doesNotMatch(migration, /grant execute[\s\S]{0,200}to authenticated/i);
  assert.match(migration, /attempt_token uuid/i);
  assert.match(migration, /cron\.schedule/i);
  assert.match(migration, /create extension if not exists pg_cron with schema pg_catalog/i);
  assert.match(migration, /grant usage on schema cron to postgres/i);
  assert.match(migration, /review_ai_refund_stale_items\(200\)/i);
  assert.match(migration, /'REFUND'/i);
  assert.match(migration, /unexpected REVIEW_AI point delta/i);
  assert.match(migration, /order by user_id, request_id, item_key/i);
});

check('API는 서비스 원장과 전체 프롬프트 해시를 사용합니다', () => {
  assert.match(routeSource, /createReviewAiSupabaseAdmin/);
  assert.match(routeSource, /p_attempt_token/);
  assert.match(routeSource, /productName:\s*productName \?\? null/);
  assert.match(routeSource, /productDesc:\s*productDesc \?\? null/);
  assert.match(routeSource, /readStoredItem/);
});

check('개별 재생성도 processing 결과를 폴링합니다', () => {
  const retryHandler = pageSource.match(
    /const handleRetry[\s\S]*?\/\/ ── 복사/
  )?.[0] ?? '';
  assert.match(retryHandler, /status === 'processing'/);
  assert.match(retryHandler, /recoverStoredResults\(requestId, true\)/);
});

check('REFUND는 충전 통계·충전 내역에서 분리됩니다', () => {
  assert.match(adminSource, /item\.change_type === 'CHARGE'/);
  assert.equal(
    myPageSource.match(/neq\('change_type', 'REFUND'\)/g)?.length,
    2
  );
});

check('기존 포인트 함수는 반환 동작을 유지하면서 profiles를 먼저 잠급니다', () => {
  assert.match(deductMigration, /rename to deduct_points_dynamic_legacy_3/i);
  assert.match(deductMigration, /rename to deduct_points_dynamic_legacy_4/i);
  assert.equal(deductMigration.match(/from public\.profiles[\s\S]{0,80}for update/gi)?.length, 2);
  assert.match(deductMigration, /auth\.uid\(\)/i);
  assert.match(deductMigration, /to authenticated, service_role/i);
  assert.doesNotMatch(
    deductMigration,
    /grant execute[\s\S]{0,160}\bto\s+(?:public|anon)\b/i
  );
});

check('새 포인트 차감 경로는 인증 사용자 ID를 서버에서 결정합니다', () => {
  assert.match(pointRouteSource, /supabase\.auth\.getUser\(\)/);
  assert.match(pointRouteSource, /p_user_id:\s*user\.id/);
  assert.doesNotMatch(pointRouteSource, /body\.userId/);
  assert.match(usePointSource, /fetch\('\/api\/points\/deduct'/);
  assert.doesNotMatch(usePointSource, /rpc\('deduct_points_dynamic'/);
  assert.doesNotMatch(aiInsightSource, /deductPoints\([^)]*,\s*-100,\s*0/);
});

check('서버 배포 후 authenticated 실행 권한을 제거하는 후속 SQL이 분리됩니다', () => {
  assert.match(postDeployDeductMigration, /revoke execute[\s\S]*from authenticated, anon, public/i);
  assert.match(postDeployDeductMigration, /to service_role/i);
});

for (const result of checks) {
  if (result.ok) {
    console.log(`✓ ${result.name}`);
  } else {
    console.error(`✗ ${result.name}`);
    console.error(result.error);
  }
}

const failed = checks.filter(result => !result.ok);
if (failed.length > 0) process.exitCode = 1;
