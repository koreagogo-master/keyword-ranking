import { NextRequest, NextResponse } from 'next/server';
import { DEDUCTIBLE_PAGE_TYPES } from '@/app/lib/points/deductionPolicy';
import { createPointSupabaseAdmin } from '@/app/lib/points/supabaseAdmin';
import { createClient } from '@/app/utils/supabase/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface DeductRequest {
  pageType?: unknown;
  itemCount?: unknown;
  description?: unknown;
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as DeductRequest;
    const pageType = typeof body.pageType === 'string' ? body.pageType.trim() : '';
    const itemCount = body.itemCount;
    const description =
      typeof body.description === 'string' ? body.description.trim().slice(0, 1_000) : '';

    if (!DEDUCTIBLE_PAGE_TYPES.has(pageType)) {
      return NextResponse.json(
        { success: false, error: 'invalid_page_type', deducted: 0 },
        { status: 400 }
      );
    }

    if (
      typeof itemCount !== 'number' ||
      !Number.isSafeInteger(itemCount) ||
      itemCount <= 0 ||
      itemCount > 10_000
    ) {
      return NextResponse.json(
        { success: false, error: 'invalid_item_count', deducted: 0 },
        { status: 400 }
      );
    }

    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json(
        { success: false, error: 'unauthorized', deducted: 0 },
        { status: 401 }
      );
    }

    const supabaseAdmin = createPointSupabaseAdmin();
    if (!supabaseAdmin) {
      return NextResponse.json(
        { success: false, error: 'point_service_not_configured', deducted: 0 },
        { status: 500 }
      );
    }

    const { data, error } = await supabaseAdmin.rpc('deduct_points_dynamic', {
      p_user_id: user.id,
      p_page_type: pageType,
      p_item_count: itemCount,
      p_description: description || null,
    });

    if (error || !data) {
      console.error('[points/deduct] RPC 오류 code:', error?.code ?? '-');
      return NextResponse.json(
        { success: false, error: 'point_deduction_failed', deducted: 0 },
        { status: 500 }
      );
    }

    return NextResponse.json(data);
  } catch (error) {
    console.error(
      '[points/deduct] 요청 처리 오류:',
      error instanceof Error ? error.name : 'unknown'
    );
    return NextResponse.json(
      { success: false, error: 'invalid_request', deducted: 0 },
      { status: 400 }
    );
  }
}
