/**
 * Student number templates (pure). Tokens: {YYYY} {YY} {SEASON} {SESSION} {PROGRAM} {DEPT} {DEGREE} {TYPE} {SEQ:n}
 * {SESSION} is the season initial plus the two-digit year, for example F26. Values are sanitised to upper-case
 * letters and digits so the generated number is safe for barcodes, e-mail local parts and file names.
 */
export type SequenceScope = 'GLOBAL' | 'YEAR' | 'SESSION' | 'PROGRAM_SESSION' | 'PROGRAM_YEAR' | 'BATCH' | 'INTAKE_YEAR';
export interface StudentIdContext { year: number; season: 'FALL' | 'SPRING' | 'SUMMER' | 'WINTER' | 'OTHER'; sessionId: number; programId: number; programCode: string; departmentCode: string | null; degreeAbbreviation: string | null; applicantType: string; batchCode?: string | null; intakeCode?: string | null }

const KNOWN_TOKENS = new Set(['YYYY', 'YY', 'SEASON', 'SESSION', 'PROGRAM', 'DEPT', 'DEGREE', 'TYPE', 'BATCH', 'INTAKE']);
const clean = (value: string | null | undefined): string => (value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const seasonLetter = (season: StudentIdContext['season']): string => ({ FALL: 'F', SPRING: 'S', SUMMER: 'U', WINTER: 'W', OTHER: 'X' })[season];

export function validateTemplate(template: string): string[] {
  const problems: string[] = [];
  const tokens = [...template.matchAll(/\{([A-Z]+)(?::(\d+))?\}/g)];
  const sequences = tokens.filter((token) => token[1] === 'SEQ');
  if (sequences.length !== 1) problems.push('The template needs exactly one {SEQ:n} token');
  else { const width = Number(sequences[0][2] ?? 0); if (!width || width < 1 || width > 8) problems.push('{SEQ:n} needs a width between 1 and 8, for example {SEQ:4}'); }
  for (const token of tokens) if (token[1] !== 'SEQ' && !KNOWN_TOKENS.has(token[1])) problems.push(`Unknown token {${token[1]}}`);
  const literal = template.replace(/\{[A-Z]+(?::\d+)?\}/g, '');
  if (/[{}]/.test(literal)) problems.push('Unbalanced braces in the template');
  if (!/^[A-Za-z0-9\-_/.]*$/.test(literal)) problems.push('Only letters, digits and - _ / . are allowed outside tokens');
  if (!problems.length && template.length > 80) problems.push('Template is too long');
  return problems;
}

export function renderStudentNumber(template: string, context: StudentIdContext, sequence: number): string {
  const yy = String(context.year % 100).padStart(2, '0');
  const values: Record<string, string> = { YYYY: String(context.year), YY: yy, SEASON: seasonLetter(context.season), SESSION: `${seasonLetter(context.season)}${yy}`, PROGRAM: clean(context.programCode), DEPT: clean(context.departmentCode), DEGREE: clean(context.degreeAbbreviation), TYPE: ({ DOMESTIC: 'D', OVERSEAS_PAKISTANI: 'O', INTERNATIONAL: 'I' } as Record<string, string>)[context.applicantType] ?? 'X', BATCH: clean(context.batchCode), INTAKE: clean(context.intakeCode) };
  return template.replace(/\{([A-Z]+)(?::(\d+))?\}/g, (_match, name: string, width: string | undefined) => (name === 'SEQ' ? String(sequence).padStart(Number(width ?? 4), '0') : values[name] ?? ''));
}

export function sequenceScopeKey(scope: SequenceScope, context: StudentIdContext): string {
  switch (scope) {
    case 'GLOBAL': return 'GLOBAL';
    case 'YEAR': return `Y${context.year}`;
    case 'SESSION': return `S${context.sessionId}`;
    case 'PROGRAM_SESSION': return `P${context.programId}-S${context.sessionId}`;
    case 'PROGRAM_YEAR': return `P${context.programId}-Y${context.year}`;
    case 'BATCH': return `B${clean(context.batchCode) || context.programId}`;
    case 'INTAKE_YEAR': return `I${clean(context.intakeCode) || context.sessionId}-Y${context.year}`;
  }
}
