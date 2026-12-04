import assert from 'node:assert/strict';
import test from 'node:test';
import { config } from '../../../../config/env.js';
import { sequelize } from '../../../../db/connection.js';
import {
  CatalogPageError,
  pagePreview,
  publicShortCourse,
  publicShortCourses,
  publishedProgramSlugRedirect,
  publishedShortCourseSlugRedirect,
} from '../services/catalogPageService.js';
import { publicProgram, publicPrograms, publicProgramIdRedirect, transitionOffering } from '../services/academicPublishingService.js';
import { publicAdmissionApplyTarget } from '../services/publicAdmissionApplyTarget.js';
import {
  AcademicCatalogPage,
  AcademicCatalogPageSlugHistory,
  AcademicUnit,
  Course,
  DegreeLevel,
  Department,
  Program,
} from '../../../../models/index.js';
import { AdmissionInquiry } from '../../../admissions/index.js';
import { captureLead } from '../controllers/academicPublishingController.js';

const publishedCourse = {
  slug: 'data-literacy',
  title: 'Data Literacy',
  summary: 'Learn to work with data.',
  description: '<p>Build practical data skills.</p>',
  highlights: [{ title: 'Practical', text: 'Hands-on learning' }],
  careerOutcomes: ['Data fluency'],
  faqs: [{ question: 'Who is it for?', answer: 'Everyone.', position: 0 }],
  seoTitle: 'Data Literacy',
  seoDescription: 'Short course description',
  bannerPublicRef: null,
  courseCode: 'SC-101',
  courseName: 'Data Literacy',
  creditHours: 2,
  courseType: 'WORKSHOP',
  categoryName: 'Professional',
  departmentName: 'Continuing Education',
};

test('public short-course list filters and paginates only published active short courses without internal fields', async (context) => {
  context.mock.method(sequelize, 'query', async (sql, options) => {
    const replacements = (options?.replacements ?? {}) as Record<string, unknown>;
    assert.match(
      sql,
      /cp\.target_type = 'COURSE' AND cp\.status = 'PUBLISHED' AND cp\.is_short_course = 1/
    );
    assert.match(sql, /c\.is_short_course = 1 AND c\.is_active = 1 AND c\.status = 'ACTIVE'/);
    assert.equal(replacements.search, '%data%');
    assert.equal(replacements.categoryId, 4);
    assert.equal(replacements.departmentId, 9);
    if (sql.includes('COUNT(*) AS total')) return [{ total: 1 }];
    assert.equal(replacements.limit, 5);
    assert.equal(replacements.offset, 5);
    return [{ ...publishedCourse, id: 700, targetId: 31, status: 'PUBLISHED', createdBy: 88 }];
  });

  const result = await publicShortCourses({
    page: 2,
    pageSize: 5,
    search: 'data',
    categoryId: 4,
    departmentId: 9,
  });
  assert.equal(result.total, 1);
  assert.deepEqual(result.rows[0], {
    slug: 'data-literacy',
    title: 'Data Literacy',
    summary: 'Learn to work with data.',
    description: '<p>Build practical data skills.</p>',
    highlights: [{ title: 'Practical', text: 'Hands-on learning' }],
    careerOutcomes: ['Data fluency'],
    faqs: [{ question: 'Who is it for?', answer: 'Everyone.', position: 0 }],
    bannerUrl: null,
    seoTitle: 'Data Literacy',
    seoDescription: 'Short course description',
    course: {
      code: 'SC-101',
      name: 'Data Literacy',
      creditHours: 2,
      courseType: 'WORKSHOP',
      category: 'Professional',
      department: 'Continuing Education',
    },
  });
});

test('public short-course detail returns 404 for drafts and does not expose non-published rows', async (context) => {
  context.mock.method(sequelize, 'query', async (sql) => {
    assert.match(sql, /cp\.status = 'PUBLISHED'/);
    assert.match(sql, /c\.is_active = 1 AND c\.status = 'ACTIVE'/);
    return [];
  });

  await assert.rejects(
    publicShortCourse('draft-course'),
    (error: unknown) => error instanceof CatalogPageError && error.status === 404
  );
});

