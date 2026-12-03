import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { canTransitionCurriculumVersion, type CurriculumVersionStatus } from '../../curriculum/constants/curriculumLifecycle.js';

export type RelationType = 'PREREQUISITE' | 'COREQUISITE' | 'ANTIREQUISITE';

export async function relationWouldCycle(courseId: number, relatedCourseId: number, transaction?: Transaction): Promise<boolean> {
  const rows = await sequelize.query<{ course_id: number; prerequisite_course_id: number }>(
    "SELECT course_id, prerequisite_course_id FROM course_prerequisites WHERE relation_type = 'PREREQUISITE'",
    { type: QueryTypes.SELECT, transaction },
  );
  const graph = new Map<number, number[]>();
  for (const row of rows) graph.set(Number(row.course_id), [...(graph.get(Number(row.course_id)) ?? []), Number(row.prerequisite_course_id)]);
  graph.set(courseId, [...(graph.get(courseId) ?? []), relatedCourseId]);
  const seen = new Set<number>(); const stack = [relatedCourseId];
  while (stack.length) { const node = stack.pop()!; if (node === courseId) return true; if (seen.has(node)) continue; seen.add(node); stack.push(...(graph.get(node) ?? [])); }
  return false;
}

export async function approveCurriculumVersion(versionId: number, actorId: number): Promise<Record<string, unknown>> {
  return sequelize.transaction(async (transaction) => {
    const versions = await sequelize.query<Record<string, unknown>>('SELECT cv.*, c.program_id AS program_id, p.credit_hours AS program_credit_hours FROM curriculum_versions cv JOIN curricula c ON c.id = cv.curriculum_id JOIN programs p ON p.id = c.program_id WHERE cv.id = :versionId FOR UPDATE', { replacements: { versionId }, type: QueryTypes.SELECT, transaction });
    const version = versions[0];
    if (!version) throw Object.assign(new Error('Curriculum version not found'), { status: 404 });
    if (!canTransitionCurriculumVersion(String(version.status) as CurriculumVersionStatus, 'APPROVED')) {
      throw Object.assign(new Error(`Invalid curriculum version transition from ${String(version.status)} to APPROVED`), { status: 409 });
    }
    const semesters = await sequelize.query<Record<string, unknown>>('SELECT * FROM curriculum_semesters WHERE curriculum_version_id = :versionId ORDER BY semester_number', { replacements: { versionId }, type: QueryTypes.SELECT, transaction });
    if (!semesters.length) throw Object.assign(new Error('At least one curriculum semester is required'), { status: 409 });
    const items = await sequelize.query<Record<string, unknown>>('SELECT cc.*, COALESCE(cc.credits_override, co.credit_hours) AS credits FROM curriculum_courses cc JOIN curriculum_semesters cs ON cs.id = cc.curriculum_semester_id JOIN courses co ON co.id = cc.course_id WHERE cs.curriculum_version_id = :versionId', { replacements: { versionId }, type: QueryTypes.SELECT, transaction });
    const errors: string[] = []; let total = 0;
    for (const semester of semesters) {
      const semesterItems = items.filter((item) => Number(item.curriculum_semester_id) === Number(semester.id));
      const credits = semesterItems.reduce((sum, item) => sum + Number(item.credits), 0); total += credits;
      if (credits < Number(semester.minimum_credits) || credits > Number(semester.maximum_credits)) errors.push(`Semester ${semester.semester_number} credits (${credits}) must be between ${semester.minimum_credits} and ${semester.maximum_credits}`);
    }
    const requiredProgramCredits = version.program_credit_hours == null ? null : Number(version.program_credit_hours);
    if (requiredProgramCredits != null && total !== requiredProgramCredits) errors.push(`Curriculum total credits (${total}) must equal program total credits (${requiredProgramCredits})`);
    const groups = await sequelize.query<Record<string, unknown>>('SELECT eg.id, eg.required_credits, cs.semester_number FROM curriculum_elective_groups eg JOIN curriculum_semesters cs ON cs.id = eg.curriculum_semester_id WHERE cs.curriculum_version_id = :versionId', { replacements: { versionId }, type: QueryTypes.SELECT, transaction });
    for (const group of groups) {
      const credits = items.filter((item) => Number(item.elective_group_id) === Number(group.id)).reduce((sum, item) => sum + Number(item.credits), 0);
      if (credits < Number(group.required_credits)) errors.push(`Elective group ${group.id} requires ${group.required_credits} credits but contains ${credits}`);
    }
    if (errors.length) throw Object.assign(new Error('Curriculum validation failed'), { status: 409, errors });
    await sequelize.query('UPDATE curriculum_versions SET status = \'APPROVED\', approved_by = :actorId, approved_at = NOW(), total_credit_hours = :total, updated_by = :actorId, version = version + 1, updated_at = NOW() WHERE id = :versionId', { replacements: { versionId, actorId, total }, type: QueryTypes.UPDATE, transaction });
    await sequelize.query("INSERT INTO curriculum_version_history (curriculum_version_id, action, from_status, to_status, reason, actor_id, created_at, updated_at) VALUES (:versionId, 'APPROVED', :fromStatus, 'APPROVED', NULL, :actorId, NOW(), NOW())", { replacements: { versionId, fromStatus: version.status, actorId }, type: QueryTypes.INSERT, transaction });
    await audit(actorId, 'CURRICULUM_APPROVED', 'CurriculumVersion', versionId, { totalCreditHours: total }, transaction);
    const result = await sequelize.query<Record<string, unknown>>('SELECT * FROM curriculum_versions WHERE id = :versionId', { replacements: { versionId }, type: QueryTypes.SELECT, transaction });
    return result[0] ?? {};
  });
}
