import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { withTransaction } from '../../../../lib/concurrency.js';
import { publicAdmissionApplyTarget } from './publicAdmissionApplyTarget.js';

// The publishing tables predate typed models, so this service keeps their SQL boundary explicit.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const problem = (message: string, status = 400, errors: unknown[] = []): Error & { status: number; errors: unknown[] } => Object.assign(new Error(message), { status, errors });
const read = async <T extends Row>(sql: string, replacements: Record<string, unknown> = {}, transaction?: Transaction): Promise<T[]> => sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT, transaction });
const nowClose = async (transaction?: Transaction): Promise<void> => { await sequelize.query(`UPDATE academic_program_offerings SET status = 'CLOSED', updated_at = NOW() WHERE status = 'PUBLISHED' AND (application_close_date < CURRENT_DATE() OR COALESCE((SELECT SUM(pas.available_seats) FROM program_admission_sessions pas WHERE pas.program_id = academic_program_offerings.program_id AND pas.admission_session_id = COALESCE(academic_program_offerings.admission_session_id, (SELECT MIN(cycle.id) FROM admission_sessions cycle WHERE cycle.intake_semester_id = academic_program_offerings.intake_semester_id HAVING COUNT(*) = 1))),0) = 0)`, { type: QueryTypes.UPDATE, transaction }); };

