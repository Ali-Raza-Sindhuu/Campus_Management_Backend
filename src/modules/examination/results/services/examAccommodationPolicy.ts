export interface ExamAccommodationRow extends Record<string, unknown> {
  studentUserId: number;
  accommodationType: string;
  details: string | null;
}

export function groupExamAccommodationFlags(
  rows: ExamAccommodationRow[],
): Map<number, Array<{ type: string; details: string | null }>> {
  const result = new Map<number, Array<{ type: string; details: string | null }>>();
  for (const row of rows) {
    const flags = result.get(row.studentUserId) ?? [];
    flags.push({ type: row.accommodationType, details: row.details });
    result.set(row.studentUserId, flags);
  }
  return result;
}
