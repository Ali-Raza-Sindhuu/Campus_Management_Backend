import { randomInt } from 'node:crypto';
import { sequelize } from '../../db/connection.js';
import { json, insertRow, select, selectOne } from '../../shared/db/query.js';
import { AppError } from '../../shared/errors/AppError.js';
import { storePrivatePdf } from '../../shared/files/storage.js';

const OPEN = `v.status = 'published' AND v.is_public = 1 AND v.closes_on >= CURDATE()`;
const COLUMNS = `v.slug, v.title, v.employment_type, v.positions, v.summary, v.closes_on, v.published_at,
  d.name AS department_name, f.name AS faculty_name, ds.title AS designation, ds.category`;
const FROM = `FROM vacancies v LEFT JOIN departments d ON d.id = v.department_id LEFT JOIN faculties f ON f.id = d.faculty_id
  LEFT JOIN designations ds ON ds.id = v.designation_id`;

export async function listOpenVacancies({ category } = {}) {
  return select(`SELECT ${COLUMNS} ${FROM} WHERE ${OPEN} ${category ? 'AND ds.category = :category' : ''} ORDER BY v.closes_on`, { category });
}

export async function getVacancy(slug) {
  const vacancy = await selectOne(`SELECT ${COLUMNS}, v.description, v.requirements ${FROM} WHERE v.slug = :slug AND ${OPEN}`, { slug });
  return vacancy ? { ...vacancy, requirements: json(vacancy.requirements, []) } : null;
}

export async function applyToVacancy(slug, application, cvFile) {
  const vacancy = await selectOne(`SELECT v.id FROM vacancies v WHERE v.slug = :slug AND ${OPEN}`, { slug });
  if (!vacancy) throw new AppError(404, 'NOT_FOUND', 'This vacancy is closed or does not exist');

  const duplicate = await selectOne(`SELECT ca.id FROM candidate_applications ca JOIN candidates c ON c.id = ca.candidate_id
    WHERE ca.vacancy_id = :vacancyId AND (c.email = :email OR c.cnic = :cnic)`, { vacancyId: vacancy.id, email: application.email, cnic: application.cnic });
  if (duplicate) throw new AppError(409, 'DUPLICATE', 'You have already applied for this position', [{ path: 'email', message: 'An application with this email or CNIC already exists' }]);

  return sequelize.transaction(async (transaction) => {
    const cvFileId = await storePrivatePdf(cvFile, { folder: 'careers', ownerType: 'candidate' }, transaction);
    const candidateId = await insertRow('candidates', {
      fullName: application.fullName, email: application.email, phone: application.phone, cnic: application.cnic,
      highestQualification: application.highestQualification, experienceYears: application.experienceYears, cvFileId,
    }, transaction);
    const referenceNo = `NBU-JOB-${new Date().getFullYear()}-${String(randomInt(0, 1_000_000)).padStart(6, '0')}`;
    await insertRow('candidate_applications', { referenceNo, vacancyId: vacancy.id, candidateId, coverLetter: application.coverLetter || null, stage: 'applied' }, transaction);
    return { referenceNo };
  });
}
