import { describe, expect, it } from 'vitest';
import { vacancyPayload } from '../src/controllers/hr/recruitmentPublicController.js';

describe('public vacancy payload', () => {
  it('includes the requisition organization and publication details', () => {
    const vacancy = vacancyPayload({
      id: 12,
      requisition_number: 'REQ-TEST-2026-001',
      designation_title: 'Assistant Professor',
      department_name: 'Computer Science',
      academic_unit_name: 'Faculty of Computing',
      position_code: 'CS-AP-01',
      requested_positions: 2,
      employment_type: 'TENURE_TRACK',
      required_qualification: 'PhD\nRelevant degree',
      required_experience: 'Three years',
      required_skills: 'Teaching\nResearch',
      preferred_joining_date: '2027-01-15',
      application_closing_date: '2026-12-15',
      vacancy_requirements: 'Faculty vacancy',
      job_responsibilities: 'Teach\nResearch',
    });

    expect(vacancy).toMatchObject({
      slug: 'REQ-TEST-2026-001',
      title: 'Assistant Professor',
      department: 'Computer Science',
      facultyName: 'Faculty of Computing',
      positionCode: 'CS-AP-01',
      vacancyCount: 2,
      preferredJoiningDate: '2027-01-15',
      deadline: '2026-12-15',
      qualifications: ['PhD', 'Relevant degree'],
      experience: ['Three years'],
      requiredSkills: ['Teaching', 'Research'],
      responsibilities: ['Teach', 'Research'],
    });
  });

  it('uses the closing-date fallback and tolerates missing optional details', () => {
    const vacancy = vacancyPayload({
      id: 13,
      requisition_number: 'REQ-OTHER',
      designation_title: 'Lecturer',
      employment_type: 'PERMANENT',
      closes_on: '2026-12-20',
    });

    expect(vacancy.deadline).toBe('2026-12-20');
    expect(vacancy.facultyName).toBe('');
    expect(vacancy.positionCode).toBeNull();
    expect(vacancy.vacancyCount).toBe(0);
    expect(vacancy.requiredSkills).toEqual([]);
    expect(vacancy.preferredJoiningDate).toBe('');
  });
});
