# HR backend status

The HR backend is implemented in the active `src/` tree and mounted through `src/routes/hrRoutes.ts`. This replaces the earlier hand-off note that incorrectly described the module as a 12% prototype with no HTTP API.

## Implemented areas

- HR foundation, organization, access permissions, employee records, qualifications and eligibility, appointments, recruitment, teaching assignments and workload, leave, attendance, appraisal, payroll, reports, and notifications.
- HR migrations 100–117 are registered in `src/db/hrMigrations.ts` and included by the main migration runner.
- HR endpoints are mounted under both `/api/v1` and `/api`; route-specific access checks and the HR error handler are registered in the HR router.
- Teaching assignments and workload connect to academic course-offering sections. The section joins use `course_offering_sections.offering_id`.

## Verification and integration notes

- Use `npm run type-check`, `npm run lint`, and `npm test` from the backend directory for local validation.
- `npm run migrate:status` reports applied migrations for the configured database. Run migrations against the intended database before using newly added endpoints.
- The frontend still needs API integration; its HR pages currently use demo/local state. Frontend behavior is not evidence that the HR database workflows work.
- Validate authenticated HR role/permission workflows with test accounts in a non-production environment before deployment. An unauthenticated route check alone does not verify end-to-end authorization or business workflows.

Endpoint details are maintained with the HR route and controller implementations under `src/routes/hr/` and `src/controllers/hr/`. The old continuation prompt was removed because it described an unimplemented module and pointed to API documentation that is not present.
