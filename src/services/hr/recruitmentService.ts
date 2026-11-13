import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import {
  HrRequisition,
  HrCandidate,
  HrOffer,
  HrOnboardingTemplate,
  HrOnboardingTask,
  HrStaffingNorm,
} from '../../models/hr/recruitment.js';
import { createEmployee } from './employeeService.js';
import { createAppointment } from './appointmentService.js';
import { provisionAccount } from './accountService.js';
import { HrQualification, HrExperience, HrPublication } from '../../models/hr/qualifications.js';
import { HrDesignation } from '../../models/hr/foundation.js';
import { audit } from './audit.js';
import { HrError } from './hrErrors.js';
import { Op } from 'sequelize';

export async function checkStaffingNorm(
  departmentId: number | null | undefined
): Promise<{ ratio: number | null; norm: number | null; snapshot: Record<string, any> }> {
  let activeStudents = 0;
  const hasStudents = await sequelize.getQueryInterface().tableExists('student_admission_records');
  if (hasStudents && departmentId) {
    const [row] = await sequelize.query<{ count: number }>(
      `SELECT COUNT(*) AS count FROM student_admission_records sar
       JOIN programs p ON p.id = sar.program_id
       WHERE p.department_id = :deptId AND sar.status = 'ENROLLED'`,
      { replacements: { deptId: departmentId }, type: QueryTypes.SELECT }
    ).catch(() => [{ count: 0 }]);
    activeStudents = Number(row?.count ?? 0);
  }

  // Count active faculty FTE in department
  const [facultyRow] = await sequelize.query<{ count: number }>(
    `SELECT COUNT(*) AS count FROM hr_employees
     WHERE primary_department_id = :deptId AND category = 'FACULTY' AND status IN ('ACTIVE','ONBOARDING')`,
    { replacements: { deptId: departmentId ?? 0 }, type: QueryTypes.SELECT }
  );
  const facultyCount = Number(facultyRow?.count ?? 0);

  // Look up norm
  const norm = await HrStaffingNorm.findOne({
    where: {
      normType: 'STUDENT_FACULTY_RATIO',
      status: 'PUBLISHED',
      [Op.or]: [{ scopeId: departmentId ?? 0 }, { scopeType: 'UNIVERSITY' }],
    },
    order: [['scopeType', 'DESC']],
  });

  const ratio = facultyCount > 0 ? Math.round((activeStudents / facultyCount) * 10) / 10 : null;
  const normValue = norm ? Number(norm.value) : null;

  return {
    ratio,
    norm: normValue,
    snapshot: {
      activeStudents,
      facultyCount,
      ratio,
      norm: normValue,
      checkedAt: new Date().toISOString(),
    },
  };
}

export async function hireCandidate(
  candidateId: number,
  templateCode: string | undefined,
  createAccount: boolean,
  actorUserId: number | null
): Promise<{ employee: any; tasks: any[] }> {
  return sequelize.transaction(async (t: Transaction) => {
    const candidate = await HrCandidate.findByPk(candidateId, { transaction: t });
    if (!candidate) throw new HrError('Candidate not found', 404);

    const offer = await HrOffer.findOne({
      where: { candidateId, status: 'ACCEPTED' },
      transaction: t,
    });
    if (!offer) throw new HrError('Candidate must have an ACCEPTED offer before hiring', 409);

    const requisition = await HrRequisition.findByPk(candidate.requisitionId, { transaction: t });
    if (!requisition) throw new HrError('Requisition not found', 404);

    const designation = await HrDesignation.findByPk(offer.designationId, { transaction: t });
    if (!designation) throw new HrError('Designation not found', 404);

    // 1. Create employee
    const empResult = await createEmployee(
      {
        firstName: candidate.firstName as string,
        lastName: candidate.lastName as string,
        cnic: candidate.cnic as string | null,
        personalEmail: candidate.email as string,
        personalPhone: candidate.phone as string | null,
        nationality: candidate.nationality as string,
        category: designation.category as any,
        employmentType: requisition.employmentType as any,
        primaryDepartmentId: requisition.departmentId as number | null,
        primaryOfficeId: requisition.officeId as number | null,
        joiningDate: offer.startDate as string,
      },
      actorUserId
    );

    const employee = empResult.employee;

    // 2. Copy qualifications, experiences, publications from profile json
    const profile = (candidate.profile as any) ?? {};
    if (Array.isArray(profile.qualifications)) {
      for (const q of profile.qualifications) {
        await HrQualification.create(
          {
            employeeId: employee.id,
            level: q.level,
            degreeTitle: q.degreeTitle,
            fieldOfStudy: q.fieldOfStudy,
            institution: q.institution,
            endYear: q.endYear,
            division: q.division,
            cgpa: q.cgpa,
            verificationStatus: 'PENDING',
          },
          { transaction: t }
        );
      }
    }

    if (Array.isArray(profile.experiences)) {
      for (const e of profile.experiences) {
        await HrExperience.create(
          {
            employeeId: employee.id,
            employer: e.employer,
            roleTitle: e.roleTitle,
            experienceType: e.experienceType ?? 'TEACHING',
            startDate: e.startDate,
            endDate: e.endDate ?? null,
          },
          { transaction: t }
        );
      }
    }

    if (Array.isArray(profile.publications)) {
      for (const p of profile.publications) {
        await HrPublication.create(
          {
            employeeId: employee.id,
            title: p.title,
            venue: p.venue,
            publicationYear: p.publicationYear,
            publicationType: p.publicationType ?? 'JOURNAL',
            authorshipPosition: p.authorshipPosition ?? 'FIRST',
          },
          { transaction: t }
        );
      }
    }

    // 3. Create Draft Appointment
    await createAppointment(
      {
        employeeId: employee.id,
        positionId: requisition.positionId as number | null,
        designationId: offer.designationId as number,
        departmentId: requisition.departmentId as number | null,
        academicUnitId: requisition.academicUnitId as number | null,
        officeId: requisition.officeId as number | null,
        gradeId: offer.gradeId as number | null,
        employmentType: requisition.employmentType as string,
        startDate: offer.startDate as string,
      },
      actorUserId
    );

    // 4. Generate Onboarding Tasks from template
    const tasks: any[] = [];
    if (templateCode) {
      const template = await HrOnboardingTemplate.findOne({
        where: { code: templateCode },
        transaction: t,
      });
      if (template && Array.isArray(template.items)) {
        for (const item of template.items as any[]) {
          const task = await HrOnboardingTask.create(
            {
              employeeId: employee.id,
              task: item.task,
              ownerRole: item.ownerRole ?? 'HR_OFFICER',
              dueDate: offer.startDate,
              status: 'PENDING',
            },
            { transaction: t }
          );
          tasks.push(task.toJSON());
        }
      }
    }

    // 5. Update Candidate status
    await candidate.update(
      {
        status: 'HIRED',
        hiredEmployeeId: employee.id,
      },
      { transaction: t }
    );

    // 6. Check Requisition fill status
    const hiredCount = await HrCandidate.count({
      where: { requisitionId: requisition.id, status: 'HIRED' },
      transaction: t,
    });
    if (hiredCount >= Number(requisition.requestedPositions)) {
      await requisition.update({ status: 'FILLED' }, { transaction: t });
    }

    // 7. Optional Account Provisioning
    if (createAccount) {
      await provisionAccount(employee.id, undefined, actorUserId);
    }

    await audit(actorUserId, 'HR_CANDIDATE_HIRED', 'HrCandidate', candidate.id as number, { employeeId: employee.id }, t);

    return { employee, tasks };
  });
}
