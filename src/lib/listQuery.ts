import type { Request } from 'express';
import { z } from 'zod';

export const listBooleanFilter = z.preprocess(
  (value) => value === 'true' ? true : value === 'false' ? false : value,
  z.boolean(),
);

const querySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(200).optional(),
  sort: z.string().trim().min(1).max(100).optional(),
  filters: z.unknown().optional(),
}).passthrough();

const filterValueSchema = z.union([
  z.record(z.string(), z.unknown()),
  z.string().transform((value, context) => {
    try {
      const parsed: unknown = JSON.parse(value);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        context.addIssue({ code: 'custom', message: 'filters must be a JSON object' });
        return z.NEVER;
      }
      return parsed as Record<string, unknown>;
    } catch {
      context.addIssue({ code: 'custom', message: 'filters must be valid JSON' });
      return z.NEVER;
    }
  }),
]);

export type ListQuery = {
  page: number;
  pageSize: number;
  offset: number;
  q: string;
  order: Array<[string, 'ASC' | 'DESC']>;
  filters: Record<string, unknown>;
};

export function parseListQuery<T extends z.ZodRawShape>(
  request: Pick<Request, 'query'>,
  options: {
    sortFields: readonly string[];
    defaultSort: readonly [string, 'ASC' | 'DESC'][];
    filters: z.ZodObject<T>;
  },
): ListQuery & { filters: z.infer<z.ZodObject<T>> } {
  const parsed = querySchema.parse(request.query);
  const rawFilters = filterValueSchema.parse(parsed.filters ?? {});
  const filterShape = Object.keys(options.filters.shape);
  const directFilters = Object.fromEntries(
    filterShape
      .filter((key) => parsed[key] !== undefined)
      .map((key) => [key, parsed[key]]),
  );
  const filters = options.filters.parse({ ...directFilters, ...rawFilters });
  const [sortField = options.defaultSort[0]?.[0], direction = 'ASC'] = parsed.sort
    ? parsed.sort.startsWith('-')
      ? [parsed.sort.slice(1), 'DESC']
      : parsed.sort.split(':')
    : [];
  const sortDirection = z.enum(['ASC', 'DESC']).parse(direction.toUpperCase());
  z.string().refine((value) => options.sortFields.includes(value), {
    message: `sort must be one of: ${options.sortFields.join(', ')}`,
  }).parse(sortField);

  return {
    page: parsed.page,
    pageSize: parsed.pageSize,
    offset: (parsed.page - 1) * parsed.pageSize,
    q: parsed.q ?? '',
    order: parsed.sort ? [[sortField, sortDirection]] : [...options.defaultSort],
    filters,
  };
}

export const listMeta = (query: Pick<ListQuery, 'page' | 'pageSize'>, total: number) => ({
  page: query.page,
  pageSize: query.pageSize,
  total,
});
