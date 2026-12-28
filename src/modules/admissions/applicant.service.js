import { randomBytes } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import { config } from '../../config/env.js';
import { sequelize } from '../../db/connection.js';
import { json, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { removePrivateFile, storePrivateFile } from '../../shared/files/storage.js';
import { voucherPrintData } from '../finance/index.js';
import { DUMMY_HASH, hashPassword, newToken, passwordProblems, sha256, verifyPassword } from '../identity/crypto.js';
import { audit } from '../identity/index.js';
import { applyOptions, changeApplicationStatus, createApplication, publicEvents } from './applications.service.js';
import { expireOverdueOffers, updateOffer } from './decisions.service.js';
import { publicChallans } from './fees.service.js';
import { create as createGrievance, publicGrievances } from './grievances.service.js';

/** Applicant accounts and their portal — docs/13 §7.0 AD16–AD21, docs/03 §5.4. */
const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;
const run = async (sql, replacements, transaction) => {
  const [, meta] = await sequelize.query(sql, { replacements, transaction });
  return meta?.affectedRows ?? meta ?? 0;
};
const invalid = (path, message) => new AppError(422, 'VALIDATION_FAILED', 'Please fix the highlighted fields.', [{ path, message }]);
const conflict = (message) => new AppError(409, 'INVALID_STATE', message);
const wrong = () => new AppError(401, 'INVALID_CREDENTIALS', 'The email or password is incorrect.');
const actorOf = (applicant, context) => ({ userId: null, applicantId: applicant.accountId, context });
const log = (applicant, action, context, extra = {}) => audit({ realm: 'applicant', action, entityType: 'applicant_account', entityId: applicant.accountId, context, ...extra });

/* ---------- Sign-in ---------- */

/** Opens a session for an account whose identity is already proven. Returns the cookie token. */
export async function openSession(accountId, context) {
  const token = newToken();
  await run(`INSERT INTO auth_sessions (realm, subject_id, token_hash, portal, ip, user_agent, expires_at)
    VALUES ('applicant', :accountId, :hash, 'applicant', :ip, :userAgent, DATE_ADD(NOW(3), INTERVAL ${config.session.absoluteHours} HOUR))`,
  { accountId, hash: sha256(token), ip: context.ip ?? null, userAgent: context.userAgent?.slice(0, 255) ?? null });
  await run('UPDATE applicant_accounts SET failed_login_count = 0, locked_until = NULL, last_login_at = NOW(3) WHERE id = :accountId', { accountId });
  return token;
}

export async function login({ email, password }, context) {
  const lookup = email.trim().toLowerCase();
  const account = await selectOne('SELECT id, password_hash, status, locked_until, failed_login_count FROM applicant_accounts WHERE email = :lookup', { lookup });
  const valid = await verifyPassword(password, account?.passwordHash ?? DUMMY_HASH);
  const record = (success) => run("INSERT INTO login_attempts (identifier, realm, ip, success) VALUES (:lookup, 'applicant', :ip, :success)", { lookup, ip: context.ip ?? null, success: success ? 1 : 0 });
  if (!account || account.status !== 'active') { await record(false); throw wrong(); }
  if (account.lockedUntil && new Date(account.lockedUntil) > new Date()) {
    await record(false);
    throw new AppError(423, 'ACCOUNT_LOCKED', `Too many failed attempts. Please wait ${LOCK_MINUTES} minutes and try again.`);
  }
  if (!valid) {
    await record(false);
    const failures = account.failedLoginCount + 1; const lock = failures >= MAX_FAILURES;
    await run(`UPDATE applicant_accounts SET failed_login_count = :failures${lock ? `, locked_until = DATE_ADD(NOW(3), INTERVAL ${LOCK_MINUTES} MINUTE)` : ''} WHERE id = :id`, { failures: lock ? 0 : failures, id: account.id });
    throw wrong();
  }
  await record(true);
  const token = await openSession(account.id, context);
  await log({ accountId: account.id }, 'login', context);
  return token;
}

/** Cookie → the signed-in applicant; idle and absolute limits as for members. */
export async function resolve(token) {
  const session = token && await selectOne(`SELECT s.id, s.expires_at, s.revoked_at, TIMESTAMPDIFF(SECOND, s.last_seen_at, NOW(3)) AS idle_seconds,
      a.id AS account_id, a.email, a.phone, a.full_name, a.status, a.must_change_password
    FROM auth_sessions s JOIN applicant_accounts a ON a.id = s.subject_id WHERE s.token_hash = :hash AND s.realm = 'applicant'`, { hash: sha256(token) });
  if (!session || session.revokedAt || session.status !== 'active') throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Please sign in to continue.');
  if (new Date(session.expiresAt) <= new Date() || session.idleSeconds > config.session.idleMinutes.applicant * 60) {
    await run('UPDATE auth_sessions SET revoked_at = NOW(3) WHERE id = :id', { id: session.id });
    throw new AppError(401, 'SESSION_EXPIRED', 'Your session has expired. Please sign in again.');
  }
  if (session.idleSeconds > 30) await run('UPDATE auth_sessions SET last_seen_at = NOW(3) WHERE id = :id', { id: session.id });
  return { sessionId: session.id, accountId: session.accountId, email: session.email, phone: session.phone, fullName: session.fullName, mustChangePassword: Boolean(Number(session.mustChangePassword)) };
}

export const me = ({ email, phone, fullName, mustChangePassword }) => ({ email, phone, fullName, mustChangePassword });

export async function logout(applicant, context) {
  await run('UPDATE auth_sessions SET revoked_at = NOW(3) WHERE id = :id AND revoked_at IS NULL', { id: applicant.sessionId });
  await log(applicant, 'logout', context);
}

export async function changePassword(applicant, { currentPassword, newPassword }, context) {
  const { passwordHash } = await selectOne('SELECT password_hash FROM applicant_accounts WHERE id = :id', { id: applicant.accountId });
  if (!(await verifyPassword(currentPassword, passwordHash))) throw invalid('currentPassword', 'Current password is incorrect');
  const problems = passwordProblems(newPassword);
  if (problems.length) throw invalid('newPassword', `Use ${problems.join(', ')}`);
  if (await verifyPassword(newPassword, passwordHash)) throw invalid('newPassword', 'Choose a password different from the current one');
  await run('UPDATE applicant_accounts SET password_hash = :hash, must_change_password = 0, version = version + 1 WHERE id = :id', { hash: await hashPassword(newPassword), id: applicant.accountId });
  await run("UPDATE auth_sessions SET revoked_at = NOW(3) WHERE realm = 'applicant' AND subject_id = :id AND id <> :sessionId AND revoked_at IS NULL", { id: applicant.accountId, sessionId: applicant.sessionId });
  await log(applicant, 'password_change', context);
}

export async function updateProfile(applicant, { phone }, context) {
  await run('UPDATE applicant_accounts SET phone = :phone, version = version + 1 WHERE id = :id', { phone, id: applicant.accountId });
  await log(applicant, 'update', context, { before: { phone: applicant.phone }, after: { phone } });
  return { ...me(applicant), phone };
}

/** AD16 — the office opens the portal for an applicant: a one-time password, shown once and never stored in clear. */
export async function issuePassword(applicationId, actor) {
  const account = await selectOne('SELECT ac.id, ac.email, ac.full_name, ac.status, a.status AS application_status FROM admission_applications a JOIN applicant_accounts ac ON ac.id = a.applicant_account_id WHERE a.id = :applicationId', { applicationId });
  if (!account) throw notFound('Application not found');
  if (account.status !== 'active') throw conflict('This applicant account is closed.');
  const password = `N${randomBytes(6).toString('hex')}Q7`;
  await run('UPDATE applicant_accounts SET password_hash = :hash, must_change_password = 1, failed_login_count = 0, locked_until = NULL, version = version + 1 WHERE id = :id', { hash: await hashPassword(password), id: account.id });
  await run("UPDATE auth_sessions SET revoked_at = NOW(3) WHERE realm = 'applicant' AND subject_id = :id AND revoked_at IS NULL", { id: account.id });
  await audit({ userId: actor.userId, action: 'reset_password', entityType: 'applicant_account', entityId: account.id, after: { applicationId }, context: actor.context });
  return { email: account.email, fullName: account.fullName, password };
}

/* ---------- Results an applicant may see (AD19) — shared with the public results page (AD21) ---------- */

const VENUE = "LEFT JOIN rooms r ON r.id = x.room_id LEFT JOIN buildings b ON b.id = r.building_id";
async function publishedResults(applicationId) {
  const [tests, merit] = await Promise.all([
    select(`SELECT s.test_name, s.starts_at, s.duration_min, s.status AS session_status, x.roll_no, x.seat_no, x.attendance, x.marks, r.code AS room_code, r.name AS room_name, b.name AS building_name
      FROM (SELECT tc.*, tc.seat_room_id AS room_id FROM admission_test_candidates tc WHERE tc.application_id = :applicationId) x JOIN admission_test_sessions s ON s.id = x.session_id ${VENUE}
      WHERE s.status IN ('roll_slips_published', 'marks_entered', 'marks_verified', 'results_published') ORDER BY s.starts_at DESC`, { applicationId }, ['marks']),
    select(`SELECT p.code AS program_code, p.name AS program_name, q.name AS quota_name, mr.run_no, mr.published_at, e.position, e.aggregate, e.decision
      FROM merit_list_entries e JOIN merit_runs mr ON mr.id = e.merit_run_id AND mr.status = 'published' JOIN admission_cycle_programs cp ON cp.id = mr.cycle_program_id
      JOIN programs p ON p.id = cp.program_id JOIN quota_types q ON q.id = mr.quota_type_id WHERE e.application_id = :applicationId ORDER BY mr.id DESC`, { applicationId }, ['aggregate']),
  ]);
  return {
    tests: tests.map(({ sessionStatus, attendance, marks, ...test }) => {
      const published = sessionStatus === 'results_published';
      return { ...test, isPublished: published, attendance: published ? attendance : null, marks: published ? marks : null };
    }),
    merit,
  };
}

/** AD21 — roll number and CNIC → what is published. */
export async function publicResults({ rollNo, cnic }) {
  const candidate = await selectOne(`SELECT a.id, a.application_no, JSON_UNQUOTE(JSON_EXTRACT(a.personal, '$.fullName')) AS full_name FROM admission_test_candidates tc
    JOIN admission_test_sessions s ON s.id = tc.session_id AND s.status IN ('roll_slips_published', 'marks_entered', 'marks_verified', 'results_published')
    JOIN admission_applications a ON a.id = tc.application_id WHERE tc.roll_no = :rollNo AND JSON_UNQUOTE(JSON_EXTRACT(a.personal, '$.cnic')) = :cnic LIMIT 1`, { rollNo, cnic });
  if (!candidate) throw notFound('No candidate has this roll number and CNIC.');
  const { tests, merit } = await publishedResults(candidate.id);
  return { applicationNo: candidate.applicationNo, fullName: candidate.fullName, tests: tests.map(({ roomCode: _room, roomName: _name, buildingName: _building, seatNo: _seat, ...test }) => test), merit };
}

/* ---------- Applications ---------- */

const CLOSED = ['enrolled', 'withdrawn', 'ineligible', 'offer_declined', 'offer_expired'];
const mine = async (applicant, publicId) => {
  const row = await selectOne('SELECT id, public_id, status FROM admission_applications WHERE public_id = :publicId AND applicant_account_id = :accountId', { publicId, accountId: applicant.accountId });
  if (!row) throw notFound('Application not found');
  return row;
};

/** AD17–AD20 — the one next thing the applicant can do, most urgent first. */
function nextStep(app) {
  const unpaid = (kind) => app.challans.find((row) => row.kind === kind && row.status === 'unpaid');
  const offer = app.offers.find((row) => row.status === 'issued');
  if (app.status === 'enrolled') return { key: 'enrolled' };
  if (app.status === 'correction_requested') return { key: 'correct' };
  if (offer) return { key: 'offer', dueAt: offer.expiresAt };
  if (app.status === 'offer_accepted' && unpaid('admission')) return { key: 'pay_admission', voucherNo: unpaid('admission').voucherNo, dueAt: unpaid('admission').dueOn };
  if (CLOSED.includes(app.status)) return { key: 'closed' };
  if (unpaid('processing')) return { key: 'pay_processing', voucherNo: unpaid('processing').voucherNo, dueAt: unpaid('processing').dueOn };
  const rejected = app.documents.find((row) => row.status === 'rejected' && row.canUpload);
  if (rejected) return { key: 'replace_document', name: rejected.name };
  const missing = app.documents.filter((row) => row.isMandatory && row.status === 'pending' && !row.hasFile && row.canUpload).length;
  if (missing) return { key: 'upload_documents', count: missing };
  const test = app.tests.find((row) => !row.isPublished && new Date(row.startsAt) > new Date());
  if (test) return { key: 'print_slip', dueAt: test.startsAt };
  return { key: 'wait' };
}

async function load(id) {
  const app = await selectOne(`SELECT a.id, a.public_id, a.application_no, a.channel, a.status, a.fee_status, a.is_international, a.submitted_at, a.personal, a.guardian,
      c.name AS cycle_name, c.closes_at, c.test_date, c.merit_list_date, st.registration_no
    FROM admission_applications a JOIN admission_cycles c ON c.id = a.cycle_id LEFT JOIN students st ON st.application_id = a.id WHERE a.id = :id`, { id });
  app.personal = json(app.personal, {}); app.guardian = json(app.guardian, {});
  if (typeof app.personal.address === 'object') app.personal.address = app.personal.address?.current ?? '';
  const open = !CLOSED.includes(app.status);
  const [qualifications, preferences, documents, challans, complaints, events, results, interviews, offers] = await Promise.all([
    select('SELECT level, board_university, institution, passing_year, roll_no, total_marks, obtained_marks, percent FROM admission_application_qualifications WHERE application_id = :id ORDER BY passing_year, id', { id }, ['totalMarks', 'obtainedMarks', 'percent']),
    select(`SELECT ap.preference_order, p.code AS program_code, p.name AS program_name, q.name AS quota_name FROM admission_application_preferences ap JOIN admission_cycle_programs cp ON cp.id = ap.cycle_program_id
      JOIN programs p ON p.id = cp.program_id JOIN quota_types q ON q.id = ap.quota_type_id WHERE ap.application_id = :id ORDER BY ap.preference_order`, { id }),
    select(`SELECT d.id, t.code, t.name, t.is_mandatory, t.accepted_mime, d.status, d.remarks, d.is_public_remark, f.original_name, f.created_at AS uploaded_at FROM admission_application_documents d JOIN admission_document_types t ON t.id = d.document_type_id
      LEFT JOIN files f ON f.id = d.file_id WHERE d.application_id = :id ORDER BY t.is_mandatory DESC, t.id`, { id }),
    publicChallans(id), publicGrievances(id), publicEvents(id), publishedResults(id),
    select(`SELECT p.name AS program_name, x.scheduled_at, x.duration_min, x.online_link, x.status, r.code AS room_code, r.name AS room_name, b.name AS building_name FROM admission_interviews x
      JOIN admission_cycle_programs cp ON cp.id = x.cycle_program_id JOIN programs p ON p.id = cp.program_id ${VENUE} WHERE x.application_id = :id ORDER BY x.scheduled_at`, { id }),
    select(`SELECT o.public_id, o.offer_no, o.status, o.expires_at, o.created_at AS issued_at, p.code AS program_code, p.name AS program_name, q.name AS quota_name FROM admission_offers o
      JOIN admission_cycle_programs cp ON cp.id = o.cycle_program_id JOIN programs p ON p.id = cp.program_id JOIN quota_types q ON q.id = o.quota_type_id WHERE o.application_id = :id ORDER BY o.id DESC`, { id }),
  ]);
  const { id: _id, ...rest } = app;
  const result = {
    ...rest, qualifications, preferences, challans, complaints, events, interviews, offers, ...results,
    documents: documents.map(({ remarks, isPublicRemark, acceptedMime, originalName, ...row }) => ({
      ...row, accept: json(acceptedMime, []), hasFile: Boolean(originalName), originalName, remarks: isPublicRemark ? remarks : null, canUpload: open && row.status !== 'verified',
    })),
    can: { correct: app.status === 'correction_requested', withdraw: open },
  };
  return { ...result, next: nextStep(result) };
}

export async function getApplication(applicant, publicId) {
  const { id } = await mine(applicant, publicId);
  await expireOverdueOffers();
  return load(id);
}

export async function dashboard(applicant) {
  await expireOverdueOffers();
  const rows = await select('SELECT id, cycle_id FROM admission_applications WHERE applicant_account_id = :accountId ORDER BY submitted_at DESC, id DESC', { accountId: applicant.accountId });
  const [options, ...applications] = await Promise.all([applyOptions(), ...rows.map((row) => load(row.id))]);
  const cycle = options.cycle && !rows.some((row) => Number(row.cycleId) === Number(options.cycle.id)) ? { name: options.cycle.name, closesAt: options.cycle.closesAt, programs: options.programs.length } : null;
  return {
    openCycle: cycle,
    applications: applications.map(({ publicId, applicationNo, status, feeStatus, channel, cycleName, submittedAt, preferences, events, next, registrationNo, documents }) => ({
      publicId, applicationNo, status, feeStatus, channel, cycleName, submittedAt, next, registrationNo, programs: preferences.map((row) => row.programName),
      documentsVerified: documents.filter((row) => row.status === 'verified').length, documentsTotal: documents.length, lastEvent: events.at(-1) ?? null,
    })),
  };
}

export async function submit(applicant, input, context) {
  const { id } = await createApplication({ ...input, personal: { ...input.personal, email: applicant.email } }, { channel: 'online', accountId: applicant.accountId, actor: actorOf(applicant, context) });
  return load(id);
}

/** AD18 — the CNIC, the email and the programmes stay as they were sent. */
export async function correct(applicant, publicId, { personal, guardian, qualifications, isInternational }, context) {
  const { id, status } = await mine(applicant, publicId);
  if (status !== 'correction_requested') throw conflict('The admissions office has not asked for a correction.');
  await sequelize.transaction(async (transaction) => {
    const [row] = await sequelize.query('SELECT personal FROM admission_applications WHERE id = :id FOR UPDATE', { replacements: { id }, type: QueryTypes.SELECT, transaction });
    const before = json(row.personal, {});
    await run('UPDATE admission_applications SET personal = :personal, guardian = :guardian, is_international = :international, version = version + 1 WHERE id = :id',
      { id, personal: JSON.stringify({ ...before, ...personal, cnic: before.cnic, email: before.email }), guardian: JSON.stringify(guardian), international: isInternational ? 1 : 0 }, transaction);
    await run('DELETE FROM admission_application_qualifications WHERE application_id = :id', { id }, transaction);
    for (const q of qualifications) {
      await run(`INSERT INTO admission_application_qualifications (application_id, level, board_university, institution, passing_year, roll_no, total_marks, obtained_marks, percent)
        VALUES (:id, :level, :boardUniversity, :institution, :passingYear, :rollNo, :totalMarks, :obtainedMarks, :percent)`,
      { id, ...q, rollNo: q.rollNo || null, percent: Math.round((q.obtainedMarks / q.totalMarks) * 10000) / 100 }, transaction);
    }
  });
  await audit({ realm: 'applicant', action: 'correct', entityType: 'admission_application', entityId: id, after: { by: 'applicant' }, context });
  return load(id);
}

export async function resubmit(applicant, publicId, { note }, context) {
  const { id } = await mine(applicant, publicId);
  await changeApplicationStatus(id, 'resubmit', { note: note || 'Corrected by the applicant.', isPublic: true }, actorOf(applicant, context));
  return load(id);
}

export async function withdraw(applicant, publicId, { reason }, context) {
  const { id } = await mine(applicant, publicId);
  await changeApplicationStatus(id, 'withdraw', { note: reason, isPublic: true }, actorOf(applicant, context));
  return load(id);
}

export async function complain(applicant, publicId, input, context) {
  const { id } = await mine(applicant, publicId);
  await createGrievance({ id }, input, { userId: null, context });
  return load(id);
}

/** AD17 — replaces the scan of one document; a rejected one goes back to the queue. */
export async function uploadDocument(applicant, publicId, documentId, file, context) {
  const { id, status } = await mine(applicant, publicId);
  const document = await selectOne('SELECT d.id, d.file_id, d.status, t.name, t.accepted_mime FROM admission_application_documents d JOIN admission_document_types t ON t.id = d.document_type_id WHERE d.id = :documentId AND d.application_id = :id', { documentId, id });
  if (!document) throw notFound('Document not found');
  if (document.status === 'verified') throw conflict('This document is already verified.');
  if (CLOSED.includes(status)) throw conflict('This application is closed.');
  const fileId = await storePrivateFile(file, { folder: 'admission-documents', ownerType: 'admission_document', accept: json(document.acceptedMime, undefined) });
  const affected = await run("UPDATE admission_application_documents SET file_id = :fileId, status = 'pending', reviewer_id = NULL, remarks = NULL, is_public_remark = 0, version = version + 1 WHERE id = :documentId AND status <> 'verified'", { fileId, documentId });
  if (!affected) { await removePrivateFile(fileId); throw conflict('This document was verified in the meantime.'); }
  await removePrivateFile(document.fileId);
  await audit({ realm: 'applicant', action: 'upload', entityType: 'admission_application_document', entityId: documentId, after: { document: document.name }, context });
  return load(id);
}

const fileOf = async (where, replacements) => {
  const file = await selectOne(`SELECT f.path, f.mime FROM admission_application_documents d JOIN admission_applications a ON a.id = d.application_id JOIN files f ON f.id = d.file_id WHERE d.id = :documentId AND ${where}`, replacements);
  if (!file) throw notFound('File not found');
  return file;
};
export const documentFile = (applicant, publicId, documentId) => fileOf('a.public_id = :publicId AND a.applicant_account_id = :accountId', { documentId, publicId, accountId: applicant.accountId });
export const officeDocumentFile = (applicationId, documentId) => fileOf('a.id = :applicationId', { documentId, applicationId });

/** AD20 — accept or decline in time. */
export async function answerOffer(applicant, publicId, action, { reason }, context) {
  await expireOverdueOffers();
  const offer = await selectOne('SELECT o.id, o.status, o.application_id FROM admission_offers o JOIN admission_applications a ON a.id = o.application_id WHERE o.public_id = :publicId AND a.applicant_account_id = :accountId', { publicId, accountId: applicant.accountId });
  if (!offer) throw notFound('Offer not found');
  if (offer.status === 'expired') throw conflict('The last day of this offer has passed. Please contact the admissions office.');
  await updateOffer(offer.id, action, { reason }, actorOf(applicant, context));
  return load(offer.applicationId);
}

/** The bank voucher of one of the applicant's own challans. */
export async function voucher(applicant, voucherNo) {
  const row = await selectOne(`SELECT i.payer_id FROM challans v JOIN invoices i ON i.id = v.invoice_id JOIN admission_applications a ON a.id = i.payer_id
    WHERE v.challan_no = :voucherNo AND i.payer_type = 'applicant' AND a.applicant_account_id = :accountId`, { voucherNo, accountId: applicant.accountId });
  if (!row) throw notFound('Voucher not found');
  return voucherPrintData(voucherNo, { applicationId: row.payerId });
}