export async function listOfferings(filters: { status?: string; programId?: number; intakeSemesterId?: number }): Promise<Row[]> { await nowClose(); return read<Row>('SELECT * FROM academic_program_offerings WHERE (:status IS NULL OR status = :status) AND (:programId IS NULL OR program_id = :programId) AND (:intakeSemesterId IS NULL OR intake_semester_id = :intakeSemesterId) ORDER BY id DESC', { status: filters.status ?? null, programId: filters.programId ?? null, intakeSemesterId: filters.intakeSemesterId ?? null }); }
export async function getOffering(id: number): Promise<Row> { await nowClose(); const row = (await read<Row>('SELECT * FROM academic_program_offerings WHERE id = :id', { id }))[0]; if (!row) throw problem('Program offering not found', 404); return row; }
export async function saveOffering(input: Row, actorId: number, id?: number): Promise<Row> { return withTransaction(async (transaction) => { if (id) { const current = (await read<Row>('SELECT * FROM academic_program_offerings WHERE id = :id FOR UPDATE', { id }, transaction))[0]; if (!current) throw problem('Program offering not found', 404); if (current.status !== 'DRAFT') throw problem('Only draft offerings can be edited', 409); await sequelize.query('UPDATE academic_program_offerings SET program_id = COALESCE(:programId, program_id), intake_semester_id = COALESCE(:intakeSemesterId, intake_semester_id), seats = COALESCE(:seats, seats), application_open_date = COALESCE(:applicationOpenDate, application_open_date), application_close_date = COALESCE(:applicationCloseDate, application_close_date), fee_amount = :feeAmount, mode = COALESCE(:mode, mode), eligibility_text = :eligibilityText, updated_at = NOW() WHERE id = :id', { replacements: { id, ...input }, type: QueryTypes.UPDATE, transaction }); return (await read<Row>('SELECT * FROM academic_program_offerings WHERE id = :id', { id }, transaction))[0]; } const existing = await read<Row>('SELECT id FROM academic_program_offerings WHERE program_id = :programId AND intake_semester_id = :intakeSemesterId', input, transaction); if (existing.length) throw problem('An offering already exists for this program and intake term', 409); const result = await sequelize.query('INSERT INTO academic_program_offerings (program_id, intake_semester_id, seats, application_open_date, application_close_date, fee_amount, mode, eligibility_text, status, created_at, updated_at) VALUES (:programId, :intakeSemesterId, :seats, :applicationOpenDate, :applicationCloseDate, :feeAmount, :mode, :eligibilityText, \'DRAFT\', NOW(), NOW())', { replacements: { ...input, actorId }, type: QueryTypes.INSERT, transaction }); return (await read<Row>('SELECT * FROM academic_program_offerings WHERE id = :id', { id: result[0] }, transaction))[0]; }); }
export async function transitionOffering(id: number, next: string, actorId: number): Promise<Row> { return withTransaction(async (transaction) => { const item = (await read<Row>('SELECT * FROM academic_program_offerings WHERE id = :id FOR UPDATE', { id }, transaction))[0]; if (!item) throw problem('Program offering not found', 404); if (next !== 'ARCHIVED' && !({ DRAFT: ['ACADEMIC_REVIEW'], ACADEMIC_REVIEW: ['MARKETING_REVIEW'], MARKETING_REVIEW: ['PUBLISHED'], PUBLISHED: ['CLOSED'] } as Record<string, string[]>)[item.status]?.includes(next)) throw problem(`Invalid offering transition from ${item.status} to ${next}`, 409); if (next === 'PUBLISHED') { const program = (await read<Row>('SELECT is_active FROM programs WHERE id = :programId', { programId: item.program_id }, transaction))[0]; const curriculum = await read<Row>("SELECT cv.id FROM curricula c JOIN curriculum_versions cv ON cv.curriculum_id = c.id WHERE c.program_id = :programId AND c.is_active = 1 AND cv.status IN ('APPROVED','PUBLISHED') LIMIT 1", { programId: item.program_id }, transaction); const page = await read<Row>("SELECT id FROM academic_catalog_pages WHERE target_type = 'PROGRAM' AND target_id = :programId AND status = 'PUBLISHED'", { programId: item.program_id }, transaction); const guardErrors = [
      ...(!program?.is_active ? [{ field: 'program', message: 'The program must be active.' }] : []),
      ...(!curriculum.length ? [{ field: 'curriculum', message: 'An approved active curriculum is required.' }] : []),
      ...(!page.length ? [{ field: 'catalogPage', message: 'A published program catalog page is required.' }] : []),
      ...(Number(item.seats) <= 0 ? [{ field: 'seats', message: 'The offering must have available seats.' }] : []),
      ...(new Date(item.application_close_date) < new Date() ? [{ field: 'applicationCloseDate', message: 'The application close date must be in the future.' }] : []),
    ]; if (guardErrors.length) throw problem('Program offering cannot be published until all guard conditions pass', 409, guardErrors); }
    await sequelize.query('UPDATE academic_program_offerings SET status = :next, updated_at = NOW() WHERE id = :id', { replacements: { id, next }, type: QueryTypes.UPDATE, transaction }); await sequelize.query('INSERT INTO academic_publishing_events (entity_type, entity_id, from_status, to_status, actor_id, note, created_at) VALUES (\'PROGRAM_OFFERING\', :id, :fromStatus, :next, :actorId, NULL, NOW())', { replacements: { id, fromStatus: item.status, next, actorId }, type: QueryTypes.INSERT, transaction }); return (await read<Row>('SELECT * FROM academic_program_offerings WHERE id = :id', { id }, transaction))[0]; }); }
