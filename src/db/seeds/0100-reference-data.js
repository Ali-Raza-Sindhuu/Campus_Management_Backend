import { insert, isEmpty } from './helpers.js';

/** Reference data needed in every environment. */
export const productionSafe = true;

export async function run(sequelize) {
  if (await isEmpty(sequelize, 'degree_levels')) {
    const levels = [
      ['ASSOC', 'Associate Degree', 14, 2, 3, 66],
      ['BS', 'Bachelor of Science (BS)', 16, 4, 6, 124],
      ['BBA', 'Bachelor of Business Administration', 16, 4, 6, 124],
      ['MS', 'Master of Science (MS / MPhil)', 18, 2, 4, 30],
      ['MBA', 'Master of Business Administration', 18, 2, 4, 36],
      ['PHD', 'Doctor of Philosophy (PhD)', 20, 3, 8, 18],
    ];
    for (const [index, [code, name, hecLevel, minYears, maxYears, minCreditHours]] of levels.entries()) {
      await insert(sequelize, 'degree_levels', { code, name, hecLevel, minYears, maxYears, minCreditHours, sortOrder: index });
    }
  }

  if (await isEmpty(sequelize, 'fee_heads')) {
    const heads = [
      ['ADMISSION', 'Admission fee', false, true],
      ['SECURITY', 'Security deposit (refundable)', true, true],
      ['TUITION', 'Tuition fee', false, false],
      ['REGISTRATION', 'Registration fee', false, false],
      ['EXAM', 'Examination fee', false, false],
      ['LIBRARY', 'Library fee', false, false],
      ['STUDENT_ACTIVITY', 'Student activities & sports', false, false],
    ];
    for (const [index, [code, name, isRefundable, isOneTime]] of heads.entries()) {
      await insert(sequelize, 'fee_heads', { code, name, isRefundable, isOneTime, sortOrder: index });
    }
  }

  if (await isEmpty(sequelize, 'features')) {
    const features = [
      ['PROJECTOR', 'Multimedia projector', 'projector'],
      ['AC', 'Air conditioning', 'snowflake'],
      ['SMART_BOARD', 'Smart board', 'presentation'],
      ['LAB_PC', 'Lab workstations', 'monitor'],
      ['SOUND', 'Sound system', 'speaker'],
      ['WIFI', 'High-speed Wi-Fi', 'wifi'],
      ['VIDEO_CONF', 'Video conferencing', 'video'],
    ];
    for (const [code, name, icon] of features) await insert(sequelize, 'features', { code, name, icon });
  }

  if (await isEmpty(sequelize, 'designations')) {
    const designations = [
      ['PROF', 'Professor', 'teaching'],
      ['ASSOC_PROF', 'Associate Professor', 'teaching'],
      ['ASST_PROF', 'Assistant Professor', 'teaching'],
      ['LECTURER', 'Lecturer', 'teaching'],
      ['LAB_ENGINEER', 'Lab Engineer', 'teaching'],
      ['OFFICER', 'Officer', 'non_teaching'],
      ['ASSISTANT', 'Assistant', 'non_teaching'],
    ];
    for (const [code, title, category] of designations) await insert(sequelize, 'designations', { code, title, category });
  }
}
