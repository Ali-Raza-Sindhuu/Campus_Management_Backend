/**
 * Employee number templates (pure). Tokens: {YYYY} {YY} {CAT} {DEPT} {SEQ:n}. CAT is F (faculty), A (administrative), T (technical), S (support) or M (management).
 */
export type NumberScope = 'GLOBAL' | 'YEAR' | 'CATEGORY' | 'CATEGORY_YEAR';
export interface NumberContext { year: number; category: string; departmentCode: string | null }
const KNOWN = new Set(['YYYY', 'YY', 'CAT', 'DEPT']);
const clean = (value: string | null | undefined): string => (value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const CATEGORY_LETTER: Record<string, string> = { FACULTY: 'F', ADMINISTRATIVE: 'A', TECHNICAL: 'T', SUPPORT: 'S', MANAGEMENT: 'M' };

export function validateTemplate(template: string): string[] {
  const problems: string[] = []; const tokens = [...template.matchAll(/\{([A-Z]+)(?::(\d+))?\}/g)]; const sequences = tokens.filter((token) => token[1] === 'SEQ');
  if (sequences.length !== 1) problems.push('The template needs exactly one {SEQ:n} token');
  else { const width = Number(sequences[0][2] ?? 0); if (!width || width < 3 || width > 8) problems.push('{SEQ:n} needs a width between 3 and 8, for example {SEQ:4}'); }
  for (const token of tokens) if (token[1] !== 'SEQ' && !KNOWN.has(token[1])) problems.push(`Unknown token {${token[1]}}`);
  const literal = template.replace(/\{[A-Z]+(?::\d+)?\}/g, '');
  if (/[{}]/.test(literal)) problems.push('Unbalanced braces in the template');
  if (!/^[A-Za-z0-9\-_/.]*$/.test(literal)) problems.push('Only letters, digits and - _ / . are allowed outside tokens');
  if (!problems.length && template.length > 80) problems.push('Template is too long');
  return problems;
}
export function renderEmployeeNumber(template: string, context: NumberContext, sequence: number): string {
  const yy = String(context.year % 100).padStart(2, '0'); const values: Record<string, string> = { YYYY: String(context.year), YY: yy, CAT: CATEGORY_LETTER[context.category] ?? 'X', DEPT: clean(context.departmentCode) };
  return template.replace(/\{([A-Z]+)(?::(\d+))?\}/g, (_match, name: string, width: string | undefined) => (name === 'SEQ' ? String(sequence).padStart(Number(width ?? 4), '0') : values[name] ?? ''));
}
export function numberScopeKey(scope: NumberScope, context: NumberContext): string {
  switch (scope) { case 'GLOBAL': return 'GLOBAL'; case 'YEAR': return `Y${context.year}`; case 'CATEGORY': return `C${context.category}`; case 'CATEGORY_YEAR': return `C${context.category}-Y${context.year}`; }
}
