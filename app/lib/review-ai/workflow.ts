export const MAX_PRODUCT_PRESETS = 15;
export const FREE_REVIEW_LIMIT = 10;
export const PAID_REVIEW_LIMIT = 30;
export const REVIEW_BATCH_SIZE = 5;

export type ReviewGenerationStatus =
  | 'succeeded'
  | 'failed'
  | 'processing'
  | 'point_insufficient';

export interface ReviewGenerationResult {
  id: number;
  text: string;
  status: ReviewGenerationStatus;
  requestId: string;
  refunded?: boolean;
  required?: number;
}

export function isPaidMemberGrade(grade: unknown): boolean {
  if (typeof grade !== 'string') return false;
  const normalizedGrade = grade.trim().toLowerCase();
  return normalizedGrade !== '' && normalizedGrade !== 'free';
}

export function resolveReviewLimit(grade: unknown): number {
  return isPaidMemberGrade(grade) ? PAID_REVIEW_LIMIT : FREE_REVIEW_LIMIT;
}

export function chunkReviewItems<T>(items: readonly T[], size = REVIEW_BATCH_SIZE): T[][] {
  if (!Number.isInteger(size) || size <= 0) throw new Error('묶음 크기는 1 이상이어야 합니다.');

  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

export function resolveAddCount(currentCount: number, requestedCount: number, limit: number): number {
  if (!Number.isInteger(currentCount) || !Number.isInteger(requestedCount) || !Number.isInteger(limit)) {
    return 0;
  }
  if (requestedCount <= 0 || currentCount >= limit) return 0;
  return Math.min(requestedCount, limit - currentCount);
}

export function mergeReviewResults<T extends { id: number }>(
  current: readonly T[],
  incoming: readonly T[]
): T[] {
  const merged = new Map(current.map(item => [item.id, item]));
  for (const item of incoming) merged.set(item.id, item);
  return [...merged.values()];
}

export function hasPointInsufficientResult(
  results: readonly Pick<ReviewGenerationResult, 'status'>[]
): boolean {
  return results.some(result => result.status === 'point_insufficient');
}
