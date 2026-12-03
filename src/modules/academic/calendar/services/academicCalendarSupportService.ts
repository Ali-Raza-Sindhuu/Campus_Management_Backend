import { QueryTypes } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';

type Row = Record<string, unknown>;

const todayIso = () => new Date().toISOString().slice(0, 10);
const dayDiff = (date: string) => {
  const today = new Date(`${todayIso()}T00:00:00Z`).getTime();
  const target = new Date(`${date}T00:00:00Z`).getTime();
  return Math.round((target - today) / 86400000);
};

function statusFromDb(value: unknown): string {
  const status = String(value ?? '').toLowerCase();
  if (status === 'active') return 'in_progress';
  if (status === 'upcoming') return 'planned';
  if (status === 'grading') return 'grading';
  if (status === 'completed' || status === 'archived') return 'closed';
  return status;
}

function computedPhase(row: Row): string {
  const today = todayIso();
  const status = statusFromDb(row.status);
  if (status === 'closed') return 'closed';
  if (row.examination_end && today > String(row.examination_end)) return 'grading';
  if (row.examination_start && row.examination_end && today >= String(row.examination_start) && today <= String(row.examination_end)) return 'exams';
  if (row.start_date && row.end_date && today >= String(row.start_date) && today <= String(row.end_date)) return 'classes';
  if (row.registration_start && row.registration_end && today >= String(row.registration_start) && today <= String(row.registration_end)) return 'registration';
  if (row.end_date && today > String(row.end_date)) return 'completed';
  return 'before_registration';
}

export async function getCurrentTerm(): Promise<Record<string, unknown> | null> {
  const rows = await sequelize.query<Row>(
    `SELECT s.*, ay.name AS academic_year_name, ay.start_date AS year_start_date,
            ay.end_date AS year_end_date, ay.status AS year_status, ay.is_current AS year_is_current
     FROM semesters s
     JOIN academic_years ay ON ay.id = s.academic_year_id
     WHERE s.is_current = 1
     LIMIT 1`,
    { type: QueryTypes.SELECT },
  );
  if (!rows.length) return null;
  const term = rows[0];
  const today = todayIso();
  const start = String(term.start_date);
  const end = String(term.end_date);
  const elapsed = Math.max(0, dayDiff(start) * -1);
  const total = Math.max(1, Math.round((new Date(`${end}T00:00:00Z`).getTime() - new Date(`${start}T00:00:00Z`).getTime()) / 86400000) + 1);
  const progressPercent = Math.min(100, Math.max(0, Math.round((elapsed / total) * 100)));

  const importantDates = [
    { name: 'Registration opens', date: term.registration_start },
    { name: 'Registration closes', date: term.registration_end },
    { name: 'Classes start', date: term.start_date },
    { name: 'Add/drop ends', date: term.add_drop_end },
    { name: 'Withdrawal deadline', date: term.withdrawal_deadline },
    { name: 'Exams start', date: term.examination_start },
    { name: 'Exams end', date: term.examination_end },
    { name: 'Results published', date: term.result_publish_date },
  ].filter((item): item is { name: string; date: string } => typeof item.date === 'string')
    .filter((item) => item.date >= today)
    .sort((left, right) => left.date.localeCompare(right.date));

  return {
    term: {
      id: Number(term.id),
      academicYearId: Number(term.academic_year_id),
      academicYear: {
        id: Number(term.academic_year_id),
        name: term.academic_year_name,
        startDate: term.year_start_date,
        endDate: term.year_end_date,
        status: term.year_status,
        isCurrent: Boolean(term.year_is_current),
      },
      name: term.name,
      type: term.type,
      sequence: Number(term.sequence_number),
      startDate: term.start_date,
      endDate: term.end_date,
      status: statusFromDb(term.status),
      isCurrent: Boolean(term.is_current),
      registrationStart: term.registration_start,
      registrationEnd: term.registration_end,
      addDropEnd: term.add_drop_end,
      withdrawalDeadline: term.withdrawal_deadline,
      examStart: term.examination_start,
      examEnd: term.examination_end,
      resultPublishDate: term.result_publish_date,
      computedPhase: computedPhase(term),
    },
    progressPercent,
    nextImportantDate: importantDates[0] ? {
      name: importantDates[0].name,
      date: importantDates[0].date,
      daysRemaining: dayDiff(importantDates[0].date),
    } : null,
  };
}

