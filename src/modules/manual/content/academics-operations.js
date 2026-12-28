import { entry, field, section, table, need, link, stage } from '../kit.js';

export default [
  entry({
    id: 'years-terms',
    name: 'Years & terms',
    path: '/admin/academic/terms',
    permission: 'academic.terms.view',
    description: 'Set up academic years and their terms with teaching, exam and result dates, and move each term through its stages.',
    steps: [
      'Click Add year, enter Year starts, Year ends and Code, then Save year.',
      'Click Add term, choose Academic year and Type, and enter Code and Name.',
      'Enter the term dates, or use Suggest the other dates from the start, then Create term.',
      'Click Make current on the year when the previous one is closed.',
      'Open a term and use the Next button, such as Open registration or Start classes.',
    ],
    note: 'One fall, spring and summer term per year, without overlaps. Fall and spring need 16 teaching weeks before registration opens. Passed dates lock, a closed term cannot change, and only planned terms or years can be deleted.',
    form: {
      sections: [
        section('Term', [
          field('Academic year *', '2027-28 · planned', 'select'), field('Type *', 'Fall', 'select'), field('Code *', 'FA27'), field('Name *', 'Fall 2027'),
        ]),
        section('Dates', [
          field('Term starts *', '2027-09-06', 'date'), field('Term ends *', '2028-01-15', 'date'),
          field('Classes begin', '2027-09-06', 'date'), field('Last day of classes', '2027-12-26', 'date'),
          field('Midterms start', '2027-11-01', 'date'), field('Midterms end', '2027-11-06', 'date'),
          field('Finals start', '2027-12-29', 'date'), field('Finals end', '2028-01-07', 'date'), field('Results announced', '2028-01-20', 'date'),
        ]),
      ],
      actions: ['Cancel', 'Create term'],
      data: table(['Term', 'Dates', 'Offerings / intake batches', 'Status'], [
        ['FA27 · Fall 2027', '06 Sep 2027 – 15 Jan 2028', '40 offerings · 3 intake batches', 'Planned'],
        ['SP26 · Spring 2026', '02 Feb 2026 – 13 Jun 2026', '36 offerings · 1 intake batch', 'Closed'],
      ]),
    },
    flow: {
      needs: [need('Agreed academic dates', 'academic-calendar', 'Teaching, exams and results')],
      stages: [
        stage('Create year and terms', 'years-terms', 'Key dates go onto the calendar', [link('Calendar', 'academic-calendar')]),
        stage('Plan teaching', 'course-offerings', 'Batches, offerings and sections', [link('Batches', 'batches')]),
        stage('Open registration', 'registration-windows', 'Set windows for students'),
      ],
      arrows: ['plan', 'open'],
      returnLabel: 'Use Edit dates on the term for stages not yet passed',
    },
  }),
  entry({
    id: 'academic-calendar',
    name: 'Academic calendar',
    path: '/admin/academic/calendar',
    permission: 'academic.calendar.view',
    description: 'A month view and list of holidays, exams, registration dates, deadlines and events, with a choice to show them on the website.',
    steps: [
      'Use Previous, Today and Next to move between months.',
      'Click Add event.',
      'Enter Title, Category, Starts and, if needed, Ends, Term and Description.',
      'Tick Publish on the public calendar, then click Save event.',
      'In the list use Edit, Publish or the delete button; From term opens the term that owns the date.',
    ],
    note: 'Dates created by a term can only be changed under Years & terms. An event may span at most 120 days, and a linked term must be close to the event dates.',
    form: {
      sections: [section('Add calendar event', [
        field('Title *', 'Sports week'), field('Category *', 'event', 'select'),
        field('Starts *', '2027-03-15', 'date'), field('Ends', '2027-03-19', 'date'),
        field('Term', 'SP27 · Spring 2027', 'select'),
        field('Description', 'Inter-department matches.', 'area'),
        field('Publish on the public calendar', 'Yes', 'check'),
      ])],
      actions: ['Cancel', 'Save event'],
      data: table(['Date', 'Event', 'Category', 'Term', 'Website'], [
        ['2027-03-15 – 2027-03-19', 'Sports week', 'event', 'SP27', 'Active'],
        ['2027-03-23', 'Pakistan Day', 'holiday', '—', 'Active'],
      ]),
    },
    flow: {
      needs: [need('Terms', 'years-terms', 'Term dates appear automatically')],
      stages: [
        stage('Set term dates', 'years-terms', 'Classes, exams and results'),
        stage('Add events', 'academic-calendar', 'Holidays, deadlines and events'),
        stage('Publish', 'academic-calendar', 'Visible on the website and portals'),
      ],
      arrows: ['feeds', 'publish'],
      returnLabel: 'Edit the event, or change term dates under Years & terms',
    },
  }),
  entry({
    id: 'batches',
    name: 'Batches',
    path: '/admin/academic/batches',
    permission: 'academic.batches.view',
    description: 'Create one intake group per programme and term, tie it to a curriculum and split it into sections.',
    steps: [
      'Click Add batch and choose Programme and Intake term.',
      'Check the Scheme, Batch code and Batch name filled in for you, then click Create batch.',
      'Use Open batch in the row menu.',
      'On the Sections tab click Add section, enter Section code, Capacity and Shift, then Add section.',
      'Check the Students and Semester plan tabs.',
    ],
    note: 'Only active programmes, fall or spring intakes that are not closed, and approved or active schemes are allowed; one batch per programme per intake. A batch with students, sections or offerings cannot be deleted.',
    form: {
      sections: [section('Add batch', [
        field('Programme *', 'BSCS · BS Computer Science', 'select'), field('Intake term *', 'FA27 · Fall 2027', 'select'),
        field('Scheme *', 'BSCS-2027 · from 2027 intakes · active · 133 cr', 'select'),
        field('Batch code *', 'BSCS-F27'), field('Batch name *', 'BSCS Fall 2027 intake'),
      ])],
      actions: ['Cancel', 'Create batch'],
      data: table(['Code', 'Programme', 'Curriculum', 'Intake term', 'Sections', 'Students', 'Semester', 'Finishes', 'Status'], [
        ['BSCS-F27', 'BSCS · BS Computer Science', 'BSCS-2027', 'FA27', '2 · 90 seats', '0', 'Not started', 'Spring 2031', 'Active'],
        ['BBA-F26', 'BBA · Business Administration', 'BBA-2026', 'FA26', '1 · 50 seats', '44', '2 of 8', 'Spring 2030', 'Active'],
      ]),
    },
    flow: {
      needs: [need('An active programme', 'programmes', 'Takes the intake'), need('Approved curriculum', 'curricula', 'First intake year not later'), need('Intake term', 'years-terms', 'Fall or spring, not closed')],
      stages: [
        stage('Create batch', 'batches', 'Then add its sections'),
        stage('Enrol students', 'offers-enrollment', 'Admissions places students in it', [link('All students', 'all-students')]),
        stage('Offer courses', 'course-offerings', 'Generated from the batch scheme'),
      ],
      arrows: ['fill', 'teach'],
      returnLabel: 'Edit sections; scheme and intake are fixed once students join',
    },
  }),
  entry({
    id: 'course-offerings',
    name: 'Course offerings',
    path: '/admin/academic/offerings',
    permission: 'academic.course-offerings.view',
    description: 'Decide which courses run in a term, generated from batch curricula or added one at a time.',
    steps: [
      'Choose the Term first.',
      'Click Generate from curricula, tick the batches, and tick Also create class sections if wanted.',
      'Click Preview offerings, then Create offerings.',
      'For a single course, click Add offering, choose the Course and click Create offering.',
      'From the row menu choose "Open for registration" when its sections are ready.',
    ],
    note: 'Offerings are added while the term is planned or in registration. Open needs a class section. Cancel is final, frees timetable slots and is refused while students are registered. Delete only works for a planned offering with no sections.',
    form: {
      sections: [section('Generate offerings from curricula', [
        field('Term', 'FA27 · Fall 2027', 'select'), field('Batches', 'BSCS-F27', 'select'),
        field('Semester', '', 'text', 'Leave empty to work it out from the intake'),
        field('Also create class sections', 'Yes', 'check'),
      ])],
      actions: ['Cancel', 'Preview offerings'],
      data: table(['Course', 'Department', 'For batch', 'Sections', 'Seats', 'Status'], [
        ['CS-101 · Programming Fundamentals', 'Computer Science', 'BSCS-F27', '2', '0 / 90', 'planned'],
        ['MT-101 · Calculus', 'Mathematics', 'All batches', '1', '32 / 40', 'open'],
      ]),
    },
    flow: {
      needs: [need('A term', 'years-terms', 'Planned or in registration'), need('Batches', 'batches', 'With sections and a curriculum')],
      stages: [
        stage('Create offerings', 'course-offerings', 'Generate or add courses'),
        stage('Set up sections', 'class-sections', 'Seats and teachers', [link('Timetable', 'timetable')]),
        stage('Open registration', 'enrollments', 'Students register in open offerings', [link('Windows', 'registration-windows')]),
      ],
      arrows: ['staff', 'open'],
      returnLabel: 'Close or Cancel the offering; Cancel cannot be undone',
    },
  }),
  entry({
    id: 'class-sections',
    name: 'Class sections',
    path: '/admin/academic/sections',
    permission: 'academic.class-sections.view',
    description: 'The taught groups of each offering, with seat limits, delivery mode, teacher and schedule status.',
    steps: [
      'Choose the Term.',
      'Click Add class section and choose the Course offering.',
      'Enter Section code, Maximum seats and Delivery, then click Create section.',
      'From the row menu choose "Choose a teacher", pick the Teacher and click Save teacher.',
      'The row menu also cancels a section with no students, or deletes an unused planned one.',
    ],
    note: 'The teacher must be active faculty, within their teaching load and free at the section times. A section goes live when its offering opens. It cannot be cancelled with registered students, and seats cannot drop below those registered.',
    form: {
      sections: [section('Add class section', [
        field('Course offering *', 'CS-101 · Programming Fundamentals · BSCS-F27', 'select'),
        field('Section code *', 'A'), field('Maximum seats *', '45'), field('Delivery *', 'On site', 'select'),
      ])],
      actions: ['Cancel', 'Create section'],
      data: table(['Offering course', 'Section', 'Batch section', 'Teacher', 'Seats', 'Schedule', 'Status'], [
        ['CS-101 · Programming Fundamentals', 'A', 'BSCS-F27 · A', 'Ayesha Example', '0 / 45', 'Mon 09:00–10:20 · B-12', 'planned'],
        ['MT-101 · Calculus', 'A', 'Open to all', 'Unassigned', '32 / 40', 'Not scheduled', 'active'],
      ]),
    },
    flow: {
      needs: [need('Course offerings', 'course-offerings', 'For the chosen term'), need('Active faculty', 'employees', 'To assign as teachers')],
      stages: [
        stage('Create section', 'class-sections', 'Seats and delivery'),
        stage('Assign teacher', 'class-sections', 'Load limits are checked', [link('Workload', 'faculty-workload')]),
        stage('Schedule it', 'timetable', 'Day, period and room'),
      ],
      arrows: ['staff', 'place'],
      returnLabel: 'Assign again, or cancel a section with no registrations',
    },
  }),
  entry({
    id: 'timetable',
    name: 'Timetable',
    path: '/admin/academic/timetable',
    permission: 'academic.timetable.view',
    description: 'Place class sections into days, periods and free rooms, check the term and publish the timetable.',
    steps: [
      'Choose the Term, then look by Department, Batch, Room or Teacher.',
      'Click an empty place on the board, or Place a class.',
      'Choose Class section, Day, Type, From, To and Room, then click Place class.',
      'Click a class to see its teacher and room, or to remove it.',
      'Place every section, then click Publish.',
      'Class periods adds a period to the day or deletes one no class uses.',
    ],
    note: 'Room, teacher, batch and section clashes are refused. Rooms must be teaching rooms with enough seats; labs need a lab. Publishing needs every section scheduled, and any later change unpublishes it. The timetable is locked once exams begin.',
    form: {
      sections: [section('Place a class', [
        field('Class section *', 'CS-101 · A · BSCS-F27 A', 'select'),
        field('Day *', 'Monday', 'select'), field('Type *', 'Lecture', 'select'),
        field('From *', 'P1, 09:00', 'select'), field('To *', 'P1, ends 10:20', 'select'),
        field('Room *', 'B-12, Main Block, classroom, 60 seats', 'select', 'Only free rooms that seat the section'),
      ])],
      actions: ['Cancel', 'Place class'],
      data: table(['Time', 'Monday', 'Tuesday', 'Wednesday'], [
        ['P1 09:00–10:20', 'CS-101 · A · B-12', '', 'CS-101 · A · B-12'],
        ['P2 10:30–11:50', '', 'MT-101 · A · B-03', ''],
      ]),
    },
    flow: {
      needs: [need('Class sections', 'class-sections', 'For the chosen term'), need('Teaching rooms', 'rooms', 'Active, with enough seats')],
      stages: [
        stage('Place sections', 'timetable', 'Day, period and room'),
        stage('Check', 'timetable', 'Missing hours and teachers show above the board'),
        stage('Publish', 'timetable', 'The term timetable goes live', [link('Room bookings', 'room-bookings')]),
      ],
      arrows: ['check', 'publish'],
      returnLabel: 'Remove the class, place it again and publish once more',
    },
  }),
  entry({
    id: 'faculty-workload',
    name: 'Faculty workload',
    path: '/admin/academic/workload',
    permission: 'academic.class-sections.view',
    description: 'Shows each teacher’s assigned credit hours against their allowed load for a term, and how many sections have no teacher. It is read-only.',
    steps: [
      'Choose the Term.',
      'See how many teachers have sections, and how many sections have no teacher.',
      'Read the Credit hours bar: green up to 100 %, amber up to 110 %, red above.',
      'From the row menu choose "See the sections" to see what the teacher teaches.',
    ],
    note: 'Allowed load comes from the HR designation, or 12 credit hours where none is set. Assigning beyond a designation limit is refused on the Class sections page.',
    form: {
      sections: [section('Filter', [field('Term *', 'FA27 · Fall 2027', 'select')])],
      actions: [],
      data: table(['Teacher', 'Department', 'Sections', 'Credit hours'], [
        ['Ayesha Example', 'Computer Science', '3', '9 of 12'],
        ['Bilal Example', 'Computer Science', '4', '12 of 12'],
      ]),
    },
    flow: {
      needs: [need('Assigned sections', 'class-sections', 'Teachers set on sections'), need('Load rules', 'hr-setup', 'Limits by designation')],
      stages: [
        stage('Pick the term', 'faculty-workload', 'See load and unstaffed count'),
        stage('Open sections', 'class-sections', 'Review one teacher’s sections'),
        stage('Rebalance', 'class-sections', 'Assign another teacher'),
      ],
      arrows: ['drill down', 'reassign'],
      returnLabel: 'Change the assignment on Class sections',
    },
  }),
];
