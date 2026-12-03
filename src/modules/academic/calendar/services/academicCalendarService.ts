import { Op } from 'sequelize';
import { AcademicCalendarEvent, Semester } from '../../../../models/index.js';

export const ACADEMIC_WINDOW_TYPES = ['ADMISSION', 'REGISTRATION', 'ADD_DROP', 'FEE_PAYMENT', 'CLASSES', 'MID_EXAMS', 'FINAL_EXAMS', 'RESULT_DECLARATION'] as const;
export type AcademicWindowType = typeof ACADEMIC_WINDOW_TYPES[number];

export async function currentAcademicWindows(semesterId: number): Promise<Record<AcademicWindowType, { open: boolean; startsAt: Date | null; endsAt: Date | null }>> {
  const semester = await Semester.findByPk(semesterId);
  if (!semester) throw new Error('Semester not found');
  const now = new Date();
  const rows = await AcademicCalendarEvent.findAll({ where: { semesterId, windowType: { [Op.in]: [...ACADEMIC_WINDOW_TYPES] } }, order: [['startsAt', 'ASC']] });
  return Object.fromEntries(ACADEMIC_WINDOW_TYPES.map((type) => {
    const row = rows.find((candidate) => candidate.windowType === type && candidate.startsAt <= now && candidate.endsAt >= now) ?? rows.find((candidate) => candidate.windowType === type);
    return [type, { open: Boolean(row && row.startsAt <= now && row.endsAt >= now), startsAt: row?.startsAt ?? null, endsAt: row?.endsAt ?? null }];
  })) as Record<AcademicWindowType, { open: boolean; startsAt: Date | null; endsAt: Date | null }>;
}