export async function catalogEvents(entityId: number): Promise<Row[]> { return read<Row>('SELECT from_status, to_status, note, created_at FROM academic_publishing_events WHERE entity_type = \'PROGRAM_OFFERING\' AND entity_id = :entityId ORDER BY created_at DESC', { entityId }); }
export async function publicPrograms(query: { search?: string; faculty?: string; degreeLevel?: string; intakeTerm?: string; duration?: string; page: number; pageSize: number; sort?: 'name' | '-name' }): Promise<{ rows: Row[]; total: number }> {
  await nowClose();
  const replacements = {
    search: query.search ?? null,
    likeSearch: `%${query.search ?? ''}%`,
    faculty: query.faculty ?? null,
    degreeLevel: query.degreeLevel ?? null,
    intakeTerm: query.intakeTerm ?? null,
    duration: query.duration ?? null,
    limit: query.pageSize,
    offset: (query.page - 1) * query.pageSize,
  };
  const from = `FROM programs p
    JOIN academic_catalog_pages cp ON cp.target_type = 'PROGRAM' AND cp.target_id = p.id
    LEFT JOIN degree_levels dl ON dl.id = p.degree_level_id
    LEFT JOIN departments d ON d.id = p.department_id
    LEFT JOIN academic_units au ON au.id = d.academic_unit_id
    LEFT JOIN academic_catalog_page_banners banner ON banner.id = cp.banner_file_id
    WHERE p.is_active = 1 AND cp.status = 'PUBLISHED'
      AND (:search IS NULL OR p.name LIKE :likeSearch OR p.code LIKE :likeSearch)
      AND (:faculty IS NULL OR au.code = :faculty OR au.name = :faculty)
      AND (:degreeLevel IS NULL OR dl.code = :degreeLevel OR dl.name = :degreeLevel OR p.academic_level = :degreeLevel)
      AND (:duration IS NULL OR COALESCE(p.duration, CONCAT(p.duration_value, ' ', LOWER(p.duration_unit))) = :duration)
      AND EXISTS (
        SELECT 1 FROM academic_program_offerings apo
        JOIN semesters s ON s.id = apo.intake_semester_id
        WHERE apo.program_id = p.id AND apo.status = 'PUBLISHED'
          AND (:intakeTerm IS NULL OR s.code = :intakeTerm OR s.name = :intakeTerm)
      )`;
  const totalRows = await read<Row>(`SELECT COUNT(*) AS total ${from}`, replacements);
  const order = query.sort === '-name' ? 'DESC' : 'ASC';
  const rows = await read<Row>(
    `SELECT p.id AS program_id, p.name, cp.title AS page_title,
            COALESCE(cp.summary, p.description) AS summary, p.code, p.short_name,
            COALESCE(dl.code, p.academic_level) AS academic_level, dl.name AS degree_level_name,
            p.study_mode, p.description, cp.slug, COALESCE(au.name, d.name) AS faculty,
            COALESCE(p.duration, CONCAT(p.duration_value, ' ', LOWER(p.duration_unit))) AS duration,
            CONCAT('/api/v1/public/catalog/banners/', banner.public_ref) AS banner_url,
            (SELECT s.name FROM academic_program_offerings apo
             JOIN semesters s ON s.id = apo.intake_semester_id
             WHERE apo.program_id = p.id AND apo.status = 'PUBLISHED'
             ORDER BY s.start_date DESC LIMIT 1) AS intake_term
     ${from} ORDER BY p.name ${order}, p.id LIMIT :limit OFFSET :offset`,
    replacements,
  );
  return { rows, total: Number(totalRows[0]?.total ?? 0) };
}
export async function publicProgram(slug: string): Promise<Row> {
  await nowClose();
  const program = (await read<Row>(
    `SELECT cp.title, cp.slug, cp.summary, cp.description, cp.highlights, cp.career_outcomes, cp.faqs,
            cp.seo_title, cp.seo_description, banner.public_ref AS banner_public_ref,
            p.id AS program_id, p.name, p.code, p.short_name,
            COALESCE(dl.code, p.academic_level) AS academic_level, dl.name AS degree_level_name, p.study_mode
     FROM academic_catalog_pages cp
     JOIN programs p ON p.id = cp.target_id
     LEFT JOIN academic_catalog_page_banners banner ON banner.id = cp.banner_file_id
     LEFT JOIN degree_levels dl ON dl.id = p.degree_level_id
     WHERE cp.target_type = 'PROGRAM' AND cp.slug = :slug AND cp.status = 'PUBLISHED'
       AND p.is_active = 1
       AND EXISTS (
         SELECT 1 FROM academic_program_offerings apo
         WHERE apo.program_id = p.id AND apo.status IN ('PUBLISHED', 'CLOSED')
       )`,
    { slug },
  ))[0];
  if (!program) throw problem('Published program not found', 404);
  const curriculum = await read<Row>(
    `SELECT cs.semester_number, cs.name AS semester_name, c.code AS course_code, c.name AS course_name,
            COALESCE(cc.credits_override, c.credit_hours) AS credit_hours, cc.classification
     FROM curricula cu
     JOIN curriculum_versions cv ON cv.curriculum_id = cu.id AND cv.status IN ('APPROVED','PUBLISHED')
     JOIN curriculum_semesters cs ON cs.curriculum_version_id = cv.id
     JOIN curriculum_courses cc ON cc.curriculum_semester_id = cs.id
     JOIN courses c ON c.id = cc.course_id
     WHERE cu.program_id = :programId AND cu.is_active = 1
     ORDER BY cs.semester_number, cc.display_order`,
    { programId: Number(program.program_id) },
  );
  const intakes = await read<Row>(
    `SELECT s.id, s.name
     FROM academic_program_offerings apo
     JOIN semesters s ON s.id = apo.intake_semester_id
     WHERE apo.program_id = :programId AND apo.status = 'PUBLISHED'
     ORDER BY s.start_date DESC, s.id DESC`,
    { programId: Number(program.program_id) },
  );
  const apply = await publicAdmissionApplyTarget(Number(program.program_id));
  const publicProgram = { ...program };
  const bannerRef = publicProgram.banner_public_ref;
  const publicProgramId = Number(publicProgram.program_id);
  delete publicProgram.program_id;
  delete publicProgram.banner_public_ref;
  return {
    ...publicProgram,
    programId: publicProgramId,
    bannerUrl: bannerRef ? `/api/v1/public/catalog/banners/${String(bannerRef)}` : null,
    intakes: intakes.map((intake) => ({ id: Number(intake.id), name: String(intake.name) })),
    curriculum,
    ...apply,
  };
}

