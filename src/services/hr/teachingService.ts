import { QueryTypes } from 'sequelize';
import { hrSequelize as sequelize } from '../../db/hrConnection.js';
import {
  SectionInstructor,
  HrWorkloadRule,
  HrOverloadRequest,
  ThesisSupervision,
  HrCourseCompetency,
} from '../../models/hr/teaching.js';
import { HrEmployee } from '../../models/hr/employee.js';
import { HrRoleAssignment } from '../../models/hr/appointments.js';
import { calculateWorkload, type WorkloadCalculation } from './workloadEngine.js';
import { HrError } from './hrErrors.js';
import { Op } from 'sequelize';

export async function getEmployeeWorkload(
  employeeId: number,
  semesterId: number
): Promise<WorkloadCalculation> {
  const employee = await HrEmployee.findByPk(employeeId);
  if (!employee) throw new HrError('Employee not found', 404);

  // 1. Sum teaching credit shares
  const semesterSections = await sequelize.query<{ id: number }>(`SELECT cos.id FROM course_offering_sections cos JOIN course_offerings co ON co.id = cos.offering_id WHERE co.semester_id = :semesterId`, { replacements: { semesterId }, type: QueryTypes.SELECT });
  const assignments = semesterSections.length ? await SectionInstructor.findAll({ where: { employeeId, sectionId: semesterSections.map((row) => row.id), status: { [Op.in]: ['PLANNED', 'CONFIRMED'] } } }) : [];
  const teachingCredits = assignments.reduce((sum, a) => sum + Number(a.creditShare), 0);

  // 2. Sum active supervision credits
  const supervisions = await ThesisSupervision.findAll({
    where: {
      employeeId,
      status: 'ACTIVE',
    },
  });
  const supervisionCredits = supervisions.reduce((sum, s) => sum + Number(s.creditHoursPerSemester || 1.5), 0);

  // 3. Sum role workload reliefs
  const roles = await HrRoleAssignment.findAll({
    where: {
      employeeId,
      status: 'ACTIVE',
    },
  });
  const reliefCredits = roles.reduce((sum, r) => sum + Number(r.workloadReliefCreditHours || 0), 0);

  // 4. Check approved overload
  const approvedOverload = await HrOverloadRequest.findOne({
    where: {
      employeeId,
      semesterId,
      status: 'APPROVED',
    },
  });
  const approvedOverloadHours = approvedOverload ? Number(approvedOverload.requestedCreditHours) : 0;

  // 5. Look up applicable rule
  const rule = await HrWorkloadRule.findOne({
    where: {
      status: 'PUBLISHED',
      [Op.or]: [{ employmentType: employee.employmentType as string }, { employmentType: null }],
    },
    order: [['effectiveFrom', 'DESC']],
  });

  return calculateWorkload(
    teachingCredits,
    supervisionCredits,
    reliefCredits,
    rule ? (rule.toJSON() as any) : null,
    approvedOverloadHours
  );
}

export async function assignSectionInstructor(input: {
  sectionId: number;
  employeeId: number;
  role: 'LEAD' | 'CO_INSTRUCTOR' | 'LAB_INSTRUCTOR' | 'TEACHING_ASSISTANT';
  creditShare: number;
  contactHoursPerWeek?: number | null;
  startDate: string;
  overrideReason?: string | null;
  actorUserId: number | null;
}): Promise<any> {
  return sequelize.transaction(async (transaction) => {
    const employee = await HrEmployee.findByPk(input.employeeId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!employee) throw new HrError('Employee not found', 404);
    if (employee.status !== 'ACTIVE' || employee.category !== 'FACULTY') throw new HrError(`Cannot assign teaching to employee in ${employee.status} ${employee.category} status`, 409);
    const sectionRows = await sequelize.query<{ course_id: number; semester_id: number }>(`SELECT co.course_id, co.semester_id FROM course_offering_sections cos JOIN course_offerings co ON co.id = cos.offering_id WHERE cos.id = :sectionId AND cos.status <> 'CANCELLED' LIMIT 1 FOR UPDATE`, { replacements: { sectionId: input.sectionId }, type: QueryTypes.SELECT, transaction });
    const section = sectionRows[0];
    if (!section) throw new HrError('Course offering section not found or cancelled', 404);
    const duplicate = await SectionInstructor.findOne({ where: { sectionId: input.sectionId, employeeId: input.employeeId, role: input.role, status: { [Op.in]: ['PLANNED', 'CONFIRMED'] } }, transaction, lock: transaction.LOCK.UPDATE });
    if (duplicate) throw new HrError('Instructor is already assigned to this section in the selected role', 409);
    if (input.role === 'LEAD' && await SectionInstructor.findOne({ where: { sectionId: input.sectionId, role: 'LEAD', status: { [Op.in]: ['PLANNED', 'CONFIRMED'] } }, transaction, lock: transaction.LOCK.UPDATE })) throw new HrError('This section already has an active lead instructor', 409);
    const comp = await HrCourseCompetency.findOne({ where: { employeeId: input.employeeId, courseId: section.course_id, status: 'APPROVED' }, transaction });
    if (!comp && !input.overrideReason) throw new HrError('Instructor lacks approved competency for this course. Override reason required.', 409);
    const assignment = await SectionInstructor.create({ sectionId: input.sectionId, employeeId: input.employeeId, role: input.role, creditShare: input.creditShare, contactHoursPerWeek: input.contactHoursPerWeek ?? null, status: 'PLANNED', startDate: input.startDate, overrideReason: input.overrideReason ?? null, overrideBy: input.overrideReason ? input.actorUserId : null, createdBy: input.actorUserId }, { transaction });
    return assignment.toJSON();
  });
}
