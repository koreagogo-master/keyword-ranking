export interface PointToolCatalogEntry {
  pageType: string;
  name: string;
  href: string;
  unit: string;
}

/**
 * 포인트 단가는 DB(point_policies)에서 읽습니다.
 * 이 목록은 화면에 노출할 도구의 이름·경로·이용 단위만 관리합니다.
 */
export const POINT_TOOL_CATALOG: PointToolCatalogEntry[] = [
  { pageType: 'AI_BLOG', name: 'Dual AI 포스팅', href: '/ai-blog', unit: '1회' },
  { pageType: 'AI_PRESS', name: 'AI 언론 보도자료', href: '/ai-press', unit: '1회' },
  { pageType: 'REVIEW_AI', name: '리뷰 답글 AI', href: '/review-ai', unit: '리뷰 1건' },
  { pageType: 'POST_XRAY', name: '포스팅 X-Ray', href: '/post-xray', unit: '1회' },
  { pageType: 'AI_INSIGHT', name: 'AI 포스팅 인사이트', href: '/ai-insight', unit: '1회' },
  { pageType: 'ANALYSIS', name: '키워드 정밀 분석', href: '/analysis', unit: '1회' },
  { pageType: 'SEARCH_STRUCTURE', name: '검색결과 구성 분석', href: '/search-structure', unit: '1회' },
  { pageType: 'RELATED', name: '연관 키워드 조회', href: '/related-fast', unit: '1회' },
  { pageType: 'BLOG', name: '블로그 순위 확인', href: '/blog-rank-b', unit: '1회' },
  { pageType: 'INDEX_CHECK', name: '블로그 노출 진단', href: '/index-check', unit: '1회' },
  { pageType: 'JISIKIN', name: '지식인 순위 확인', href: '/kin-rank', unit: '1회' },
  { pageType: 'TOTAL', name: '통검 노출/순위 확인', href: '/blog-rank', unit: '1회' },
  { pageType: 'KEYWORD_VOLUME', name: '키워드별 조회수', href: '/keyword-volume', unit: '키워드 1개' },
  { pageType: 'KEYWORD_GENERATOR', name: '키워드 생성기', href: '/keyword-generator', unit: '1회' },
  { pageType: 'PLACE_RANK', name: '플레이스 순위 조회', href: '/place-rank', unit: '1회' },
  { pageType: 'SHOPPING', name: '쇼핑 키워드 인사이트', href: '/shopping-insight', unit: '1회' },
  { pageType: 'SEO_TITLE', name: '쇼핑 상품명 최적화', href: '/seo-title', unit: '1회' },
  { pageType: 'SEO_CHECK', name: '내 상품명 진단', href: '/seo-check', unit: '1회' },
  { pageType: 'SHOPPING_RANK', name: '상품 노출 순위 분석', href: '/shopping-rank', unit: '1회' },
  { pageType: 'POSTCODE_BULK', name: '우편번호 대량 변환기', href: '/postcode-bulk', unit: '1건' },
  { pageType: 'GOOGLE', name: '구글 키워드 분석', href: '/google-analysis', unit: '1회' },
  { pageType: 'YOUTUBE', name: '유튜브 트렌드', href: '/youtube-trend', unit: '1회' },
];
