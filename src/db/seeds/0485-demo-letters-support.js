import { change, openTicket, reply, replyOwn } from '../../modules/comms/tickets.service.js';
import { recordPayment, verifyPayment } from '../../modules/finance/payments.service.js';
import { createLetter, issueLetter, rejectLetter, requestLetter } from '../../modules/students/letters.service.js';
import { day, demoTools } from './demo.js';

/** Letters in every state (docs/13 ST21–ST25) and support tickets for every office (§13.2); the work itself writes the notifications. */
export const productionSafe = false;

export async function run(sequelize) {
  const { rows, one, actor, part } = demoTools(sequelize, 'letters and support');
  const affairs = await actor('student.affairs'); const registrar = await actor('registrar'); const officer = await actor('finance.officer'); const manager = await actor('finance.manager');
  const students = await rows("SELECT id, user_id FROM students WHERE status = 'active' AND user_id IS NOT NULL ORDER BY id LIMIT 8");
  const graduates = await rows("SELECT id, user_id FROM students WHERE status = 'graduated' AND user_id IS NOT NULL ORDER BY id LIMIT 2");
  const as = (student) => ({ userId: Number(student.userId ?? student.user_id), context: {} });
  if (!students.length) return;
  const pick = (index) => students[index % students.length];

  await part('letters', 'student_letters', async () => {
    const types = Object.fromEntries((await rows('SELECT id, code FROM letter_types')).map((row) => [row.code, Number(row.id)]));
    const pay = async (letterId, index) => {
      const voucher = await one("SELECT v.id, i.balance FROM student_letters l JOIN invoices i ON i.id = l.invoice_id JOIN challans v ON v.invoice_id = i.id WHERE l.id = :letterId AND v.status <> 'void' ORDER BY v.sequence LIMIT 1", { letterId });
      if (!voucher) return;
      const payment = await recordPayment({ allocations: [{ challanId: Number(voucher.id), amount: Number(voucher.balance) }], method: 'cash', paidOn: day(0) }, `demo-letter-${index}`, officer);
      await verifyPayment(Number(payment.id), 'verified', manager);
    };
    const ask = async (student, code, purpose, addressedTo = null) => {
      await requestLetter({ typeId: types[code], purpose, addressedTo }, as(student));
      return one('SELECT id, version FROM student_letters WHERE student_id = :id ORDER BY id DESC LIMIT 1', { id: student.id });
    };
    const give = async (letter, index) => { await pay(Number(letter.id), index); await issueLetter(Number(letter.id), { version: Number(letter.version) }, affairs); };
    let count = 0; const done = (letter) => { count += 1; return letter; };
    await give(done(await ask(pick(0), 'BONAFIDE', 'opening a bank account', 'The Manager, National Bank, Lahore')), 1);
    await give(done(await ask(pick(1), 'ENGLISH', 'an exchange programme')), 2);
    await give(done(await ask(pick(2), 'INTERNSHIP', 'summer internship in software testing')), 3);
    await pay(Number(done(await ask(pick(3), 'BONAFIDE', 'a travel card')).id), 4); // paid, waits for the office
    done(await ask(pick(0), 'CHARACTER', 'a scholarship abroad')); // not paid yet
    done(await ask(pick(4), 'ENGLISH', 'a visa application'));
    const wrong = done(await ask(pick(5), 'INTERNSHIP', 'internship'));
    await rejectLetter(Number(wrong.id), { version: Number(wrong.version), note: 'Write the name of the company and the dates.' }, affairs);
    if (graduates[0]) { const letter = done(await createLetter({ studentId: Number(graduates[0].id), typeId: types.PROVISIONAL, purpose: 'a job application' }, registrar)); await give(letter, 5); }
    return count;
  });

  await part('support tickets', 'support_tickets', async () => {
    const office = (category) => ({ fees: 'finance.officer', records: 'registrar', exams: 'exam.controller', library: 'librarian', hostel: 'hostel.warden', transport: 'transport.manager', it: 'admin' })[category];
    const TICKETS = [
      [0, 'fees', 'Voucher shows a late fee', 'I paid on the last day, but the new voucher still shows a late fee. Can you check it?', 'The bank sent your payment one day later. The late fee is taken off.', null],
      [0, 'records', 'My father’s name is spelled wrong', 'On my ID card the name of my father has one letter missing. What do you need to correct it?', null, null],
      [1, 'library', 'Book returned but still on my list', 'I gave the book back on Monday at the desk. It is still shown as on loan.', 'We found it on the return shelf. Your list is correct now.', 'close'],
      [2, 'exams', 'Two papers at the same time', 'My repeat course and a course of this semester have a paper in the same slot.', 'Thank you, we are looking for another slot.', 'note'],
      [3, 'transport', 'Bus leaves before the time', 'The morning bus left my stop five minutes early twice this week.', null, null],
      [4, 'hostel', 'Heater in my room', 'The heater does not work since yesterday evening.', 'The technician comes today after 4 pm.', 'again'],
      [5, 'it', 'I cannot see my timetable on the phone', 'The page stays empty on my phone. On the computer it is fine.', null, null],
    ];
    for (const [index, category, subject, body, answer, then] of TICKETS) {
      const student = as(pick(index)); const ticket = await openTicket({ category, subject, body }, null, student);
      if (!answer) continue;
      const { id } = await one('SELECT id FROM support_tickets WHERE ticket_no = :no', { no: ticket.ticketNo }); const staff = await actor(office(category));
      if (then === 'note') await reply(Number(id), { body: 'Ask the timetable office for a free room on Thursday.', internal: true }, null, [category], staff);
      await reply(Number(id), { body: answer }, null, [category], staff);
      if (then === 'close') await change(Number(id), { action: 'close' }, [category], staff);
      if (then === 'again') await replyOwn(ticket.publicId, { body: 'Nobody came yet. Is it still today?' }, null, student);
    }
    return TICKETS.length;
  });
}