test('historical short-course slug redirects only to a currently published active short course', async (context) => {
  const course = { status: 'ACTIVE', isActive: true, isShortCourse: true } as Course;
  const page = {
    slug: 'data-literacy-updated',
    status: 'PUBLISHED',
    targetType: 'COURSE',
    isShortCourse: true,
    get(key: string) {
      return key === 'course' ? course : undefined;
    },
  } as unknown as AcademicCatalogPage;
  const historic = {
    get(key: string) {
      return key === 'catalogPage' ? page : undefined;
    },
  } as AcademicCatalogPageSlugHistory;
  context.mock.method(AcademicCatalogPageSlugHistory, 'findOne', async () => historic);

  assert.deepEqual(await publishedShortCourseSlugRedirect('data-literacy'), {
    redirectTo: 'data-literacy-updated',
  });
  course.isActive = false;
  assert.equal(await publishedShortCourseSlugRedirect('data-literacy'), null);
});

test('historical program slug redirects to the current published program slug', async (context) => {
  const page = { slug: 'physics-updated', status: 'PUBLISHED', targetType: 'PROGRAM' } as AcademicCatalogPage;
  const historic = {
    get(key: string) {
      return key === 'catalogPage' ? page : undefined;
    },
  } as AcademicCatalogPageSlugHistory;
  context.mock.method(AcademicCatalogPageSlugHistory, 'findOne', async () => historic);

  assert.deepEqual(await publishedProgramSlugRedirect('physics-old'), { redirectTo: 'physics-updated' });
  page.status = 'DRAFT';
  assert.equal(await publishedProgramSlugRedirect('physics-old'), null);
});

test('public program detail returns a configured apply URL for an open intake', async (context) => {
  const queries: string[] = [];
  context.mock.method(sequelize, 'query', async (sql) => {
    queries.push(sql);
    if (sql.includes('UPDATE academic_program_offerings SET status')) return [];
    if (sql.includes('SELECT cp.title, cp.slug')) {
      assert.match(sql, /cp\.status = 'PUBLISHED'/);
      return [
        {
          title: 'Computer Science',
          slug: 'computer-science',
          program_id: 42,
          banner_public_ref: 'banner-42',
          name: 'Computer Science',
          code: 'BSCS',
        },
      ];
    }
    if (sql.includes('SELECT cs.semester_number')) return [];
    if (sql.includes('SELECT s.id, s.name')) return [{ id: 12, name: 'Fall 2027' }];
    if (sql.includes('SELECT id, intake_semester_id')) {
      return [{ id: 77, intakeSemesterId: 12, status: 'PUBLISHED', windowStarted: 1, windowNotClosed: 1, hasSeats: 1 }];
    }
    return [];
  });

  const result = await publicProgram('computer-science');
  assert.deepEqual(result.applyTarget, {
    url: `${config.frontendOrigin.replace(/\/+$/, '')}/admissions/apply?programId=42&offeringId=77`,
    programId: 42,
    offeringId: 77,
    intakeId: 12,
  });
  assert.equal(result.applyDisabledReason, null);
  assert.equal(result.code, 'BSCS');
  assert.equal('program_id' in result, false);
  assert.equal(result.programId, 42);
  assert.equal(result.bannerUrl, '/api/v1/public/catalog/banners/banner-42');
  assert.deepEqual(result.intakes, [{ id: 12, name: 'Fall 2027' }]);
  assert.ok(queries.length >= 4);
});

