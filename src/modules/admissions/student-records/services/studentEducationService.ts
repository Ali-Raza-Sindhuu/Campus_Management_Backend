import { type Transaction } from 'sequelize';
import { AcademicRecord } from '../../../../models/index.js';
import { SisStudentEducationRecord } from '../../../../models/studentSIS.js';
import { audit } from '../../../../services/admission/auditLog.js';

export async function copyAdmissionEducation(input: { studentUserId: number; applicationId: number; actorId: number | null; transaction: Transaction }): Promise<SisStudentEducationRecord[]> {
  const records = await AcademicRecord.findAll({ where: { applicationId: input.applicationId }, transaction: input.transaction, order: [['id', 'ASC']] });
  const copied: SisStudentEducationRecord[] = [];
  for (const record of records) {
    const [row] = await SisStudentEducationRecord.findOrCreate({
      where: { sourceApplicationId: input.applicationId, sourceAcademicRecordId: record.id },
      defaults: {
        studentUserId: input.studentUserId, sourceApplicationId: input.applicationId, sourceAcademicRecordId: record.id,
        level: String(record.get('qualificationLevel') ?? ''), institute: String(record.get('institutionName') ?? ''), board: record.get('board') as string | null, year: record.get('passingYear') as number | null,
        marksObtained: record.get('obtainedMarks') as number | null, totalMarks: record.get('totalMarks') as number | null, grade: record.get('grade') as string | null, subjects: record.get('subjects') as unknown[] | null,
      }, transaction: input.transaction,
    });
    copied.push(row);
  }
  if (copied.length) await audit(input.actorId, 'SIS_EDUCATION_COPIED_FROM_ADMISSION', 'SisStudentEducationRecord', copied[0].id, { applicationId: input.applicationId, count: copied.length }, input.transaction);
  return copied;
}
