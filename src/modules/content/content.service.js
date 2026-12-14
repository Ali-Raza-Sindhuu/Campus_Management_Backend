import { json, select, selectOne } from '../../shared/db/query.js';

const POST_LIST_COLUMNS = `slug, post_type, title, excerpt, cover_image_url, event_starts_at, event_ends_at, venue_text, published_at`;
const PUBLISHED = `status = 'published' AND audience = 'public' AND published_at <= NOW()`;

/** type: news | event | notice; scope (events only): upcoming | past */
export async function listPosts({ type, scope, page, pageSize }) {
  const conditions = [PUBLISHED];
  if (type) conditions.push('post_type = :type');
  if (type === 'event' && scope === 'upcoming') conditions.push('COALESCE(event_ends_at, event_starts_at) >= NOW()');
  if (type === 'event' && scope === 'past') conditions.push('COALESCE(event_ends_at, event_starts_at) < NOW()');
  const where = conditions.join(' AND ');
  const order = type === 'event' ? (scope === 'past' ? 'event_starts_at DESC' : 'event_starts_at ASC') : 'published_at DESC';
  const offset = (page - 1) * pageSize;
  const rows = await select(`SELECT ${POST_LIST_COLUMNS} FROM posts WHERE ${where} ORDER BY ${order} LIMIT :pageSize OFFSET :offset`, { type, pageSize, offset });
  const total = await selectOne(`SELECT COUNT(*) AS count FROM posts WHERE ${where}`, { type }, ['count']);
  return { rows, count: total.count };
}

export async function getPost(slug) {
  const post = await selectOne(`SELECT ${POST_LIST_COLUMNS}, body_html FROM posts WHERE slug = :slug AND ${PUBLISHED}`, { slug });
  if (!post) return null;
  const related = await select(`SELECT ${POST_LIST_COLUMNS} FROM posts WHERE post_type = :type AND slug <> :slug AND ${PUBLISHED}
    ORDER BY published_at DESC LIMIT 3`, { type: post.postType, slug });
  return { ...post, related };
}

export async function getPage(slug) {
  const page = await selectOne(`SELECT slug, title, subtitle, hero_image_url, sections, seo_title, seo_description, published_at
    FROM cms_pages WHERE slug = :slug AND status = 'published'`, { slug });
  return page ? { ...page, sections: json(page.sections, []) } : null;
}

export async function listFaqs() {
  return select('SELECT category, question, answer FROM faqs WHERE is_public = 1 ORDER BY sort_order');
}

export async function listLeadership() {
  return select('SELECT name, title, message, photo_url FROM leadership_profiles ORDER BY sort_order');
}

export async function listBanners(placement) {
  return select(`SELECT eyebrow, title, subtitle, cta_label, cta_url, secondary_cta_label, secondary_cta_url, image_url FROM banners
    WHERE placement = :placement AND (starts_at IS NULL OR starts_at <= NOW()) AND (ends_at IS NULL OR ends_at >= NOW())
    ORDER BY sort_order LIMIT 5`, { placement });
}

export async function listTestimonials() {
  return select('SELECT name, program_label, quote, photo_url FROM testimonials WHERE is_public = 1 ORDER BY sort_order');
}
