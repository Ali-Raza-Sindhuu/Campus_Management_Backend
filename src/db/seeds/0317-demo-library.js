import { QueryTypes } from 'sequelize';

/** Demo loans, returns and reservations (docs/13 §12.1). Every copy marked "on loan" gets its reader. Skipped when loans exist. */
export const productionSafe = false;

export async function run(sequelize) {
  const rows = (sql, replacements = {}) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });
  const add = (sql, replacements = {}) => sequelize.query(sql, { replacements, type: QueryTypes.INSERT });
  if ((await rows('SELECT id FROM library_loans LIMIT 1')).length) return;
  const [user] = await rows('SELECT id FROM users ORDER BY id LIMIT 1');
  const students = await rows("SELECT id FROM students WHERE status = 'active' ORDER BY id LIMIT 12");
  const [teacher] = await rows("SELECT id FROM employees WHERE status = 'active' AND is_faculty = 1 ORDER BY id LIMIT 1");
  if (!user || students.length < 6) return;
  await sequelize.query('UPDATE library_items SET price = 1800 + MOD(id * 370, 4200) WHERE price IS NULL');
  const out = await rows("SELECT id FROM library_copies WHERE status = 'on_loan' ORDER BY id");
  // Days since each loan: two are overdue for a student (14 days), one is due today.
  const ago = [17, 3, 14, 6, 21, 1, 9, 12, 5];
  for (const [index, copy] of out.entries()) {
    const staff = index === 8 && teacher; const days = ago[index % ago.length];
    await add('INSERT INTO library_loans (copy_id, student_id, employee_id, issued_on, due_on, issued_by) VALUES (:copy, :student, :employee, DATE_SUB(CURDATE(), INTERVAL :days DAY), DATE_ADD(CURDATE(), INTERVAL :left DAY), :user)',
      { copy: copy.id, student: staff ? null : students[index % 6].id, employee: staff ? teacher.id : null, days, left: (staff ? 30 : 14) - days, user: user.id });
  }
  const shelf = await rows("SELECT id FROM library_copies WHERE status = 'available' ORDER BY id LIMIT 14");
  for (const [index, copy] of shelf.entries()) await add("INSERT INTO library_loans (copy_id, student_id, issued_on, due_on, returned_on, outcome, issued_by, received_by) VALUES (:copy, :student, DATE_SUB(CURDATE(), INTERVAL :from DAY), DATE_SUB(CURDATE(), INTERVAL :due DAY), DATE_SUB(CURDATE(), INTERVAL :back DAY), 'returned', :user, :user)", { copy: copy.id, student: students[index % students.length].id, from: 40 + index * 5, due: 26 + index * 5, back: 28 + index * 5, user: user.id });
}