export async function getTermCalendar(id: number): Promise<Row[] | null> {
  const rows = await sequelize.query<Row>(
    'SELECT * FROM semesters WHERE id = :id LIMIT 1',
    { replacements: { id }, type: QueryTypes.SELECT },
  );
  if (!rows.length) return null;
  const term = rows[0];
  const today = todayIso();
  const events = [
    { name: 'Registration opens', date: term.registration_start },
    { name: 'Registration closes', date: term.registration_end },
    { name: 'Classes start', date: term.start_date },
    { name: 'Add/drop ends', date: term.add_drop_end },
    { name: 'Withdrawal deadline', date: term.withdrawal_deadline },
    { name: 'Exams start', date: term.examination_start },
    { name: 'Exams end', date: term.examination_end },
    { name: 'Results published', date: term.result_publish_date },
  ].filter((item): item is { name: string; date: string } => typeof item.date === 'string')
    .sort((left, right) => left.date.localeCompare(right.date));

  let nextAssigned = false;
  return events.map((event) => {
    let state: 'done' | 'next' | 'upcoming';
    if (event.date < today) {
      state = 'done';
    } else if (event.date === today || (event.date > today && !nextAssigned)) {
      state = 'next';
      nextAssigned = true;
    } else {
      state = 'upcoming';
    }
    return {
      name: event.name,
      date: event.date,
      state,
      daysRemaining: dayDiff(event.date),
    };
  });
}

export async function getUpcomingCalendar(limit: number): Promise<Row[]> {
  const today = todayIso();
  const current = await sequelize.query<Row>(
    'SELECT * FROM semesters WHERE is_current = 1 LIMIT 1',
    { type: QueryTypes.SELECT },
  );
  const terms = [...current];
  if (current[0]) {
    const next = await sequelize.query<Row>(
      `SELECT s.* FROM semesters s
       JOIN academic_years ay ON ay.id = s.academic_year_id
       WHERE s.id <> :currentId
         AND s.registration_start IS NOT NULL
         AND s.registration_start >= :today
       ORDER BY s.registration_start, s.sequence_number
       LIMIT 1`,
      { replacements: { currentId: Number(current[0].id), today }, type: QueryTypes.SELECT },
    );
    terms.push(...next);
  }

  const entries: Row[] = [];
  for (const term of terms) {
    const candidates = [
      { name: 'Registration opens', date: term.registration_start },
      { name: 'Registration closes', date: term.registration_end },
      { name: 'Classes start', date: term.start_date },
      { name: 'Add/drop ends', date: term.add_drop_end },
      { name: 'Withdrawal deadline', date: term.withdrawal_deadline },
      { name: 'Exams start', date: term.examination_start },
      { name: 'Exams end', date: term.examination_end },
      { name: 'Results published', date: term.result_publish_date },
    ].filter((item): item is { name: string; date: string } => typeof item.date === 'string')
      .filter((item) => item.date >= today)
      .map((item) => ({ termId: Number(term.id), termName: term.name, name: item.name, date: item.date, daysRemaining: dayDiff(item.date) }));
    entries.push(...candidates);
  }
  return entries.sort((left, right) => String(left.date).localeCompare(String(right.date))).slice(0, limit);
}

export async function lookupTerms(params: {
  academicYearId?: number;
  status?: string;
}): Promise<Row[]> {
  const replacements: Record<string, unknown> = {};
  const conditions: string[] = [];
  if (params.academicYearId) { conditions.push('s.academic_year_id = :academicYearId'); replacements.academicYearId = params.academicYearId; }
  if (params.status) { conditions.push('s.status = :status'); replacements.status = params.status; }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await sequelize.query<Row>(
    `SELECT s.id, s.name, s.academic_year_id, s.status, s.is_current, s.start_date, s.end_date,
            ay.name AS academic_year_name
     FROM semesters s JOIN academic_years ay ON ay.id = s.academic_year_id
     ${where}
     ORDER BY s.is_current DESC, s.start_date ASC, s.sequence_number ASC`,
    { replacements, type: QueryTypes.SELECT },
  );
  return rows.map((row) => ({
    id: Number(row.id),
    label: String(row.name),
    academicYear: {
      id: Number(row.academic_year_id),
      name: row.academic_year_name,
    },
    status: statusFromDb(row.status),
    isCurrent: Boolean(row.is_current),
    startDate: row.start_date,
    endDate: row.end_date,
  }));
}
