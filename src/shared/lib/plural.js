/** "1 invoice", "3 invoices" — messages never say "invoice(s)". */
export const plural = (count, one, many = `${one}s`) => `${Number(count) || 0} ${Number(count) === 1 ? one : many}`;
