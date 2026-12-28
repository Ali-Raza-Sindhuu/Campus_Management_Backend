import { entry, field, section, table, need, link, stage } from '../kit.js';

export default [
  entry({
    id: 'academics-overview',
    name: 'Academics overview',
    path: '/admin/academic',
    permission: 'academic.programs.view',
    description: 'A summary of the academic setup: current or next term, readiness checks, faculties, programme and course mix, and key dates. It is read-only.',
    steps: [
      'Check the term card for the term stage and how much of the term has passed.',
      'Click a figure such as Active programmes, Course catalogue or Active curricula to open its page.',
      'In Faculties, choose Courses, Programmes or Departments to change the ranking.',
      'Work through the Readiness list; unfinished items show what is missing.',
      'Read Key dates for the next entries on the academic calendar.',
    ],
    note: 'Nothing is edited here. Readiness checks include active curricula, a defined next term, calendar dates, course offerings and staffed sections.',
    form: {
      sections: [section('Current term', [
        field('Term', 'Fall 2026', 'readonly'),
        field('Stage', 'In progress', 'readonly'),
        field('Faculties', '5', 'readonly'),
        field('Departments', '14', 'readonly'),
      ])],
      actions: [],
      data: table(['Readiness check', 'Result'], [
        ['Every active programme has an active curriculum', 'Missing: BSDS'],
        ['Next term is defined', 'Done'],
        ['All sections have a teacher', 'Not done'],
      ]),
    },
    flow: {
      needs: [need('Programmes', 'programmes', 'Counted in the figures'), need('Terms', 'years-terms', 'Drive the term card')],
      stages: [
        stage('Read the summary', 'academics-overview', 'Term, figures and readiness'),
        stage('Fix the gaps', 'curricula', 'Add missing schemes of study', [link('Years & terms', 'years-terms'), link('Calendar', 'academic-calendar')]),
        stage('Staff the term', 'class-sections', 'Assign teachers', [link('Course offerings', 'course-offerings')]),
      ],
      arrows: ['find', 'complete'],
      returnLabel: 'Return to the overview to check readiness again',
    },
  }),
  entry({
    id: 'hierarchy',
    name: 'Hierarchy',
    path: '/admin/academic/structure',
    permission: 'academic.faculties.view',
    description: 'A map of faculties, their departments and programmes, with data checks for gaps. It is read-only.',
    steps: [
      'Type in Find a faculty, department or programme to narrow the map.',
      'Tick Hide inactive, suspended and discontinued if you only want live records.',
      'Click a faculty to open or close it, or use Expand all / Collapse all.',
      'Click a department or programme to open its own page.',
      'Click a line under Data checks to find the record that needs attention.',
    ],
    note: 'Data checks report a missing dean or head of department, an empty faculty or department, and draft programmes. Edits are made on the linked pages.',
    form: {
      sections: [section('Find', [
        field('Find a faculty, department or programme', 'Computing'),
        field('Hide inactive, suspended and discontinued', 'Yes', 'check'),
      ])],
      actions: ['Expand all'],
      data: table(['Faculty', 'Department', 'Programmes'], [
        ['FOC · Faculty of Computing', 'CS · Computer Science', 'BSCS, MSCS'],
        ['FOC · Faculty of Computing', 'SE · Software Engineering', 'BSSE'],
      ]),
    },
    flow: {
      needs: [need('Faculties', 'faculties', 'Top of the map'), need('Departments', 'departments', 'Sit under a faculty')],
      stages: [
        stage('View the map', 'hierarchy', 'Faculty, department, programme'),
        stage('Spot gaps', 'hierarchy', 'Read the Data checks panel'),
        stage('Correct records', 'departments', 'Open the record and edit it', [link('Faculties', 'faculties'), link('Programmes', 'programmes')]),
      ],
      arrows: ['check', 'open'],
      returnLabel: 'Return to Hierarchy to confirm the gap is closed',
    },
  }),
  entry({
    id: 'faculties',
    name: 'Faculties',
    path: '/admin/academic/faculties',
    permission: 'academic.faculties.view',
    description: 'Create and maintain the faculties, including dean details, office room and public website settings.',
    steps: [
      'Click Add faculty.',
      'Enter Code and Name, then Dean name, Dean title, Summary and Office room as needed.',
      'Add a Hero image and tick Visible on the public website if it should be public.',
      'Click Create faculty.',
      'Use the row menu to Edit, View departments, Deactivate, Activate or Delete.',
    ],
    note: 'The code cannot be changed after creation and a deleted code cannot be reused. A faculty with active departments cannot be deactivated; one with any department cannot be deleted.',
    form: {
      sections: [section('Add faculty', [
        field('Code *', 'FOC'), field('Name *', 'Faculty of Computing'),
        field('Dean name', 'Dr Ayesha Example'), field('Dean title', 'Professor'),
        field('Summary', 'Computing, software and data programmes.', 'area', 'Max 300 characters'),
        field('Office room', 'A-101 · Main Block', 'select'),
        field('Visible on the public website', 'Yes', 'check'),
      ])],
      actions: ['Cancel', 'Create faculty'],
      data: table(['Code', 'Name', 'Dean', 'Departments', 'Programmes', 'Courses', 'Status'], [
        ['FOC', 'Faculty of Computing', 'Dr Ayesha Example', '2', '3', '48', 'Active'],
        ['FOM', 'Faculty of Management', '—', '1', '2', '30', 'Active'],
      ]),
    },
    flow: {
      needs: [need('Office room (optional)', 'rooms', 'Only if you want to record one')],
      stages: [
        stage('Add faculty', 'faculties', 'Code, name and dean'),
        stage('Add departments', 'departments', 'Each department needs a faculty'),
        stage('Add programmes', 'programmes', 'Each programme needs a department'),
      ],
      arrows: ['contains', 'contains'],
      returnLabel: 'Use Edit on the row, or Deactivate once its departments are off',
    },
  }),
  entry({
    id: 'departments',
    name: 'Departments',
    path: '/admin/academic/departments',
    permission: 'academic.departments.view',
    description: 'Create and maintain departments inside faculties, with head, contacts and office room.',
    steps: [
      'Click Add department.',
      'Enter Code and Name and choose the Faculty.',
      'Add HOD name, Email, Phone and Office room as needed.',
      'Click Create department.',
      'Click a row to open the department, or use the row menu to Edit, Deactivate, Activate or Delete.',
    ],
    note: 'A department can only be added or moved under an active faculty. It cannot be deactivated while it runs active programmes, or deleted while programmes, courses, rooms, staff, vacancies or buildings use it.',
    form: {
      sections: [section('Add department', [
        field('Code *', 'CS'), field('Name *', 'Computer Science'),
        field('Faculty *', 'FOC — Faculty of Computing', 'select'),
        field('HOD name', 'Dr Bilal Example'), field('Email', 'cs.office@example.edu'), field('Phone', '051 000 0000'),
        field('Office room', 'A-204 · Main Block', 'select'),
        field('Visible on the public website', 'Yes', 'check'),
      ])],
      actions: ['Cancel', 'Create department'],
      data: table(['Code', 'Name', 'Faculty', 'HOD', 'Programmes', 'Courses', 'Rooms', 'Status'], [
        ['CS', 'Computer Science', 'FOC', 'Dr Bilal Example', '2', '32', '4', 'Active'],
        ['SE', 'Software Engineering', 'FOC', '—', '1', '16', '2', 'Active'],
      ]),
    },
    flow: {
      needs: [need('An active faculty', 'faculties', 'Every department belongs to one')],
      stages: [
        stage('Add department', 'departments', 'Code, name and faculty'),
        stage('Add programmes', 'programmes', 'Programmes owned by the department'),
        stage('Plan curriculum', 'curricula', 'Semester plan for each programme'),
      ],
      arrows: ['owns', 'plan'],
      returnLabel: 'Use Edit on the row to correct details or move faculty',
    },
  }),
  entry({
    id: 'degree-levels',
    name: 'Degree levels',
    path: '/admin/academic/degree-levels',
    permission: 'academic.programs.view',
    description: 'Set the award levels, such as BS, MS and PhD, with the duration and credit hour rules every programme of that level must meet.',
    steps: [
      'Click Add degree level.',
      'Enter Code and Name, and the HEC level if it has one.',
      'Enter Min. years, Max. years and Min. credit hours.',
      'Click Add level.',
      'Use the menu on a level card to Edit or Delete it.',
    ],
    note: 'Maximum years cannot be less than minimum years. A change is refused if an existing programme would no longer fit, and a level used by any programme cannot be deleted.',
    form: {
      sections: [section('Add degree level', [
        field('Code *', 'BS'), field('Name *', 'Bachelor of Science (BS)'), field('HEC level', '16', 'text', '16 = BS, 18 = MS'),
        field('Min. years *', '4'), field('Max. years *', '6'), field('Min. credit hours *', '124'),
      ])],
      actions: ['Cancel', 'Add level'],
      data: table(['Level', 'Duration', 'Min. credits', 'Programmes'], [
        ['BS · HEC level 16', '4–6 yrs', '124', '12'],
        ['MS · HEC level 18', '2–4 yrs', '30', '5'],
      ]),
    },
    flow: {
      needs: [need('Academic rules', 'grading-policies', 'Not required, but set early')],
      stages: [
        stage('Define levels', 'degree-levels', 'Duration and credit minimums'),
        stage('Add programmes', 'programmes', 'Each one picks a level'),
        stage('Build curricula', 'curricula', 'Credits respect the level minimum'),
      ],
      arrows: ['limits', 'plan'],
      returnLabel: 'Edit the level card; existing programmes must still fit',
    },
  }),
  entry({
    id: 'programmes',
    name: 'Programmes',
    path: '/admin/academic/programs',
    permission: 'academic.programs.view',
    description: 'Create degree programmes with their study plan, learning outcomes and website text, and control their status.',
    steps: [
      'Click Add programme.',
      'Fill Programme code, Short name, Full name, Owning department, Degree level and Mode.',
      'Enter Duration (years), Semesters, Credit hours and Min CGPA to graduate, and check the Fits panel.',
      'Click Add PLO for each learning outcome, then Create programme.',
      'In the row menu choose Activate when it is ready; later Suspend or Discontinue.',
    ],
    note: 'New programmes start as draft. Activate needs an active faculty and department and at least one PLO. Average load may not pass 21 credit hours a semester. Only drafts can be deleted; Discontinue is final.',
    form: {
      sections: [
        section('Identity and placement', [
          field('Programme code *', 'BSCS'), field('Short name *', 'CS'), field('Full name *', 'BS Computer Science'),
          field('Owning department *', 'Computer Science', 'select'), field('Degree level *', 'BS — Bachelor of Science', 'select'), field('Mode *', 'Morning', 'select'),
        ]),
        section('Study plan', [
          field('Duration (years) *', '4'), field('Semesters *', '8'), field('Credit hours *', '133'), field('Min CGPA to graduate *', '2.00'),
        ]),
      ],
      actions: ['Cancel', 'Create programme'],
      data: table(['Code', 'Programme', 'Department', 'Duration & credits', 'Admission', 'Status'], [
        ['BSCS', 'BS Computer Science', 'Computer Science', '4 yrs · 133 cr', 'Open', 'Active'],
        ['BSDS', 'BS Data Science', 'Computer Science', '4 yrs · 130 cr', 'Closed', 'Draft'],
      ]),
    },
    flow: {
      needs: [need('An active department', 'departments', 'Owns the programme'), need('A degree level', 'degree-levels', 'Sets duration and credits')],
      stages: [
        stage('Create draft', 'programmes', 'Study plan and PLOs'),
        stage('Plan curriculum', 'curricula', 'Courses by semester'),
        stage('Offer admission', 'cycles-seats', 'Seats in an admission cycle', [link('Fee setup', 'fee-setup'), link('Batches', 'batches')]),
      ],
      arrows: ['plan', 'open'],
      returnLabel: 'Edit the row; Suspend stops new admissions for now',
    },
  }),
  entry({
    id: 'courses',
    name: 'Course catalogue',
    path: '/admin/academic/courses',
    permission: 'academic.courses.view',
    description: 'Every course of the university with its credits, learning outcomes and prerequisites. Curricula and classes take their courses from here.',
    steps: [
      'Click Add course and fill in Course code, Title, Department and Type.',
      'Enter Theory credits, Lab credits and Contact hours.',
      'Under Course learning outcomes write each CLO with its Bloom level, and map it to programme outcomes.',
      'Under Prerequisites add the courses a student must pass first, with a minimum grade, and add Equivalent courses if there are any.',
      'Save. Use the row menu to Edit, Deactivate or Delete; the map view shows how the courses depend on each other.',
    ],
    note: 'A course that a curriculum uses cannot be deleted, only deactivated. The code of a deleted course is never used again. A learning outcome that an assessment measures cannot be removed.',
    form: {
      sections: [
        section('Course', [field('Course code *', 'CS-101'), field('Title *', 'Programming Fundamentals'), field('Department *', 'Computer Science', 'select'), field('Type *', 'Core', 'select'), field('Theory credits *', '3'), field('Lab credits', '1')]),
        section('Outcomes and prerequisites', [field('CLO1', 'Write simple programs that solve a given problem'), field('Bloom level', 'Apply', 'select'), field('Prerequisite', 'None', 'select')]),
      ],
      actions: ['Cancel', 'Save'],
      data: table(['Code', 'Course', 'Department', 'Credits', 'Status'], [['CS-101', 'Programming Fundamentals', 'Computer Science', '3+1', 'Active'], ['CS-201', 'Data Structures', 'Computer Science', '3+1', 'Active']]),
    },
    flow: {
      needs: [need('A department', 'departments', 'Owns the course')],
      stages: [
        stage('Add the course', 'courses', 'Credits, outcomes and prerequisites'),
        stage('Use it in a scheme', 'curricula', 'Placed in a semester of a programme'),
        stage('Teach it', 'course-offerings', 'Offered in a term, then split into classes'),
      ],
      arrows: ['choose', 'offer'],
      returnLabel: 'Prerequisites are checked again at registration.',
    },
  }),
  entry({
    id: 'curricula',
    name: 'Curricula',
    path: '/admin/academic/curricula',
    permission: 'academic.curricula.view',
    description: 'Versioned schemes of study. Each places courses into semesters for the batches of a programme and goes through approval.',
    steps: [
      'Click New curriculum, choose the Programme, check Code, Name, First intake year and Credit hours to plan, then click Create curriculum.',
      'In the builder, choose Add courses here on a semester and pick courses under Add a course; drag cards to move them.',
      'Use Add group for elective groups and set Min credits and Min courses.',
      'Click Save plan and clear every error under Checks.',
      'Click Submit for approval; another person clicks Approve, then Activate.',
      'Use New version to copy a scheme, or Compare to see what changed.',
    ],
    note: 'Only drafts can be edited or deleted. The submitter cannot approve their own scheme. Planned credits must match exactly, semester load and prerequisites are checked, and only one active scheme per programme and intake year is allowed.',
    form: {
      sections: [section('Scheme of studies', [
        field('Programme *', 'BSCS · BS Computer Science', 'select'),
        field('Code *', 'BSCS-2027', 'text', 'Permanent'),
        field('First intake year *', '2027'),
        field('Name *', 'BSCS Scheme of Studies 2027'),
        field('Credit hours to plan *', '133'),
      ])],
      actions: ['Cancel', 'Create curriculum'],
      data: table(['Code', 'Curriculum', 'Effective batch', 'Credits', 'Batches', 'Status'], [
        ['BSCS-2027', 'BSCS Scheme of Studies 2027', '2027', '133 / 133 cr', '1', 'active'],
        ['BSSE-2027', 'BSSE Scheme of Studies 2027', '2027', '90 / 132 cr', '—', 'draft'],
      ]),
    },
    flow: {
      needs: [need('A programme', 'programmes', 'Not discontinued'), need('Academic rules', 'grading-policies', 'Maximum credits per term')],
      stages: [
        stage('Draft the plan', 'curricula', 'Courses and elective groups'),
        stage('Approve', 'curricula', 'A second person approves, then Activate'),
        stage('Admit batches', 'batches', 'Batches study under the scheme'),
      ],
      arrows: ['submit', 'assign'],
      returnLabel: 'Return to draft with a note, or make a New version',
    },
  }),
  entry({
    id: 'grading-policies',
    name: 'Grading & policies',
    path: '/admin/academic/grading',
    permission: 'academic.policies.view',
    description: 'Grade scales and the academic rules for standing, credit load, attendance and repeating a course.',
    steps: [
      'On Grading schemes, click Add scheme and enter Code and Name.',
      'Click Start from the HEC 4.00 table or Add band, then use Test a mark (%) to check the result.',
      'Click Save scheme.',
      'On Academic policies, set the CGPA, credit, attendance and repeat rules.',
      'Choose Effective from and click Save policies.',
    ],
    note: 'Bands must cover 0 to 100 % without overlaps, ending in a failing 0.00 band. Bands are locked once results are graded with a scheme. One scheme stays the default. Dismissal CGPA must be below probation CGPA.',
    form: {
      sections: [
        section('Academic standing and load', [
          field('Probation below CGPA', '2.00'), field('Dismissal below CGPA', '1.50'),
          field('Minimum credits per term', '12'), field('Maximum credits per term', '21'),
          field('Attendance needed to sit the final (%)', '75'),
        ]),
        section('Repeating a course', [
          field('Attempts allowed', '3'), field('May repeat below grade', 'C', 'select'), field('Grade that counts', 'Best attempt', 'select'),
          field('Effective from *', '2026-09-01', 'date'),
        ]),
      ],
      actions: ['Save policies'],
      data: table(['Letter', 'Min %', 'Max %', 'Grade points', 'Pass'], [
        ['A', '85', '100', '4.00', 'Yes'],
        ['B', '71', '74', '3.00', 'Yes'],
        ['F', '0', '49', '0.00', 'No'],
      ]),
    },
    flow: {
      needs: [need('Academic decisions', 'academic-rules', 'Agree the rules before entering them')],
      stages: [
        stage('Set the rules', 'grading-policies', 'Scheme and academic policies'),
        stage('Teach and enrol', 'class-sections', 'Sections use the default scheme', [link('Attendance rule', 'attendance-eligibility')]),
        stage('Grade results', 'results', 'Marks become grades and CGPA'),
      ],
      arrows: ['apply', 'grade'],
      returnLabel: 'For graded sections, add a new scheme instead of editing bands',
    },
  }),
];
