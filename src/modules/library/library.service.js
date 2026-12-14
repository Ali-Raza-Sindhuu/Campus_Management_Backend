import { select, selectOne } from '../../shared/db/query.js';

export async function searchCatalogue({ search, type, page, pageSize }) {
  const conditions = ['i.is_public = 1'];
  if (type) conditions.push('i.item_type = :type');
  if (search) conditions.push('(i.title LIKE :like OR i.authors LIKE :like OR i.subjects LIKE :like OR i.isbn = :search)');
  const where = conditions.join(' AND ');
  const params = { type, search, like: `%${search ?? ''}%`, pageSize, offset: (page - 1) * pageSize };
  const rows = await select(`SELECT i.id, i.item_type, i.isbn, i.title, i.authors, i.publisher, i.edition, i.year, i.subjects, i.call_number, i.language,
      COUNT(c.id) AS total_copies, SUM(c.status = 'available') AS available_copies
    FROM library_items i LEFT JOIN library_copies c ON c.item_id = i.id AND c.status <> 'withdrawn'
    WHERE ${where} GROUP BY i.id ORDER BY i.title LIMIT :pageSize OFFSET :offset`, params, ['totalCopies', 'availableCopies']);
  const total = await selectOne(`SELECT COUNT(*) AS count FROM library_items i WHERE ${where}`, params, ['count']);
  return { rows: rows.map(({ id, ...row }) => ({ ...row, availableCopies: row.availableCopies ?? 0 })), count: total.count };
}
