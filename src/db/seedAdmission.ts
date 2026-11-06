import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AdmissionSession, Program, ProgramAdmissionSession } from '../models/index.js';
import { finishDemoSeed, prepareDemoSeed } from './seedSafety.js';

const sessions = [
  { name: 'Fall 2026 (Illustrative)', academicYear: '2026-27', sessionType: 'FALL', applicationStartDate: '2026-03-01', applicationEndDate: '2026-08-31', status: 'CLOSED', isActive: true },
  { name: 'Spring 2027 (Illustrative)', academicYear: '2026-27', sessionType: 'SPRING', applicationStartDate: '2026-10-01', applicationEndDate: '2027-01-15', status: 'OPEN', isActive: true },
  { name: 'Fall 2027 (Illustrative)', academicYear: '2027-28', sessionType: 'FALL', applicationStartDate: '2027-03-01', applicationEndDate: '2027-08-31', status: 'UPCOMING', isActive: true },
] as const;

const offerings = [
  { session: 'Spring 2027 (Illustrative)', code: 'BSCS', fee: 5000, seats: 120, requiredQualifications: ['MATRIC', 'INTERMEDIATE'] },
  { session: 'Spring 2027 (Illustrative)', code: 'BSSE', fee: 5000, seats: 100, requiredQualifications: ['MATRIC', 'INTERMEDIATE'] },
  { session: 'Spring 2027 (Illustrative)', code: 'BBA01', fee: 4500, seats: 100, requiredQualifications: ['MATRIC', 'INTERMEDIATE'] },
  { session: 'Spring 2027 (Illustrative)', code: 'MSCS', fee: 7500, seats: 40, requiredQualifications: ['PREVIOUS'] },
  { session: 'Fall 2027 (Illustrative)', code: 'BSCS', fee: 5500, seats: 120, requiredQualifications: ['MATRIC', 'INTERMEDIATE'] },
  { session: 'Fall 2027 (Illustrative)', code: 'BSSE', fee: 5500, seats: 100, requiredQualifications: ['MATRIC', 'INTERMEDIATE'] },
] as const;

export async function seedAdmissionData(): Promise<{ sessions: number; offerings: number }> {
  const sessionRows = new Map<string, AdmissionSession>();
  const illustrativeDocumentRequirements = [
    { documentType: 'PHOTOGRAPH', required: true },
    { documentType: 'SIGNATURE', required: true },
    { documentType: 'MATRIC_CERTIFICATE', required: true },
    { documentType: 'INTERMEDIATE_CERTIFICATE', required: true },
  ];
  for (const item of sessions) {
    const [row] = await AdmissionSession.findOrCreate({ where: { name: item.name }, defaults: item });
    sessionRows.set(item.name, row);
  }
  for (const item of offerings) {
    const session = sessionRows.get(item.session);
    const program = await Program.findOne({ where: { code: item.code } });
    if (!session || !program) throw new Error(`Missing admission seed dependency for ${item.code}/${item.session}`);
    const [offering] = await ProgramAdmissionSession.findOrCreate({
      where: { programId: program.id, admissionSessionId: session.id },
      defaults: {
        programId: program.id,
        admissionSessionId: session.id,
        applicationFee: item.fee,
        availableSeats: item.seats,
        minimumPercentage: 50,
        eligibilityDescription: 'Illustrative development data; replace with university-approved requirements.',
        requiredQualifications: [...item.requiredQualifications],
        requiredDocuments: illustrativeDocumentRequirements,
        isAvailable: session.status === 'OPEN',
      },
    });
    if (!offering.requiredQualifications?.length || !offering.requiredDocuments?.length) {
      await offering.update({
        minimumPercentage: offering.minimumPercentage ?? 50,
        eligibilityDescription: offering.eligibilityDescription ?? 'Illustrative development data; replace with university-approved requirements.',
        requiredQualifications: offering.requiredQualifications?.length ? offering.requiredQualifications : [...item.requiredQualifications],
        requiredDocuments: offering.requiredDocuments?.length ? offering.requiredDocuments : illustrativeDocumentRequirements,
      });
    }
  }
  return { sessions: sessions.length, offerings: offerings.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await prepareDemoSeed();
  try { console.log(JSON.stringify(await seedAdmissionData())); } finally { await finishDemoSeed(); }
}
