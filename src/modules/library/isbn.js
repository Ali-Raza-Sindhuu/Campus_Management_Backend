import { fail, notFound } from '../teaching/shared.js';

/** LB9 — a title filled from Open Library, a free public catalogue. Only the ISBN leaves the university; the librarian checks the fields before saving. */
const SOURCE = 'https://openlibrary.org/api/books?format=json&jscmd=data&bibkeys=ISBN:';

export function isIsbn(value) {
  if (/^\d{13}$/.test(value)) return [...value].reduce((sum, digit, index) => sum + Number(digit) * (index % 2 ? 3 : 1), 0) % 10 === 0;
  return /^\d{9}[\dX]$/.test(value) && [...value].reduce((sum, digit, index) => sum + (digit === 'X' ? 10 : Number(digit)) * (10 - index), 0) % 11 === 0;
}

const names = (list, max) => (Array.isArray(list) ? list : []).map((row) => String(row?.name ?? '').trim()).filter(Boolean).slice(0, max);
const cut = (text, max) => (text ? text.slice(0, max) : undefined);
/** The outside record as fields of our form. Without an author it is no book: such records are often advertisements. */
export function bookFrom(record) {
  const authors = names(record?.authors, 6); const title = String(record?.title ?? '').trim();
  if (!title || !authors.length) return null;
  const subjects = names(record.subjects, 40).filter((name) => /^[A-Z][\w ,.&'()+#-]{2,50}$/.test(name)).slice(0, 5);
  return {
    title: cut(record.subtitle ? `${title}: ${record.subtitle}` : title, 300), authors: cut(authors.join(', '), 300), publisher: cut(names(record.publishers, 1)[0], 190),
    year: Number(String(record.publish_date ?? '').match(/\b(1[5-9]|20)\d\d\b/)?.[0]) || undefined, subjects: cut(subjects.join('; '), 300) || undefined, callNumber: cut(record.classifications?.dewey_decimal_class?.[0]?.replace('/', ''), 60),
  };
}

export async function lookupIsbn(isbn) {
  if (!isIsbn(isbn)) throw fail(422, 'ISBN_WRONG', 'This is not a correct ISBN. Check the digits.');
  let answer;
  try {
    const response = await fetch(`${SOURCE}${isbn}`, { signal: AbortSignal.timeout(8000), headers: { Accept: 'application/json', 'User-Agent': 'library-catalogue/1.0' } });
    if (!response.ok) throw new Error(String(response.status));
    answer = await response.json();
  } catch { throw fail(503, 'LOOKUP_DOWN', 'The book service does not answer. Fill the form by hand.'); }
  const book = bookFrom(answer?.[`ISBN:${isbn}`]);
  if (!book) throw notFound('Book');
  return book;
}
