import { addDays, todayIso } from '../../people/services/dates.js';

export interface GeneratedCondition {
  conditionType: 'WORK_VISA' | 'WORK_PERMIT' | 'NOC' | 'POLICE_CLEARANCE' | 'HEC_EQUIVALENCE' | 'DOCUMENT_VERIFICATION' | 'MEDICAL_CLEARANCE' | 'OTHER';
  title: string;
  requiredBefore: 'ACTIVATION' | 'TEACHING_ASSIGNMENT' | 'PAYROLL';
  deadline: string;
}

export function generateForeignConditions(joiningDate: string | null | undefined): GeneratedCondition[] {
  const base = joiningDate ?? todayIso();
  return [
    {
      conditionType: 'WORK_VISA',
      title: 'Valid Work Visa / Entry Permit',
      requiredBefore: 'ACTIVATION',
      deadline: base,
    },
    {
      conditionType: 'NOC',
      title: 'Ministry / HEC NOC for Foreign National',
      requiredBefore: 'ACTIVATION',
      deadline: addDays(base, 30),
    },
    {
      conditionType: 'POLICE_CLEARANCE',
      title: 'Police Clearance Certificate',
      requiredBefore: 'TEACHING_ASSIGNMENT',
      deadline: addDays(base, 60),
    },
    {
      conditionType: 'HEC_EQUIVALENCE',
      title: 'HEC Equivalence Certificate for Foreign Degrees',
      requiredBefore: 'TEACHING_ASSIGNMENT',
      deadline: addDays(base, 90),
    },
  ];
}
