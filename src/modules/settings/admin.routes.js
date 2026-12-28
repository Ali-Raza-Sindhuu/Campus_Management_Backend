import { Router } from 'express';
import { z } from 'zod';
import { config } from '../../config/env.js';
import { handle, ok } from '../../shared/http/response.js';
import { auditContext, requirePermission as needs } from '../identity/index.js';
import * as settings from './admin.service.js';

/** Settings admin API — /api/v1/admin/settings/* (docs/03, docs/13 §14.1). */
const text = (max) => z.string().trim().max(max).default('');
const must = (max, message) => z.string().trim().min(1, message).max(max);
const version = z.number().int().min(0);
const email = z.union([z.literal(''), z.email('Enter an email address').max(190)]).default('');
const url = z.string().trim().max(190).regex(/^$|^https?:\/\/[^\s"'<>]+$/, 'Start with https://').default('');
const coordinate = (limit) => z.preprocess((value) => (value === '' || value === null ? undefined : value), z.coerce.number().min(-limit).max(limit).optional());
const number = (min, max, label = 'Enter a number') => z.coerce.number(label).min(min, `At least ${min}`).max(max, `At most ${max}`);
const whole = (min, max) => number(min, max).int('Use a whole number');

const institution = z.object({
  version, name: must(190, 'Write the name'), shortName: must(40, 'Write the short name'), motto: text(190), tagline: text(255), about: text(6000), vision: text(3000), mission: text(3000), address: text(255), city: text(80), phone: text(40), email, admissionsEmail: email, website: url, hecCode: text(40),
  establishedYear: z.preprocess((value) => (value === '' || value === null ? undefined : value), whole(1800, 2100).optional()), latitude: coordinate(90), longitude: coordinate(180), socialLinks: z.object({ facebook: url, instagram: url, linkedin: url, youtube: url, x: url }),
});
const FACTS = {
  stats: z.object({ students: whole(0, 10_000_000), alumni: whole(0, 10_000_000), faculty: whole(0, 1_000_000), internationalPartners: whole(0, 100_000) }),
  highlights: z.array(z.object({ title: must(60, 'Write the title'), text: must(200, 'Write the text') })).min(1, 'Keep at least one').max(4),
  libraryHours: z.object({ weekdays: must(60, 'Write the hours'), saturday: must(60, 'Write the hours'), sunday: must(60, 'Write the hours') }),
};
const documents = z.object({ version, examSigner: must(80, 'Write the post'), slipNote: text(300), transcriptNote: text(300), idCardNote: text(220), idCardSigner: must(80, 'Write the post'), letterSigner: must(80, 'Write the post').default('Registrar') });
const rules = z.object({
  version, reason: z.string().trim().min(5, 'Say who decided this and when').max(300),
  creditLoad: z.object({ min: whole(1, 30), normalMax: whole(1, 30), overloadMax: whole(1, 36), overloadMinCgpa: number(0, 4) }), probationMaxCredits: whole(1, 30), lateRegistrationFee: whole(0, 1_000_000), withdrawWeeks: whole(1, 20),
  attendanceMinPercent: whole(0, 100), attendanceCondonePercent: whole(0, 50), maxPapersPerDay: whole(1, 5), gradeChangeDays: whole(1, 365), minGraduationCgpa: number(0, 4), probationCgpa: number(0, 4), dismissAfterProbations: whole(1, 10),
  deansListSgpa: number(0, 4), deansListMinCredits: whole(1, 30), maxFrozenTerms: whole(0, 10), maxExtraSemesters: whole(0, 12), idCardReissueFee: whole(0, 100_000), repeatGrades: z.array(z.enum(['F', 'D', 'D+', 'C-', 'C', 'C+', 'B-'])).min(1, 'Choose at least one').max(7), maxRepeatsPerCourse: whole(1, 10),
});

const actor = (request) => ({ userId: request.auth.userId, context: auditContext(request) });
export const settingsRouter = Router();
const route = (method, path, code, work, message) => settingsRouter[method](`/settings${path}`, needs(code), handle(async (request, response) => ok(response, await work(request), message)));

route('get', '/institution', 'settings.institution.view', settings.institution);
route('put', '/institution', 'settings.institution.update', (request) => settings.saveInstitution(institution.parse(request.body), actor(request)), 'Saved');
for (const [name, schema] of Object.entries(FACTS)) route('put', `/facts/${name}`, 'settings.institution.update', (request) => settings.saveFact(name, z.object({ version, value: schema }).parse(request.body), actor(request)), 'Saved');
route('get', '/numbers', 'settings.sequences.view', settings.numbers);
route('get', '/documents', 'settings.document-templates.view', settings.documentTexts);
route('put', '/documents', 'settings.document-templates.update', (request) => settings.saveDocumentTexts(documents.parse(request.body), actor(request)), 'Saved');
route('get', '/academic-rules', 'settings.system.view', async () => ({ ...await settings.academicRules(), session: { idleMinutes: config.session.idleMinutes ?? null, absoluteHours: config.session.absoluteHours } }));
route('put', '/academic-rules', 'settings.system.update', (request) => settings.saveAcademicRules(rules.parse(request.body), actor(request)), 'Rules saved');
