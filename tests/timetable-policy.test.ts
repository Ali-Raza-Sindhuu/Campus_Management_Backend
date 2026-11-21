import { describe, expect, it } from 'vitest';
import { findTimetableConflict, type ExistingTimetableSlot, type TimetableCandidate } from '../src/services/academic/timetablePolicy.js';

const candidate: TimetableCandidate = {
  dayOfWeek: 'MONDAY',
  startTime: '09:00',
  endTime: '10:00',
  roomId: 4,
  employeeId: 8,
  offeringSectionId: 12,
};

const slot = (overrides: Partial<ExistingTimetableSlot> = {}): ExistingTimetableSlot => ({
  id: 1,
  dayOfWeek: 'MONDAY',
  startTime: '09:30',
  endTime: '10:30',
  roomId: 5,
  employeeId: 9,
  offeringSectionId: 13,
  ...overrides,
});

describe('timetable conflict policy', () => {
  it('rejects overlapping room, instructor, and section assignments', () => {
    expect(findTimetableConflict(candidate, [slot({ roomId: candidate.roomId })])).toEqual({ slotId: 1, resource: 'room' });
    expect(findTimetableConflict(candidate, [slot({ employeeId: candidate.employeeId })])).toEqual({ slotId: 1, resource: 'instructor' });
    expect(findTimetableConflict(candidate, [slot({ offeringSectionId: candidate.offeringSectionId })])).toEqual({ slotId: 1, resource: 'section' });
  });

  it('allows adjacent sessions and ignores the slot being edited', () => {
    expect(findTimetableConflict(candidate, [slot({ startTime: '10:00', endTime: '11:00', roomId: candidate.roomId })])).toBeNull();
    expect(findTimetableConflict(candidate, [slot({ roomId: candidate.roomId })], 1)).toBeNull();
  });

  it('does not report a conflict on another day', () => {
    expect(findTimetableConflict(candidate, [slot({ dayOfWeek: 'TUESDAY', roomId: candidate.roomId })])).toBeNull();
  });
});
