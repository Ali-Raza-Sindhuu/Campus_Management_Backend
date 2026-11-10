# Student Course Registration, Waitlisting, and Progression API

All routes are available under `/api/v1` and `/api`. Responses adhere strictly to the standardized envelope `{ success, message, data, errors? }`. Student endpoints require the HTTP-only authenticated cookie session with `STUDENT` role. Administrative endpoints require `ADMIN` or `SUPER_ADMIN` role.

## Endpoints Summary

### Course Registration & Waitlist

| Method | Route | Access | Purpose |
|---|---|---|---|
| GET | `/student/registration/offerings?semesterId=:id` | Student | Browse open offerings and sections in a semester with live seat and waitlist counts |
| GET | `/admin/registrations/offerings?semesterId=:id` | Admin | Browse open offerings and sections with enrollment/capacity metrics |
| POST | `/student/registrations` | Student | Register for a course section. Enforces active cohort, curriculum, seat capacity, prerequisites, corequisites, and credit overload limits |
| GET | `/student/registrations?semesterId=:id` | Student | List authenticated student's registrations and waitlist statuses |
| DELETE | `/student/registrations/:id` | Student | Drop a registered or waitlisted course. Automatically promotes the next waitlisted student if a seat opens |
| POST | `/admin/registrations` | Admin | Register a student on their behalf. Supports authorized `overrideApproved` and `overrideReason` for credit overload |
| GET | `/admin/students/:studentId/registrations` | Admin | View a student's registrations across semesters |
| DELETE | `/admin/registrations/:id` | Admin | Administrative drop with waitlist auto-promotion |
| POST | `/admin/registrations/waitlist/:id/promote` | Admin | Manually promote a waitlisted registration to active registered status |
| POST | `/admin/registrations/:id/grade` | Admin | Record final grade, grade points, and pass/fail outcome for a course registration attempt |

### Progression & Completion Checking

| Method | Route | Access | Purpose |
|---|---|---|---|
| POST | `/admin/students/:studentId/progressions/evaluate` | Admin | Calculate semester GPA, cumulative CGPA (with course repeat replacement), and progression standing (`PROGRESSED`, `PROBATION`, `SUSPENDED`) |
| GET | `/admin/students/:studentId/progressions` | Admin | List academic progression history for a student |
| GET | `/student/progressions` | Student | View own semester-by-semester progression record and standing |
| GET | `/admin/students/:studentId/completion-check` | Admin | Evaluate student's full academic record against programme credit and curriculum requirements, reporting missing courses/credits |
| GET | `/student/completion-check` | Student | Check own degree completion readiness |

## Request Payloads

### Student Register
```json
{
  "offeringId": 1,
  "sectionId": 1,
  "allowWaitlist": true
}
```

### Admin Register (with Overload Override)
```json
{
  "studentUserId": 4,
  "offeringId": 2,
  "sectionId": 2,
  "allowWaitlist": false,
  "overrideApproved": true,
  "overrideReason": "Dean approved 20-credit overload for graduating semester"
}
```

### Record Course Grade
```json
{
  "grade": "A",
  "gradePoints": 4.0,
  "isPassing": true
}
```

### Evaluate Progression
```json
{
  "semesterId": 1
}
```
