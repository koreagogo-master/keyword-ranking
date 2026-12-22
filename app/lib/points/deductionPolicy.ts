export const POINT_PAGE_TYPE_BY_PATH: Record<string, string> = {
  '/analysis': 'ANALYSIS',
  '/search-structure': 'SEARCH_STRUCTURE',
  '/related-fast': 'RELATED',
  '/blog-rank-b': 'BLOG',
  '/index-check': 'INDEX_CHECK',
  '/kin-rank': 'JISIKIN',
  '/blog-rank': 'TOTAL',
  '/google-analysis': 'GOOGLE',
  '/youtube-trend': 'YOUTUBE',
  '/shopping-insight': 'SHOPPING',
  '/shopping-rank': 'SHOPPING_RANK',
  '/seo-title': 'SEO_TITLE',
  '/seo-check': 'SEO_CHECK',
  '/ai-blog': 'AI_BLOG',
  '/ai-press': 'AI_PRESS',
  '/review-ai': 'REVIEW_AI',
  '/keyword-volume': 'KEYWORD_VOLUME',
  '/place-rank': 'PLACE_RANK',
  '/post-xray': 'POST_XRAY',
  '/ai-insight': 'AI_INSIGHT',
};

export const DEDUCTIBLE_PAGE_TYPES = new Set(Object.values(POINT_PAGE_TYPE_BY_PATH));

export const PAID_ONLY_PAGE_TYPES = new Set([
  'AI_BLOG',
  'AI_PRESS',
  'POST_XRAY',
  'AI_INSIGHT',
]);
