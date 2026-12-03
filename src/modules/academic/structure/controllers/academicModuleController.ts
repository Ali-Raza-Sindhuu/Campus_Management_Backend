import type { Request, Response } from 'express';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { fail, ok } from '../../../../lib/apiHelpers.js';
import { getPermissionsForRole, roleHasPermission } from '../../../hr/index.js';

const resources: Record<string, { table: string; label: string; search: string[] }> = {
  faculties: { table: 'academic_units', label: 'name', search: ['code', 'name'] }, departments: { table: 'departments', label: 'name', search: ['code', 'name'] }, programs: { table: 'programs', label: 'name', search: ['code', 'name'] }, specializations: { table: 'academic_specializations', label: 'name', search: ['code', 'name'] }, courses: { table: 'courses', label: 'name', search: ['code', 'name'] }, terms: { table: 'semesters', label: 'name', search: ['code', 'name'] }, offerings: { table: 'course_offerings', label: 'offering_code', search: ['offering_code', 'status'] }, sections: { table: 'course_offering_sections', label: 'section_code', search: ['section_code', 'section_name'] }, rooms: { table: 'academic_rooms', label: 'name', search: ['code', 'name', 'block'] }, batches: { table: 'programme_cohorts', label: 'name', search: ['code', 'name'] }, 'program-offerings': { table: 'academic_program_offerings', label: 'id', search: ['status'] }, curricula: { table: 'curricula', label: 'name', search: ['code', 'name'] }, 'academic-years': { table: 'academic_years', label: 'name', search: ['code', 'name'] }, 'grading-schemes': { table: 'grading_systems', label: 'name', search: ['code', 'name'] },
};

export async function listAcademicResource(request: Request, response: Response): Promise<void> {
  const resourceKey = typeof request.params.resource === 'string' ? request.params.resource : request.params.resource[0];
  const resource = resources[resourceKey];
  if (!resource) return fail(response, 'Academic resource not found', [], 404);
  const page = Math.max(1, Number(request.query.page) || 1); const pageSize = Math.min(100, Math.max(1, Number(request.query.pageSize) || 20)); const offset = (page - 1) * pageSize;
  const q = typeof request.query.search === 'string' ? request.query.search.trim() : '';
  const clauses = q ? `WHERE ${resource.search.map((field) => `\`${field}\` LIKE :q`).join(' OR ')}` : '';
  const [items, count] = await Promise.all([
    sequelize.query(`SELECT * FROM \`${resource.table}\` ${clauses} ORDER BY \`id\` DESC LIMIT :limit OFFSET :offset`, { replacements: { q: `%${q}%`, limit: pageSize, offset }, type: QueryTypes.SELECT }),
    sequelize.query<{ total: number }>(`SELECT COUNT(*) AS total FROM \`${resource.table}\` ${clauses}`, { replacements: { q: `%${q}%` }, type: QueryTypes.SELECT }),
  ]);
  ok(response, `${resourceKey} retrieved`, { items, meta: { page, pageSize, total: Number(count[0]?.total ?? 0) } });
}

export async function academicLookup(request: Request, response: Response): Promise<void> {
  const resourceKey = typeof request.params.resource === 'string' ? request.params.resource : request.params.resource[0];
  const resource = resources[resourceKey];
  if (!resource) return fail(response, 'Academic lookup not found', [], 404);
  const rows = await sequelize.query<{ id: number; label: string }>(`SELECT id, \`${resource.label}\` AS label FROM \`${resource.table}\` ORDER BY label ASC LIMIT 500`, { type: QueryTypes.SELECT });
  ok(response, 'Academic lookup retrieved', rows);
}

async function count(table: string, where: string): Promise<number> { try { const rows = await sequelize.query<{ total: number }>(`SELECT COUNT(*) AS total FROM \`${table}\` WHERE ${where}`, { type: QueryTypes.SELECT }); return Number(rows[0]?.total ?? 0); } catch { return 0; } }
export async function academicSidebarBadges(request: Request, response: Response): Promise<void> {
  const permissions = request.authenticatedRole ? await getPermissionsForRole(request.authenticatedRole.name) : new Set<string>();
  const [addDrop, advisor, results, offerings, curricula] = await Promise.all([
    roleHasPermission(permissions, 'academic.add_drop.view') ? count('academic_add_drop_requests', "status IN ('PENDING_ADVISOR','ADVISOR_APPROVED','APPROVED')") : Promise.resolve(0), roleHasPermission(permissions, 'academic.advisor_approval.view') ? count('academic_advisor_approvals', "status = 'PENDING'") : Promise.resolve(0), roleHasPermission(permissions, 'academic.result_approval.view') ? count('student_marks', "status IN ('SUBMITTED','VERIFIED')") : Promise.resolve(0), roleHasPermission(permissions, 'academic.program_offering.view') ? count('academic_program_offerings', "status = 'ACADEMIC_REVIEW'") : Promise.resolve(0), roleHasPermission(permissions, 'academic.curriculum.view') ? count('curriculum_versions', "status IN ('DRAFT','SUBMITTED')") : Promise.resolve(0),
  ]);
  ok(response, 'Academic sidebar badges retrieved', { pendingAddDropRequests: addDrop, pendingAdvisorApprovals: advisor, resultsAwaitingApproval: results, programOfferingsInReview: offerings, curriculaInDraft: curricula });
}
