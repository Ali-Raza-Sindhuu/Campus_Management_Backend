import { z } from 'zod';
import { GRIEVANCE_CATEGORIES } from './grievances.service.js';

/** One application form for both channels — docs/12 P-04 and docs/13 A-305. */
export const walkInBody = z.object({
  cycleId: z.coerce.number().int().positive(),
  personal: z.object({
    fullName: z.string().trim().min(3).max(150), cnic: z.string().trim().regex(/^\d{5}-\d{7}-\d$/, 'Use the format 00000-0000000-0'),
    dateOfBirth: z.iso.date(), gender: z.enum(['male','female','other']), email: z.email().max(190), phone: z.string().trim().min(10).max(40),
    address: z.string().trim().min(5).max(300), city: z.string().trim().min(2).max(80),
  }),
  guardian: z.object({ name: z.string().trim().min(3).max(150), relation: z.string().trim().min(2).max(40), phone: z.string().trim().min(10).max(40), occupation: z.string().trim().max(80).optional().default('') }),
  isInternational: z.boolean().optional().default(false),
  preferences: z.array(z.object({ cycleProgramId: z.coerce.number().int().positive(), quotaTypeId: z.coerce.number().int().positive() })).min(1).max(3),
  qualifications: z.array(z.object({
    level: z.string().trim().min(2).max(30), boardUniversity: z.string().trim().min(2).max(150), institution: z.string().trim().min(2).max(190),
    passingYear: z.coerce.number().int().min(1980).max(2100), rollNo: z.string().trim().max(50).optional().default(''),
    totalMarks: z.coerce.number().positive(), obtainedMarks: z.coerce.number().nonnegative(),
  }).refine((row) => row.obtainedMarks <= row.totalMarks, { message: 'Obtained marks cannot exceed total marks', path: ['obtainedMarks'] })).min(1).max(4),
  feeStatus: z.enum(['paid','unpaid']).default('unpaid'), feeReference: z.string().trim().max(80).optional().default(''),
  note: z.string().trim().max(500).optional().default(''),
  documentsSeen: z.array(z.coerce.number().int().positive()).max(30).optional().default([]),
});
/** The form of an applicant who is signed in: no password. */
export const applicationBody = walkInBody.omit({ feeStatus: true, feeReference: true, note: true, documentsSeen: true });
export const onlineApplicationBody = applicationBody.extend({
  password: z.string().min(10, 'Use at least 10 characters').max(200)
    .regex(/[A-Z]/, 'Add an upper-case letter').regex(/[a-z]/, 'Add a lower-case letter').regex(/[0-9]/, 'Add a digit'),
  consent: z.literal(true, { error: 'Please confirm the declaration' }),
});
export const trackQuery = z.object({
  applicationNo: z.string().trim().min(5).max(30).transform((value) => value.toUpperCase()),
  cnic: z.string().trim().regex(/^\d{5}-\d{7}-\d$/, 'Use the format 00000-0000000-0'),
});

export const complaint = { category: z.enum(GRIEVANCE_CATEGORIES), description: z.string().trim().min(20, 'Write at least 20 characters').max(2000) };
