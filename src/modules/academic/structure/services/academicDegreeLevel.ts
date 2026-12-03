const degreeTypeByLevel: Record<string, string> = {
  BS: 'BS4',
  ADP: 'ADP',
  MS: 'MS',
  MPHIL: 'MPHIL',
  PHD: 'PHD',
  MPhil: 'MPHIL',
  PhD: 'PHD',
};

export function degreeTypeCodeForLevel(code: string): string | null {
  return degreeTypeByLevel[code] ?? null;
}
