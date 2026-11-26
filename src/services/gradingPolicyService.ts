import { Op } from 'sequelize';
import { GradeScale, GradingSystemVersion } from '../models/index.js';

export async function gradeFromPercentage(percentage: number, gradingSystemVersionId: number): Promise<string | null> {
  if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100) throw new Error('Percentage must be between 0 and 100');
  const version = await GradingSystemVersion.findOne({ where: { id: gradingSystemVersionId, status: 'PUBLISHED' } });
  if (!version) throw new Error('Published grading system version not found');
  const scale = await GradeScale.findOne({ where: { gradingSystemVersionId, minimumPercentage: { [Op.lte]: percentage }, maximumPercentage: { [Op.gte]: percentage } }, order: [['displayOrder', 'ASC']] });
  return scale?.grade ?? null;
}

export async function gradePointsFromGrade(grade: string, gradingSystemVersionId: number): Promise<number | null> {
  const scale = await GradeScale.findOne({ where: { gradingSystemVersionId, grade } });
  return scale?.gradePoints == null ? null : Number(scale.gradePoints);
}