export async function publicProgramIdRedirect(programId: number): Promise<{ redirectTo: string } | null> {
  const row = (await read<Row>(
    `SELECT cp.slug
     FROM academic_catalog_pages cp
     JOIN programs p ON p.id = cp.target_id
     WHERE cp.target_type = 'PROGRAM' AND cp.target_id = :programId
       AND cp.status = 'PUBLISHED' AND p.is_active = 1
       AND EXISTS (
         SELECT 1 FROM academic_program_offerings apo
         WHERE apo.program_id = p.id AND apo.status IN ('PUBLISHED', 'CLOSED')
       )`,
    { programId },
  ))[0];
  return row ? { redirectTo: String(row.slug) } : null;
}

export async function publicProgramLeadContext(programId: number, intakeId: number): Promise<{ programName: string; intakeName: string; cycleId: number | null }> {
  await nowClose();
  const row = (await read<Row>(
    `SELECT p.name AS programName, s.name AS intakeName,
            (SELECT admission_session_id
               FROM academic_program_offerings apo_cycle
              WHERE apo_cycle.program_id = p.id
                AND apo_cycle.intake_semester_id = :intakeId
              LIMIT 1) AS cycleId
     FROM academic_catalog_pages cp
     JOIN programs p ON p.id = cp.target_id
     JOIN academic_program_offerings apo ON apo.program_id = p.id
     JOIN semesters s ON s.id = apo.intake_semester_id
     WHERE cp.target_type = 'PROGRAM' AND cp.target_id = :programId
       AND cp.status = 'PUBLISHED' AND p.is_active = 1
       AND apo.intake_semester_id = :intakeId AND apo.status = 'PUBLISHED'
     LIMIT 1`,
    { programId, intakeId },
  ))[0];
  if (!row) throw problem('Published program intake not found', 404);
  return { programName: String(row.programName), intakeName: String(row.intakeName), cycleId: row.cycleId == null ? null : Number(row.cycleId) };
}
