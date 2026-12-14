import { z } from 'zod';
import { AppError } from '../errors/AppError.js';

const invalid = (path, message) => new AppError(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path, message }]);

/**
 * Parses list query params per docs/03 §2: page, pageSize (≤100), search, sort (`name` / `-name`), filter[x].
 * `sorts` maps allowed sort keys to SQL expressions; `filters` maps filter names to zod schemas.
 * Accepts both `filter[status]=x` (flat keys, Express 5 default parser) and nested `filter.status`.
 */
export function parseListQuery(query, { sorts, defaultSort, filters = {} }) {
  const base = z.object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
    search: z.string().trim().max(100).optional().transform((value) => value || undefined),
    sort: z.string().trim().max(40).optional(),
  }).parse({ page: query.page, pageSize: query.pageSize, search: query.search, sort: query.sort });

  const sort = base.sort || defaultSort;
  const key = sort.replace(/^-/, '');
  if (!sorts[key]) throw invalid('sort', `Sort by one of: ${Object.keys(sorts).join(', ')}`);

  const values = {};
  for (const [name, schema] of Object.entries(filters)) {
    const raw = query[`filter[${name}]`] ?? query.filter?.[name];
    if (raw === undefined || raw === '') continue;
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw invalid(`filter.${name}`, parsed.error.issues[0]?.message ?? 'Invalid filter');
    values[name] = parsed.data;
  }

  return { ...base, sort, orderBy: `${sorts[key]} ${sort.startsWith('-') ? 'DESC' : 'ASC'}`, filters: values, limit: base.pageSize, offset: (base.page - 1) * base.pageSize };
}
