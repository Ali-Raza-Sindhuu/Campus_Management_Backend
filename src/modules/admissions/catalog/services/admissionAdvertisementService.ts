import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { withTransaction } from '../../../../lib/concurrency.js';
import { ConflictError, NotFoundError } from '../../../../lib/errors.js';

type Row = Record<string, unknown>;
const listQuery = async <T extends Row>(sql: string, replacements: Record<string, unknown>, transaction?: Transaction): Promise<T[]> => sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT, transaction });
const oneQuery = async <T extends Row>(sql: string, replacements: Record<string, unknown>, transaction?: Transaction): Promise<T | undefined> => (await listQuery<T>(sql, replacements, transaction))[0];

const advertisementSelect = `SELECT a.*, pas.program_id AS programId, pas.admission_session_id AS admissionSessionId,
  p.code AS programCode, p.name AS programName, s.name AS sessionName, s.application_start_date AS applicationStartDate,
  s.application_end_date AS applicationEndDate FROM admission_program_advertisements a
  JOIN program_admission_sessions pas ON pas.id=a.program_admission_session_id
  JOIN programs p ON p.id=pas.program_id JOIN admission_sessions s ON s.id=pas.admission_session_id`;

function normalize(row: Row): Row {
  const rawHighlights = row.highlights;
  const parsedHighlights = typeof rawHighlights === 'string' ? (() => { try { return JSON.parse(rawHighlights) as unknown; } catch { return []; } })() : rawHighlights;
  return { ...row, highlights: Array.isArray(parsedHighlights) ? parsedHighlights : [] };
}

export async function listAdvertisements(input: { page: number; pageSize: number; q?: string; listedOnly?: boolean }): Promise<{ items: Row[]; meta: { page: number; pageSize: number; total: number } }> {
  const where = [input.listedOnly ? "a.is_listed=1 AND p.is_active=1 AND p.is_public=1 AND s.status='OPEN'" : '1=1'];
  if (input.q?.trim()) where.push('(p.name LIKE :q OR p.code LIKE :q OR a.tagline LIKE :q)');
  const replacements = { q: `%${input.q?.trim() ?? ''}%`, limit: input.pageSize, offset: (input.page - 1) * input.pageSize };
  const [items, count] = await Promise.all([
    listQuery(`${advertisementSelect} WHERE ${where.join(' AND ')} ORDER BY s.application_end_date ASC,p.name ASC LIMIT :limit OFFSET :offset`, replacements),
    oneQuery<{ total: number }>(`SELECT COUNT(*) AS total FROM admission_program_advertisements a JOIN program_admission_sessions pas ON pas.id=a.program_admission_session_id JOIN programs p ON p.id=pas.program_id JOIN admission_sessions s ON s.id=pas.admission_session_id WHERE ${where.join(' AND ')}`, replacements),
  ]);
  return { items: items.map(normalize), meta: { page: input.page, pageSize: input.pageSize, total: Number(count?.total ?? 0) } };
}

export async function getAdvertisement(id: number, publicOnly = false): Promise<Row> {
  const where = publicOnly ? "WHERE a.id=:id AND a.is_listed=1 AND p.is_active=1 AND p.is_public=1 AND s.status='OPEN'" : 'WHERE a.id=:id';
  const row = await oneQuery<Row>(`${advertisementSelect} ${where}`, { id });
  if (!row) throw new NotFoundError('Admission programme advertisement not found');
  return normalize(row);
}

export async function saveAdvertisement(input: { id?: number; programAdmissionSessionId: number; bannerImageUrl?: string | null; tagline?: string | null; highlights?: string[]; brochureUrl?: string | null; isListed?: boolean; version?: number; actorId: number | null }): Promise<Row> {
  return withTransaction(async (tx) => {
    const existing = await oneQuery<Row>('SELECT * FROM admission_program_advertisements WHERE program_admission_session_id=:programAdmissionSessionId FOR UPDATE', input, tx);
    if (existing && input.id != null && Number(existing.id) !== input.id) throw new ConflictError('An advertisement already exists for this programme and session');
    if (existing) {
      if (input.version == null || Number(existing.version) !== input.version) throw new ConflictError('The advertisement was changed by someone else, reload');
      await sequelize.query(`UPDATE admission_program_advertisements SET banner_image_url=:bannerImageUrl,tagline=:tagline,highlights=:highlights,brochure_url=:brochureUrl,is_listed=:isListed,version=version+1,updated_by=:actorId,updated_at=NOW() WHERE id=:id`, { replacements: { ...input, id: existing.id, bannerImageUrl: input.bannerImageUrl ?? null, tagline: input.tagline ?? null, highlights: JSON.stringify(input.highlights ?? []), brochureUrl: input.brochureUrl ?? null, isListed: input.isListed ?? false }, type: QueryTypes.UPDATE, transaction: tx });
      return getAdvertisement(Number(existing.id));
    }
    const [id] = await sequelize.query(`INSERT INTO admission_program_advertisements (program_admission_session_id,banner_image_url,tagline,highlights,brochure_url,is_listed,created_by,updated_by,created_at,updated_at) VALUES (:programAdmissionSessionId,:bannerImageUrl,:tagline,:highlights,:brochureUrl,:isListed,:actorId,:actorId,NOW(),NOW())`, { replacements: { ...input, bannerImageUrl: input.bannerImageUrl ?? null, tagline: input.tagline ?? null, highlights: JSON.stringify(input.highlights ?? []), brochureUrl: input.brochureUrl ?? null, isListed: input.isListed ?? false }, type: QueryTypes.INSERT, transaction: tx });
    return getAdvertisement(Number(id));
  });
}

