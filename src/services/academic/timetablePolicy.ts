export interface TimetableCandidate {
  semesterId?: number;
  dayOfWeek: string;
  startTime: string;
  endTime: string;
  roomId: number;
  employeeId: number;
  offeringSectionId: number;
  cohortSectionId?: number | null;
}

export interface ExistingTimetableSlot extends TimetableCandidate {
  id: number;
}

export interface TimetableConflict {
  slotId: number;
  resource: 'room' | 'instructor' | 'section' | 'cohort section';
}

export function findTimetableConflict(
  candidate: TimetableCandidate,
  existingSlots: ExistingTimetableSlot[],
  excludeId?: number,
): TimetableConflict | null {
  for (const slot of existingSlots) {
    if (candidate.semesterId != null && slot.semesterId != null && candidate.semesterId !== slot.semesterId) continue;
    if (slot.id === excludeId || slot.dayOfWeek !== candidate.dayOfWeek) continue;
    if (slot.startTime >= candidate.endTime || candidate.startTime >= slot.endTime) continue;
    if (slot.roomId === candidate.roomId) return { slotId: slot.id, resource: 'room' };
    if (slot.employeeId === candidate.employeeId) return { slotId: slot.id, resource: 'instructor' };
    if (slot.offeringSectionId === candidate.offeringSectionId) return { slotId: slot.id, resource: 'section' };
    if (candidate.cohortSectionId != null && slot.cohortSectionId === candidate.cohortSectionId) {
      return { slotId: slot.id, resource: 'cohort section' };
    }
  }
  return null;
}
