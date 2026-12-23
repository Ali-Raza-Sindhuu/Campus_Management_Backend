import { QueryTypes } from 'sequelize';

/** Demo announcements (docs/13 §13.1). Skipped when any exists. */
export const productionSafe = false;
const ITEMS = [
  ['Library open until 10 PM during final exams', 'From 4 January to 15 January the central library stays open until 10 PM, Monday to Saturday.\n\nBring your student card. Books can be returned at the desk until 9 PM.', 'everyone', 0, 2],
  ['Pay your fee before the exam slip is printed', 'Exam slips are held for students with an unpaid balance. Print your voucher from Fees and pay at any branch of the bank.', 'students', 1, 1],
  ['Marks of the final exams', 'Enter the marks within seven days after the paper of your course. Your HOD can only approve complete results.', 'teachers', 0, 1],
];
export async function run(sequelize) {
  if ((await sequelize.query('SELECT id FROM announcements LIMIT 1', { type: QueryTypes.SELECT })).length) return;
  const [user] = await sequelize.query('SELECT id FROM users ORDER BY id LIMIT 1', { type: QueryTypes.SELECT }); if (!user) return;
  for (const [title, body, audience, important, days] of ITEMS) await sequelize.query("INSERT INTO announcements (title, body, audience, important, status, publish_at, created_by, published_by) VALUES (:title, :body, :audience, :important, 'published', DATE_SUB(UTC_TIMESTAMP(3), INTERVAL :days DAY), :user, :user)", { replacements: { title, body, audience, important, days, user: user.id }, type: QueryTypes.INSERT });
}