export async function listWalkInCenters(input: { page: number; pageSize: number; sessionId?: number; publicOnly?: boolean }): Promise<{ items: Row[]; meta: { page: number; pageSize: number; total: number } }> {
  const filters = [input.publicOnly ? "w.status='PUBLISHED' AND s.status='OPEN' AND w.start_date<=CURDATE() AND w.end_date>=CURDATE()" : '1=1']; if (input.sessionId) filters.push('w.admission_session_id=:sessionId');
  const replacements = { sessionId: input.sessionId ?? null, limit: input.pageSize, offset: (input.page - 1) * input.pageSize };
  const [items, count] = await Promise.all([listQuery<Row>(`SELECT w.*,s.name AS sessionName FROM admission_walk_in_centers w JOIN admission_sessions s ON s.id=w.admission_session_id WHERE ${filters.join(' AND ')} ORDER BY w.start_date,w.location LIMIT :limit OFFSET :offset`, replacements), oneQuery<{ total: number }>(`SELECT COUNT(*) AS total FROM admission_walk_in_centers w JOIN admission_sessions s ON s.id=w.admission_session_id WHERE ${filters.join(' AND ')}`, replacements)]);
  return { items, meta: { page: input.page, pageSize: input.pageSize, total: Number(count?.total ?? 0) } };
}

export async function saveWalkInCenter(input: { id?: number; admissionSessionId: number; location: string; contactPerson: string; contactPhone?: string | null; contactEmail?: string | null; startDate: string; endDate: string; notes?: string | null; status?: string; version?: number; actorId: number | null }): Promise<Row> {
  return withTransaction(async (tx) => { if (input.endDate < input.startDate) throw new ConflictError('Walk-in end date cannot be before the start date'); const current = input.id ? await oneQuery<Row>('SELECT * FROM admission_walk_in_centers WHERE id=:id FOR UPDATE', input, tx) : undefined; if (current && Number(current.version) !== input.version) throw new ConflictError('The walk-in centre was changed by someone else, reload'); if (current) await sequelize.query(`UPDATE admission_walk_in_centers SET location=:location,contact_person=:contactPerson,contact_phone=:contactPhone,contact_email=:contactEmail,start_date=:startDate,end_date=:endDate,notes=:notes,status=:status,version=version+1,updated_by=:actorId,updated_at=NOW() WHERE id=:id`, { replacements: { ...input, contactPhone: input.contactPhone ?? null, contactEmail: input.contactEmail ?? null, notes: input.notes ?? null, status: input.status ?? 'DRAFT' }, type: QueryTypes.UPDATE, transaction: tx }); else { const [id] = await sequelize.query(`INSERT INTO admission_walk_in_centers (admission_session_id,location,contact_person,contact_phone,contact_email,start_date,end_date,notes,status,created_by,updated_by,created_at,updated_at) VALUES (:admissionSessionId,:location,:contactPerson,:contactPhone,:contactEmail,:startDate,:endDate,:notes,:status,:actorId,:actorId,NOW(),NOW())`, { replacements: { ...input, contactPhone: input.contactPhone ?? null, contactEmail: input.contactEmail ?? null, notes: input.notes ?? null, status: input.status ?? 'DRAFT' }, type: QueryTypes.INSERT, transaction: tx }); input.id = Number(id); } return listWalkInCenters({ page: 1, pageSize: 1, sessionId: input.admissionSessionId }).then((result) => result.items.find((item) => Number(item.id) === input.id) ?? {}); });
}
