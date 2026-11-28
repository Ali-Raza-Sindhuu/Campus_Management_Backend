import { Op, QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { claimJob, withTransaction } from '../../lib/concurrency.js';
import { AcademicCalendarEvent } from '../../models/index.js';
import { StudentAttendanceSession } from '../../models/studentRegistration.js';
import { attendanceSummary as liveAttendanceSummary } from '../attendanceAssessmentService.js';

const DAY_INDEX: Record<string, number> = {
  SUNDAY: 0,
  MONDAY: 1,
  TUESDAY: 2,
  WEDNESDAY: 3,
  THURSDAY: 4,
  FRIDAY: 5,
  SATURDAY: 6,
};

export interface AttendanceSummaryHook {
  studentUserId: number;
  sectionId: number;
  totalSessions: number;
  attended: number;
  absent: number;
  late: number;
  excused: number;
  percentage: number;
}

export async function getAttendanceSummary(
  studentUserId: number,
  sectionId: number,
): Promise<AttendanceSummaryHook> {
  const summary = await liveAttendanceSummary(studentUserId, sectionId);
  return { studentUserId, sectionId, totalSessions: Number(summary.totalSessions), attended: Number(summary.attended), absent: Number(summary.absent), late: Number(summary.late), excused: Number(summary.excused), percentage: Number(summary.percentage) };
}

interface SlotRow {
  id: number;
  semesterId: number;
  sectionId: number;
  dayOfWeek: string;
  startTime: string;
  endTime: string;
  classType: 'LECTURE' | 'LAB' | 'TUTORIAL';
  roomId: number | null;
  employeeId: number | null;
}

export async function generateAttendanceSessions(input: {
  semesterId: number;
  sectionId?: number;
  periodKey?: string;
}): Promise<{ claimed: boolean; created: number; skippedHolidays: number }> {
  if (!input.sectionId) {
    const claimed = await claimJob(
      'attendance-sessions-generate',
      input.periodKey ?? `sem:${input.semesterId}`,
    );
    if (!claimed) {
      return { claimed: false, created: 0, skippedHolidays: 0 };
    }
  }

  const classesEvent = await AcademicCalendarEvent.findOne({
    where: { semesterId: input.semesterId, windowType: 'CLASSES' },
    order: [['startsAt', 'ASC']],
  });
  if (!classesEvent) {
    return { claimed: true, created: 0, skippedHolidays: 0 };
  }

  const holidays = await AcademicCalendarEvent.findAll({
    where: {
      semesterId: input.semesterId,
      eventType: { [Op.in]: ['HOLIDAY', 'BREAK'] },
    },
  });

  const isHoliday = (dateStr: string): boolean => {
    const d = new Date(`${dateStr}T12:00:00Z`).getTime();
    return holidays.some((h) => {
      const s = new Date(h.startsAt).toISOString().slice(0, 10);
      const e = new Date(h.endsAt).toISOString().slice(0, 10);
      return dateStr >= s && dateStr <= e && Number.isFinite(d);
    });
  };

  const slots = await sequelize.query<SlotRow>(
    `SELECT ats.id, ats.semester_id AS semesterId, si.section_id AS sectionId,
            ats.day_of_week AS dayOfWeek, ats.start_time AS startTime, ats.end_time AS endTime,
            ats.class_type AS classType, ats.room_id AS roomId, si.employee_id AS employeeId
     FROM academic_timetable_slots ats
     JOIN section_instructors si ON si.id = ats.section_instructor_id
     WHERE ats.semester_id = :semesterId
       AND ats.status <> 'CANCELLED'
       AND si.status <> 'CANCELLED'
       ${input.sectionId ? 'AND si.section_id = :sectionId' : ''}`,
    {
      replacements: {
        semesterId: input.semesterId,
        ...(input.sectionId ? { sectionId: input.sectionId } : {}),
      },
      type: QueryTypes.SELECT,
    },
  );

  const startDate = new Date(classesEvent.startsAt);
  const endDate = new Date(classesEvent.endsAt);
  startDate.setUTCHours(0, 0, 0, 0);
  endDate.setUTCHours(0, 0, 0, 0);

  let created = 0;
  let skippedHolidays = 0;

  await withTransaction(async (tx) => {
    for (
      const cur = new Date(startDate);
      cur.getTime() <= endDate.getTime();
      cur.setUTCDate(cur.getUTCDate() + 1)
    ) {
      const dateStr = cur.toISOString().slice(0, 10);
      const dow = cur.getUTCDay();
      const matchingSlots = slots.filter((s) => DAY_INDEX[s.dayOfWeek] === dow);
      if (matchingSlots.length === 0) continue;

      if (isHoliday(dateStr)) {
        skippedHolidays += matchingSlots.length;
        continue;
      }

      for (const slot of matchingSlots) {
        const [, affected] = await sequelize.query(
          `INSERT IGNORE INTO student_attendance_sessions
           (semester_id, section_id, timetable_slot_id, session_date, start_time, end_time, class_type, room_id, employee_id, status, created_at, updated_at)
           VALUES (:semesterId, :sectionId, :timetableSlotId, :sessionDate, :startTime, :endTime, :classType, :roomId, :employeeId, 'SCHEDULED', NOW(), NOW())`,
          {
            replacements: {
              semesterId: slot.semesterId,
              sectionId: slot.sectionId,
              timetableSlotId: slot.id,
              sessionDate: dateStr,
              startTime: slot.startTime,
              endTime: slot.endTime,
              classType: slot.classType,
              roomId: slot.roomId,
              employeeId: slot.employeeId,
            },
            type: QueryTypes.INSERT,
            transaction: tx,
          },
        );
        if (Number(affected) > 0) created += 1;
      }
    }
  });

  return { claimed: true, created, skippedHolidays };
}

export async function listSectionAttendanceSessions(sectionId: number) {
  return StudentAttendanceSession.findAll({
    where: { sectionId },
    order: [
      ['sessionDate', 'ASC'],
      ['startTime', 'ASC'],
    ],
  });
}
