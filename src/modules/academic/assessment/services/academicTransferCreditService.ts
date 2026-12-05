import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';

export async function grantAdmissionTransferCredits(input: {
  applicationId: number;
  studentUserId: number;
  studentAdmissionRecordId: number;
  actorId: number | null;
  transaction: Transaction;
}): Promise<number> {
  const candidates = await sequelize.query<{ count: number }>(
    `SELECT COUNT(*) AS count
       FROM admission_credit_transfer_requests request
       JOIN admission_credit_transfer_lines line ON line.request_id=request.id
      WHERE request.application_id=:applicationId
        AND request.status IN ('APPROVED','PARTIALLY_APPROVED')
        AND line.status='APPROVED' AND line.approved_credits>0
        AND line.mapping_type IN ('ACADEMIC_COURSE','ELECTIVE_CREDIT')`,
    { replacements: { applicationId: input.applicationId }, type: QueryTypes.SELECT, transaction: input.transaction },
  );
  if (Number(candidates[0]?.count ?? 0) === 0) return 0;

  await sequelize.query(
    `INSERT IGNORE INTO academic_transfer_credits
       (student_user_id,student_admission_record_id,source_request_id,source_line_id,course_id,credits,
        requirement_type,elective_group_id,external_course_code,external_course_name,external_grade,
        status,granted_by,granted_at,created_at,updated_at)
     SELECT :studentUserId,:studentAdmissionRecordId,request.id,line.id,
            CASE WHEN line.mapping_type='ACADEMIC_COURSE' THEN line.mapped_course_id ELSE NULL END,
            line.approved_credits,
            COALESCE(line.requirement_type,
              CASE (
                SELECT curriculum_course.classification
                  FROM student_admission_records admission
                  JOIN curriculum_versions version ON version.id=admission.curriculum_version_id
                  JOIN curriculum_semesters semester ON semester.curriculum_version_id=version.id
                  JOIN curriculum_courses curriculum_course
                    ON curriculum_course.curriculum_semester_id=semester.id
                   AND curriculum_course.course_id=line.mapped_course_id
                 WHERE admission.id=:studentAdmissionRecordId
                 ORDER BY semester.semester_number
                 LIMIT 1
              )
                WHEN 'CORE' THEN 'CORE'
                WHEN 'CAPSTONE' THEN 'CORE'
                WHEN 'INTERNSHIP' THEN 'CORE'
                WHEN 'ELECTIVE' THEN 'ELECTIVE'
                WHEN 'GENERAL_EDUCATION' THEN 'GENERAL_EDUCATION'
                ELSE 'OTHER'
              END),
            line.elective_group_id,line.external_course_code,line.external_course_name,line.external_grade,
            'GRANTED',:actorId,NOW(),NOW(),NOW()
       FROM admission_credit_transfer_requests request
       JOIN admission_credit_transfer_lines line ON line.request_id=request.id
      WHERE request.application_id=:applicationId
        AND request.status IN ('APPROVED','PARTIALLY_APPROVED')
        AND line.status='APPROVED' AND line.approved_credits>0
        AND line.mapping_type IN ('ACADEMIC_COURSE','ELECTIVE_CREDIT')
`,
    {
      replacements: {
        ...input,
        actorId: input.actorId,
      },
      type: QueryTypes.INSERT,
      transaction: input.transaction,
    },
  );
  const result = await sequelize.query<{ count: number }>(
    `SELECT COUNT(*) AS count FROM academic_transfer_credits
      WHERE student_admission_record_id=:studentAdmissionRecordId AND status='GRANTED'`,
    { replacements: { studentAdmissionRecordId: input.studentAdmissionRecordId }, type: QueryTypes.SELECT, transaction: input.transaction },
  );
  return Number(result[0]?.count ?? 0);
}