test('closed window and full seats disable applications with explicit reasons', async (context) => {
  let offeringRows = [
    { id: 77, status: 'CLOSED', windowStarted: 1, windowNotClosed: 0, hasSeats: 1 },
  ];
  context.mock.method(sequelize, 'query', async () => offeringRows);

  assert.deepEqual(await publicAdmissionApplyTarget(42), {
    applyTarget: null,
    applyDisabledReason: 'APPLICATION_WINDOW_CLOSED',
  });

  offeringRows = [
    { id: 77, status: 'PUBLISHED', windowStarted: 1, windowNotClosed: 1, hasSeats: 0 },
  ];
  assert.deepEqual(await publicAdmissionApplyTarget(42), {
    applyTarget: null,
    applyDisabledReason: 'NO_SEATS_AVAILABLE',
  });
});

test('public program list applies server filters and pagination', async (context) => {
  context.mock.method(sequelize, 'query', async (sql, options) => {
    if (sql.includes('UPDATE academic_program_offerings SET status')) return [];
    if (sql.includes('COUNT(*) AS total')) return [{ total: 11 }];
    assert.match(sql, /apo\.status = 'PUBLISHED'/);
    assert.match(sql, /cp\.status = 'PUBLISHED'/);
    assert.match(sql, /p\.name LIKE :likeSearch OR p\.code LIKE :likeSearch/);
    assert.match(sql, /au\.code = :faculty OR au\.name = :faculty/);
    assert.match(sql, /dl\.code = :degreeLevel/);
    assert.match(sql, /s\.code = :intakeTerm OR s\.name = :intakeTerm/);
    assert.match(sql, /COALESCE\(p\.duration, CONCAT/);
    assert.match(sql, /cp\.title AS page_title/);
    assert.match(sql, /EXISTS \(/);
    const replacements = options?.replacements as Record<string, unknown>;
    assert.equal(replacements.search, 'physics');
    assert.equal(replacements.faculty, 'SCI');
    assert.equal(replacements.degreeLevel, 'BSC');
    assert.equal(replacements.intakeTerm, '2027F');
    assert.equal(replacements.duration, '4 years');
    assert.equal(replacements.limit, 5);
    assert.equal(replacements.offset, 5);
    assert.match(sql, /LIMIT :limit OFFSET :offset/);
    return [{ name: 'Physics', code: 'BSC-PHY', slug: 'physics', program_id: 3 }];
  });

  const result = await publicPrograms({
      search: 'physics',
      faculty: 'SCI',
      degreeLevel: 'BSC',
      intakeTerm: '2027F',
      duration: '4 years',
      page: 2,
      pageSize: 5,
      sort: '-name',
    });
  assert.deepEqual(result.rows, [{ name: 'Physics', code: 'BSC-PHY', slug: 'physics', program_id: 3 }]);
  assert.equal(result.total, 11);
});

test('program lead capture still requires a published active intake', async (context) => {
  const savedInquiries: Array<Record<string, unknown>> = [];
  context.mock.method(sequelize, 'query', async (sql) => {
    if (sql.includes('UPDATE academic_program_offerings SET status')) return [];
    assert.match(sql, /apo\.intake_semester_id = :intakeId AND apo\.status = 'PUBLISHED'/);
    return [{ programName: 'Physics', intakeName: 'Fall 2027' }];
  });
  context.mock.method(AdmissionInquiry, 'create', async (values) => {
    savedInquiries.push(values as Record<string, unknown>);
    return {
      get(key: string) {
        return key === 'reference' ? 'WEB-123' : 'NEW';
      },
    } as AdmissionInquiry;
  });
  let responseStatus = 200;
  let responseBody: unknown;
  const response = {
    status(code: number) {
      responseStatus = code;
      return this;
    },
    json(value: unknown) {
      responseBody = value;
      return this;
    },
  };
  const request = {
    body: {
      name: 'Test Applicant',
      email: 'person@example.edu',
      message: 'Please share program details.',
      programId: 42,
      intakeId: 12,
    },
  };
  await captureLead(request as never, response as never);
  assert.equal(responseStatus, 201);
  assert.equal(savedInquiries.length, 1);
  assert.match(String(savedInquiries[0].notes), /^Program: Physics/);
  assert.match(String(savedInquiries[0].notes), /Intake: Fall 2027/);
  assert.equal((responseBody as { success: boolean }).success, true);
});

test('numeric program IDs resolve to the canonical published slug', async (context) => {
  context.mock.method(sequelize, 'query', async (sql) => {
    assert.match(sql, /cp\.target_id = :programId/);
    return [{ slug: 'physics' }];
  });
  assert.deepEqual(await publicProgramIdRedirect(42), { redirectTo: 'physics' });
});

test('offering publish failure returns each failed guard condition', async (context) => {
  context.mock.method(sequelize, 'transaction', async (_options, callback) => callback({} as never));
  context.mock.method(sequelize, 'query', async (sql) => {
    if (sql.includes('SELECT * FROM academic_program_offerings WHERE id')) {
      return [{ id: 77, program_id: 42, status: 'MARKETING_REVIEW', seats: 0, application_close_date: '2020-01-01' }];
    }
    if (sql.includes('SELECT is_active FROM programs')) return [{ is_active: 0 }];
    if (sql.includes('SELECT cv.id')) return [];
    if (sql.includes('SELECT id FROM academic_catalog_pages')) return [];
    return [];
  });

  await assert.rejects(
    transitionOffering(77, 'PUBLISHED', 5),
    (error: unknown) => {
      const cause = error as { status?: number; errors?: Array<{ field: string }> };
      assert.equal(cause.status, 409);
      assert.deepEqual(cause.errors?.map((item) => item.field), ['program', 'curriculum', 'catalogPage', 'seats', 'applicationCloseDate']);
      return true;
    },
  );
});

test('unpublished programs are not publicly exposed, and the admin preview uses the same apply target', async (context) => {
  let applyQueries = 0;
  context.mock.method(sequelize, 'query', async (sql) => {
    if (sql.includes('UPDATE academic_program_offerings SET status')) return [];
    if (sql.includes('SELECT cp.title, cp.slug')) return [];
    applyQueries += 1;
    return [];
  });
  await assert.rejects(
    publicProgram('draft-program'),
    (error: unknown) =>
      error instanceof Error &&
      'status' in error &&
      Number((error as Error & { status: number }).status) === 404
  );
  assert.equal(applyQueries, 0);

  const page = {
    id: 1,
    targetType: 'PROGRAM',
    targetId: 42,
    slug: 'computer-science',
    title: 'Computer Science',
    summary: null,
    description: null,
    highlights: null,
    careerOutcomes: null,
    faqs: null,
    seoTitle: null,
    seoDescription: null,
    get(key: string) {
      return key === 'bannerFile' ? null : undefined;
    },
  } as unknown as AcademicCatalogPage;
  const program = {
    id: 42,
    name: 'Computer Science',
    departmentId: 9,
    degreeLevelId: null,
    duration: 4,
    totalCreditHours: 120,
    creditHours: 120,
  } as Program;
  context.mock.method(AcademicCatalogPage, 'findByPk', async () => page);
  context.mock.method(Program, 'findByPk', async () => program);
  context.mock.method(Department, 'findByPk', async () => null);
  context.mock.method(AcademicUnit, 'findByPk', async () => null);
  context.mock.method(DegreeLevel, 'findByPk', async () => null);
  context.mock.method(sequelize, 'query', async (sql) => {
    if (sql.includes('SELECT s.name AS intakeLabel')) return [];
    if (sql.includes('SELECT cs.semester_number AS semesterNumber')) return [];
    if (sql.includes('SELECT id, intake_semester_id'))
      return [{ id: 77, status: 'PUBLISHED', windowStarted: 1, windowNotClosed: 1, hasSeats: 1 }];
    return [];
  });

  const preview = await pagePreview(1);
  assert.equal((preview.applyTarget as { offeringId: number }).offeringId, 77);
  assert.equal(preview.applyDisabledReason, null);
});
