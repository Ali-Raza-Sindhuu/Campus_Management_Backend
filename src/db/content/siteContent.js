import { copyFile, mkdir, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { QueryTypes } from 'sequelize';
import { config } from '../../config/env.js';

/**
 * Public-website content pack — docs/02 §M10 "Site content", frontend docs/12 "CMS blocks".
 *
 * Applied by `npm run migrate` after the schema (so a cPanel deploy shows a finished website) and again by
 * `npm run seed` (so photos reach demo academics created after the migrate step). Rules:
 * - Photos in ./assets/site are copied to <PUBLIC_STORAGE_DIR>/site (served at /media/site) when missing.
 * - Each item is placed once and recorded in site_content_log; an item an administrator edits or deletes later
 *   is never put back. An existing row with the same key is adopted, not duplicated.
 * - An image column is filled only when it is empty or still holds a demo image (/media/site/…, /images/…).
 * - A CMS page that already exists is upgraded only while it has never been edited (version 1).
 * Photos: Wikimedia Commons, open licences (credits page `image-credits`). Photos for leadership and testimonials
 * (./assets/site/people) are real photos with no recognisable face — a gown, a pen, a coin — because those names
 * are fictional and must not be shown as a real stranger's face.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const ASSETS = path.join(here, 'assets', 'site');
const img = (photo) => `/media/site/${photo}.jpg`;
const portrait = (slug) => `/media/site/people/${slug}.jpg`;
const p = (text) => `<p>${text}</p>`;

const banners = [
  ['Spring 2027 admissions open', 'Shape what comes next', 'Undergraduate and graduate programmes across five faculties on one green campus. Applications close 20 January 2027.', 'Apply now', '/admissions', 'Explore programmes', '/academics/programs', 'campus-courtyard'],
  ['Research that matters', 'Ideas that leave the lab', 'From Urdu speech recognition to smart grids, our researchers work on problems that change lives.', 'Discover research', '/research', null, null, 'research-lab'],
  ['Life at Northbridge', 'A campus that feels like home', 'Forty societies, a sports complex and hostels for boys and girls — all within walking distance.', 'See campus life', '/campus/life', 'Visit campus', '/campus/facilities', 'campus-lawn'],
];

/** [type, slug, title, excerpt, date, cover, paragraphs] */
const posts = [
  ['news', 'nbu-ranked-among-top-10-young-universities', 'Northbridge ranked among Pakistan\'s top 10 young universities', 'The national rankings place Northbridge in the top ten universities under 30 years old for teaching quality and graduate employability.', '2026-12-10', 'degree-ceremony',
    ['The ranking weighs teaching quality, research output, graduate employment and international outlook. Northbridge scored highest for graduate employability, with 91 % of the class of 2025 in work or further study within six months.', 'The Vice-Chancellor thanked faculty, staff and students, and said the university would keep investing in laboratories, scholarships and industry partnerships.']],
  ['news', 'ai-lab-wins-national-grant', 'AI Research Lab wins PKR 45 million national research grant', 'The grant will fund work on Urdu speech recognition and crop-disease detection for smallholder farmers.', '2026-12-02', 'robot-hand',
    ['Over three years the Centre for Artificial Intelligence will build open Urdu speech datasets and a phone app that spots wheat and cotton diseases from a photo.', 'The project funds four PhD and six MS research assistantships and will run field trials with farmers in Punjab and Sindh.']],
  ['news', 'students-win-national-hackathon', 'BSSE students take first place at the National Hackathon 2026', 'A team of third-year software engineering students built a blood-donor matching app in 36 hours.', '2026-11-20', 'hackathon',
    ['The app matches patients with nearby donors by blood group and alerts them by SMS, even on basic phones.', 'The team will be incubated at the university\'s innovation centre, which is helping them pilot the app with two city hospitals.']],
  ['news', 'new-innovation-park-announced', 'University announces new Innovation & Technology Park', 'A five-storey building for research centres and startup incubation will be added to campus, with construction beginning in 2027.', '2026-11-12', 'glass-building',
    ['The park will house research centres, a prototyping workshop and space for forty startups, with co-working floors open to students.', 'Construction begins in spring 2027 and the first floors are expected to open in 2029.']],
  ['news', 'psychology-clinic-opens', 'Free community psychology clinic opens on campus', 'Supervised by licensed clinical psychologists, the clinic offers free counselling sessions to the community.', '2026-11-05', 'counselling',
    ['The clinic is open Monday to Friday and offers individual counselling, family sessions and workshops for schools.', 'Appointments can be booked by phone or at the clinic reception in the Health Sciences block.']],
  ['news', 'uk-exchange-partnership', 'New student-exchange partnership with a UK university', 'Students in computing and business can now spend a semester abroad with full credit transfer.', '2026-10-22', 'airport-terminal',
    ['Up to twenty students a year can study one semester in the UK, with tuition waived and credits counted towards their Northbridge degree.', 'Applications open each March through the International Office.']],
  ['notice', 'spring-2027-admissions-open', 'Spring 2027 admissions are now open', 'Applications for undergraduate and graduate programmes are open until 20 January 2027.', '2026-12-01', 'lecture-theatre',
    ['Apply online or at the Admissions Office. The processing fee challan can be paid at any branch of the partner banks.']],
  ['notice', 'fall-2026-final-exam-schedule', 'Fall 2026 final examination schedule published', 'The date sheet for final examinations starting 4 January 2027 is now available in the Student Portal.', '2026-12-08', 'exam-hall',
    ['Students must clear outstanding dues before collecting admit cards. Seating plans are posted outside each examination hall a day in advance.']],
];

/** [slug, title, excerpt, starts, ends, venue, cover] — times are Pakistan time (UTC+5); the database stores UTC. */
const events = [
  ['open-house-spring-2027', 'Admissions Open House', 'Meet faculty, tour labs and hostels, and get help with your application on the spot.', '2026-12-19 10:00:00', '2026-12-19 15:00:00', 'Convocation Hall', 'expo-hall'],
  ['ai-for-good-symposium', 'AI for Good Symposium 2027', 'Researchers and industry leaders on responsible AI for agriculture, health and education.', '2027-01-21 09:30:00', '2027-01-21 17:00:00', 'Computing Block, Lecture Theatre 1', 'symposium'],
  ['career-fair-2027', 'Spring Career Fair', 'More than 60 employers recruiting for internships and graduate roles.', '2027-02-24 10:00:00', '2027-02-24 16:00:00', 'Sports Complex', 'career-fair'],
  ['annual-sports-gala', 'Annual Sports Gala', 'A week of cricket, football, athletics and e-sports across all faculties.', '2027-03-01 09:00:00', '2027-03-06 18:00:00', 'Sports Complex', 'batsman'],
  ['literary-festival', 'Northbridge Literary Festival', 'Readings, debates and workshops with writers from across South Asia.', '2027-03-18 11:00:00', '2027-03-19 19:00:00', 'Humanities Block', 'author-reading'],
  ['convocation-2026', 'Convocation 2026', 'Celebrating the graduating class of 2026.', '2026-06-27 10:00:00', '2026-06-27 14:00:00', 'Convocation Hall', 'graduate'],
];

const faqs = [
  ['Admissions', 'When are admissions open?', 'We admit students twice a year: Fall (applications from June to August) and Spring (applications from December to January). Exact dates are shown on the Admissions page.'],
  ['Admissions', 'How do I apply?', 'Apply online through the Apply page or in person at the Admissions Office. The form generates a processing-fee challan that you pay at a bank; you can track every step with your application number and CNIC.'],
  ['Admissions', 'Is there an entry test?', 'Most undergraduate programmes require the Northbridge Admission Test or an equivalent HEC USAT/NTS score. Graduate programmes may also include an interview.'],
  ['Admissions', 'Can I apply for more than one programme?', 'Yes. You can list up to three programme preferences in one application, in order of priority.'],
  ['Fees & scholarships', 'How much is the tuition fee?', 'Fees differ by programme. See the Fee Structure page for a semester-by-semester breakdown of every programme.'],
  ['Fees & scholarships', 'What scholarships are available?', 'We offer merit, need-based, sports, Hafiz-e-Quran, employee-ward and externally funded scholarships. More than a third of our students receive financial support.'],
  ['Fees & scholarships', 'Can I pay fees in instalments?', 'Yes. Semester fees can be paid in two instalments on request through the Finance Office.'],
  ['Campus life', 'Is hostel accommodation available?', 'Yes, separate boys\' and girls\' hostels on campus offer furnished rooms, mess and 24-hour security. Allocation is on a first-come, merit-based basis.'],
  ['Campus life', 'Does the university provide transport?', 'Yes. University buses run every teaching day. The transport page lists the routes, stops and fares. Students ask for a seat in the Student Portal.'],
  ['Academics', 'What is the grading system?', 'We use a 4.00 CGPA scale. A minimum CGPA of 2.00 is required to graduate from undergraduate programmes and 2.50 from graduate programmes.'],
  ['Academics', 'Are the degrees HEC recognised?', 'Yes. Northbridge is chartered and recognised by the Higher Education Commission, and engineering programmes are accredited by PEC.'],
  ['International', 'Can international students apply?', 'Yes. International applicants apply online and submit an equivalence certificate from IBCC for foreign qualifications.'],
];

const leadership = [
  ['Prof. Dr. Tariq Mahmood', 'Vice-Chancellor', 'Welcome to Northbridge. For over 25 years we have believed that a university is measured by the difference its graduates make. Our single, green campus brings together students from every province and 14 countries, taught by faculty who are active researchers and practitioners. Whatever you come to study, you will leave ready to lead.', 'tariq-mahmood'],
  ['Prof. Dr. Saima Qureshi', 'Pro Vice-Chancellor (Academics)', 'Our curricula are reviewed every year with industry advisory boards so that what you learn today is what the world needs tomorrow.', 'saima-qureshi'],
  ['Mr. Haris Iqbal', 'Registrar', 'The Registrar\'s Office keeps every student\'s academic journey — from admission to degree — accurate, transparent and on time.', 'haris-iqbal'],
  ['Ms. Farah Naz', 'Director Finance', 'We work to keep a Northbridge education affordable through transparent fees and generous scholarships.', 'farah-naz'],
];

const testimonials = [
  ['Ali Hassan', 'BS Computer Science, Class of 2024 — now at a global tech company', 'The final year project and the AI lab gave me real experience. I had two job offers before my convocation.', 'ali-hassan'],
  ['Maham Fatima', 'BBA, Class of 2023 — founder of a retail startup', 'The incubation centre helped me register my company while I was still a student. Faculty mentors still advise me today.', 'maham-fatima'],
  ['Hamza Sheikh', 'MS Computer Science, current student', 'Evening classes let me keep working full-time. My thesis supervisor connected me with researchers abroad.', 'hamza-sheikh'],
];

const page = (slug, title, subtitle, hero, sections) => ({ slug, title, subtitle, hero, sections });

const pages = [
  page('history', 'Our history', 'From one building in 1998 to a 120-acre campus.', 'archive-building', [
    { type: 'feature', title: 'Founded to widen access', text: 'Northbridge began in 1998 with 240 students, four programmes and one building. Its founders wanted a university where talent, not family income, decided who studied — a principle that still shapes our scholarships today.', image: img('archive-building'), points: ['Chartered by the Government of Punjab', 'Recognised by the Higher Education Commission', 'W-category university since 2024'] },
    { type: 'timeline', items: [
      { year: '1998', title: 'Founded', text: 'Northbridge opens with 240 students in what is now the Administration Block.' },
      { year: '2005', title: 'Science Complex', text: 'Laboratories for physics, chemistry and bioscience open.' },
      { year: '2009', title: 'Central Library', text: 'A three-storey library with HEC Digital Library access opens.' },
      { year: '2012', title: 'Computing Block', text: 'Computer Science moves into a dedicated building with 14 labs.' },
      { year: '2016', title: 'Convocation Hall', text: 'A 1,200-seat auditorium hosts the first on-campus convocation.' },
      { year: '2024', title: 'HEC W-category', text: 'Northbridge is placed in the highest HEC category.' },
    ] },
    { type: 'stats', items: [{ label: 'Years of teaching', value: '28' }, { label: 'Graduates', value: '38,000+' }, { label: 'Campus acres', value: '120' }, { label: 'Countries represented', value: '14' }] },
    { type: 'gallery', title: 'Then and now', items: [{ image: img('library-hall'), caption: 'Central Library, opened 2009' }, { image: img('auditorium'), caption: 'Convocation Hall, 1,200 seats' }, { image: img('degree-ceremony'), caption: 'Convocation on campus' }] },
  ]),
  page('campus-life', 'Campus life', 'Societies, sport, culture and a community that feels like home.', 'coworking', [
    { type: 'feature', title: 'More than a degree', text: 'With 40+ student societies, a sports complex, a literary festival and a startup incubator, there is always something happening on campus. Most of it is organised by students themselves.', image: img('campus-lawn'), points: ['40+ registered societies', 'Inter-university sports leagues', 'Free counselling and a medical centre'] },
    { type: 'cards', title: 'Get involved', items: [
      { title: 'Student societies', text: 'From robotics and debating to dramatics and community service — or start your own.', image: img('hackathon') },
      { title: 'Sports', text: 'Indoor courts, cricket and football grounds, and inter-university leagues.', image: img('cricket-match') },
      { title: 'Arts & culture', text: 'Music, theatre, photography and the annual literary festival.', image: img('author-reading') },
      { title: 'Community service', text: 'Teach in local schools, run blood drives and volunteer at the free clinic.', image: img('health-worker') },
      { title: 'Entrepreneurship', text: 'Pitch competitions, mentoring and seed funding through the incubation centre.', image: img('team-meeting') },
      { title: 'Wellbeing', text: 'Free counselling, a medical centre and quiet spaces across campus.', image: img('counselling') },
    ] },
    { type: 'gallery', title: 'Around campus', items: [{ image: img('dining-hall'), caption: 'Central cafeteria' }, { image: img('reading-room'), caption: 'Library reading room' }, { image: img('prayer-hall'), caption: 'Campus mosque' }, { image: img('batsman'), caption: 'Sports gala' }, { image: img('auditorium'), caption: 'Convocation Hall' }, { image: img('coworking'), caption: 'Student co-working space' }] },
  ]),
  page('research', 'Research', 'Solving problems that matter — locally and globally.', 'research-lab', [
    { type: 'text', title: 'Research at Northbridge', text: 'Our Office of Research, Innovation & Commercialization (ORIC) supports more than 120 funded projects, 9 research centres and an active technology-transfer programme.' },
    { type: 'stats', items: [{ label: 'Funded projects', value: '120+' }, { label: 'Research centres', value: '9' }, { label: 'Publications (2026)', value: '640' }, { label: 'Patents filed', value: '18' }] },
    { type: 'cards', title: 'Research centres', items: [
      { title: 'Centre for Artificial Intelligence', text: 'Urdu language technology, computer vision and AI for agriculture.', image: img('robot-hand') },
      { title: 'Energy Systems Lab', text: 'Smart grids, solar integration and energy efficiency.', image: img('oscilloscope-bench') },
      { title: 'Centre for Public Health Research', text: 'Maternal health, infectious disease surveillance and health policy.', image: img('health-worker') },
      { title: 'Business Analytics Centre', text: 'Data-driven decision making for SMEs and the public sector.', image: img('server-aisle') },
      { title: 'Photonics & Materials Lab', text: 'Optical sensing, thin films and low-cost lab instruments.', image: img('optics-lab') },
      { title: 'Applied Psychology Unit', text: 'Mental health in schools and workplaces, with a free community clinic.', image: img('counselling') },
    ] },
    { type: 'feature', title: 'From idea to impact', text: 'ORIC helps researchers find funding, protect their inventions and work with industry. The incubation centre turns student and faculty projects into companies.', image: img('research-lab'), reverse: true, points: ['Seed grants for new faculty', 'Patent filing and licensing support', 'Industry-funded final year projects'] },
    { type: 'gallery', title: 'In the labs', items: [{ image: img('science-instruments'), caption: 'Science Complex instrument lab' }, { image: img('symposium'), caption: 'AI for Good Symposium' }, { image: img('technology-park'), caption: 'Planned Innovation & Technology Park' }] },
  ]),
  page('hostel', 'Hostels', 'Safe, comfortable on-campus living.', 'residence-halls', [
    { type: 'feature', title: 'Living on campus', text: 'Iqbal Hall (boys) and Fatima Jinnah Hall (girls) offer furnished rooms, a mess serving three meals a day, common rooms, laundry and 24-hour security with resident wardens.', image: img('residence-block'), points: ['Separate halls for boys and girls', 'Resident wardens and 24-hour security', 'Five minutes\' walk to every teaching block'] },
    { type: 'list', title: 'What every room includes', items: ['Bed, mattress, study desk, chair and wardrobe for each resident', 'Wi-Fi across both halls', 'Mess with breakfast, lunch and dinner, seven days a week', 'Laundry, common room with TV, and a prayer area on every floor', 'Backup power and filtered drinking water'] },
    { type: 'gallery', title: 'Inside the halls', items: [{ image: img('dining-hall'), caption: 'Hostel mess' }, { image: img('reading-room'), caption: 'Quiet study room' }, { image: img('residence-halls'), caption: 'Fatima Jinnah Hall' }] },
    { type: 'text', title: 'How to apply', text: 'Enrolled students apply through the Student Portal before each semester. New students can request accommodation when accepting their admission offer.' },
  ]),
  page('transport', 'Transport', 'University buses across the city.', 'coach-bus', [
    { type: 'feature', title: 'Getting to campus', text: 'University buses bring students to campus every teaching day, with morning and evening shifts timed to the class schedule.', image: img('coach-bus'), points: ['Morning and evening shifts', 'Separate seating for female students'] },
    { type: 'list', title: 'Riding rules', items: ['Carry your student card; drivers check it at boarding', 'Buses leave campus 15 minutes after the last class of each shift', 'Changes of route are allowed once a semester through the Student Portal'] },
    { type: 'text', title: 'How to get a seat', text: 'Choose a route and a stop in the Student Portal at the start of the semester. The fare is added to your fee.' },
  ]),
  page('international-students', 'International students', 'Study in Pakistan at Northbridge.', 'departures-hall', [
    { type: 'feature', title: 'Welcome', text: 'Students from 14 countries study at Northbridge. Our International Office helps with admission, equivalence, visas and accommodation — from your first email to your first day.', image: img('departures-hall'), points: ['Airport pick-up on arrival', 'Guaranteed hostel place in the first year', 'Orientation week for new international students'] },
    { type: 'cards', title: 'Four steps to join', items: [
      { title: 'Apply online', text: 'Choose up to three programmes and upload your transcripts and passport.' },
      { title: 'Get equivalence', text: 'Obtain an IBCC equivalence certificate for foreign school qualifications.' },
      { title: 'Receive your offer', text: 'The International Office sends your offer letter and visa support letter.' },
      { title: 'Arrive and register', text: 'We meet you at the airport and help you register in orientation week.' },
    ] },
    { type: 'list', title: 'Requirements', items: ['IBCC equivalence certificate for foreign qualifications', 'Valid passport', 'English proficiency (IELTS 6.0 or equivalent) for non-native speakers', 'Study visa issued by the Government of Pakistan'] },
    { type: 'text', title: 'Contact', text: 'International Office, Administration Block — international@northbridge.edu.pk' },
  ]),
  page('privacy', 'Privacy policy', 'How we handle your personal information.', null, [
    { type: 'text', title: 'What we collect', text: 'We collect the information you give us in forms — such as your name, CNIC, email, phone number and academic record — only to answer your request or process your application.' },
    { type: 'text', title: 'How we use it', text: 'Your information is used for admissions, academic administration, fee collection and communication from the university. We do not sell personal data or share it for advertising.' },
    { type: 'list', title: 'Who can see it', items: ['University staff who need it for their work, with access controlled by role', 'Banks that collect fees, limited to the challan details', 'Government bodies such as HEC where the law requires it'] },
    { type: 'text', title: 'Keeping it safe', text: 'Sensitive fields such as CNIC numbers are stored encrypted, every staff action is recorded, and you can ask for a copy or correction of your data at any time.' },
    { type: 'text', title: 'Contact', text: 'For privacy questions, email privacy@northbridge.edu.pk.' },
  ]),
  page('terms', 'Terms of use', 'Rules for using this website.', null, [
    { type: 'text', title: 'Use of this website', text: 'Content on this website is provided for information. Programme details and fees may change; the official prospectus and your offer letter prevail.' },
    { type: 'text', title: 'Accounts and applications', text: 'You are responsible for the accuracy of information you submit. Applications with false documents are cancelled, even after admission.' },
    { type: 'text', title: 'Copyright', text: 'Text and logos belong to the university. Photos are used under the licences listed on the Image credits page.' },
    { type: 'text', title: 'Changes', text: 'We may update these terms; the version on this page applies from the date it is published.' },
  ]),
];

/** table → key column → image column → { key: photo } — demo academics and campus records. */
const ASSIGNMENTS = [
  ['faculties', 'code', 'hero_image_url', { FEC: 'computer-lab-class', FBM: 'meeting-room', FSC: 'science-instruments', FSSH: 'reading-books', FHS: 'nurse-checkup' }],
  ['departments', 'code', 'hero_image_url', {
    CS: 'computer-lab', SE: 'dev-workspace', EE: 'oscilloscope-bench', BA: 'seminar', AF: 'ledger', MATH: 'chalkboard-equations',
    PHY: 'optics-lab', ENG: 'library-hall', PSY: 'counselling', PH: 'health-worker', 'CRL-001': 'gavel', DS: 'server-aisle',
  }],
  ['programs', 'code', 'hero_image_url', {
    BSCS: 'computer-lab', BSAI: 'robot-hand', BSSE: 'dev-workspace', BSEE: 'circuit-board', BBA: 'meeting-room', BSAF: 'calculator',
    BSMATH: 'lecture-chalkboards', BSPHY: 'optics-lab', BSENG: 'reading-books', BSPSY: 'counselling', BSPH: 'health-worker',
    MSCS: 'computing-hall', MBA: 'team-meeting', PHDCS: 'robot-head', BSDS: 'server-aisle',
  }],
  ['buildings', 'code', 'photo_url', {
    CSB: 'computer-lab-class', ENG: 'engineering-hall', BUS: 'seminar-room-modern', SCI: 'research-lab', HUM: 'classroom',
    LIB: 'reading-room', ADM: 'open-office', AUD: 'auditorium', SPC: 'cricket-match', BH1: 'residence-halls', GH1: 'residence-block',
    MED: 'clinic-waiting', CAF: 'dining-hall', MSQ: 'prayer-hall', ICT: 'technology-park',
  }],
];

const SEEDED_IMAGE = (column) => `(${column} IS NULL OR ${column} = '' OR ${column} LIKE '/media/site/%' OR ${column} LIKE '/images/%')`;

async function copyAssets() {
  const target = path.join(path.resolve(config.storage.publicDirectory), 'site');
  let copied = 0;
  async function walk(from, to) {
    await mkdir(to, { recursive: true });
    for (const entry of await readdir(from, { withFileTypes: true })) {
      const source = path.join(from, entry.name);
      const destination = path.join(to, entry.name);
      if (entry.isDirectory()) { await walk(source, destination); continue; }
      if (entry.name === 'credits.json') continue;
      const exists = await stat(destination).then(() => true, () => false);
      if (!exists) { await copyFile(source, destination); copied += 1; }
    }
  }
  await walk(ASSETS, target);
  return copied;
}

function creditsPage(credits) {
  const usedFor = {};
  const note = (photo, where) => (usedFor[photo] ??= []).push(where);
  for (const [table, , , map] of ASSIGNMENTS) for (const [key, photo] of Object.entries(map)) note(photo, `${table}: ${key}`);
  for (const banner of banners) note(banner[7], 'home banner');
  for (const leader of leadership) note(`people/${leader[3]}`, `leadership: ${leader[1]}`);
  for (const voice of testimonials) note(`people/${voice[3]}`, `testimonial: ${voice[0]}`);
  for (const post of posts) note(post[5], `news: ${post[1]}`);
  for (const event of events) note(event[6], `event: ${event[0]}`);
  for (const cms of pages) {
    if (cms.hero) note(cms.hero, `page: ${cms.slug}`);
    for (const section of cms.sections) {
      for (const item of [section, ...(section.items ?? [])]) {
        const match = typeof item === 'object' && item?.image?.match(/\/media\/site\/([a-z0-9-]+)\.jpg$/);
        if (match) note(match[1], `page: ${cms.slug}`);
      }
    }
  }
  const rows = Object.entries(credits).sort(([a], [b]) => a.localeCompare(b))
    .map(([photo, credit]) => [credit.title, credit.author, credit.license, [...new Set(usedFor[photo] ?? [])].join(', ')]);
  return [
    { type: 'text', title: 'About these photos', text: 'Each photo was resized and compressed for the web; nothing else was changed. Photos marked CC BY or CC BY-SA may be reused under the same licence with credit to the author named here. The original file and its full licence text are on Wikimedia Commons under the file name shown.' },
    { type: 'text', title: 'Leadership and student photos', text: 'Photos beside leadership messages and student testimonials show the role (an academic gown, a pen, a coin), not the person.' },
    { type: 'table', title: 'Photo credits', columns: ['Wikimedia Commons file', 'Author', 'Licence', 'Used for'], rows },
  ];
}

/** Places every content item not placed before. Returns counts for the CLI. */
export async function applySiteContent(sequelize) {
  const one = async (sql, replacements) => (await sequelize.query(sql, { replacements, type: QueryTypes.SELECT }))[0];
  const run = (sql, replacements) => sequelize.query(sql, { replacements });
  const logged = new Set((await sequelize.query('SELECT item_key FROM site_content_log', { type: QueryTypes.SELECT })).map((row) => row.item_key));
  const counts = { files: await copyAssets(), added: 0, updated: 0 };
  const done = async (key) => { await run('INSERT IGNORE INTO site_content_log (item_key) VALUES (?)', [key]); logged.add(key); };
  /** Runs `place` for a key never placed before; `place` returns false when the item cannot be placed yet. */
  const once = async (key, place) => { if (logged.has(key)) return; if ((await place()) !== false) await done(key); };
  const fillImage = async (table, keyColumn, key, column, url) => {
    const [, meta] = await run(`UPDATE ${table} SET ${column} = ? WHERE ${keyColumn} = ? AND ${SEEDED_IMAGE(column)} AND (${column} IS NULL OR ${column} <> ?)`, [url, key, url]);
    counts.updated += meta?.affectedRows ?? 0;
  };

  for (const [index, [eyebrow, title, subtitle, ctaLabel, ctaUrl, secondaryCtaLabel, secondaryCtaUrl, photo]] of banners.entries()) {
    await once(`banner:${title}`, async () => {
      if (await one('SELECT id FROM banners WHERE title = ?', [title])) return fillImage('banners', 'title', title, 'image_url', img(photo));
      await run(`INSERT INTO banners (placement, eyebrow, title, subtitle, cta_label, cta_url, secondary_cta_label, secondary_cta_url, image_url, sort_order)
        VALUES ('home_hero', ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [eyebrow, title, subtitle, ctaLabel, ctaUrl, secondaryCtaLabel, secondaryCtaUrl, img(photo), index]);
      counts.added += 1;
    });
  }
  for (const [postType, slug, title, excerpt, date, photo, paragraphs] of posts) {
    await once(`post:${slug}`, async () => {
      if (await one('SELECT id FROM posts WHERE slug = ?', [slug])) return fillImage('posts', 'slug', slug, 'cover_image_url', img(photo));
      await run(`INSERT INTO posts (post_type, slug, title, excerpt, body_html, cover_image_url, status, published_at, audience)
        VALUES (?, ?, ?, ?, ?, ?, 'published', ?, 'public')`, [postType, slug, title, excerpt, [excerpt, ...paragraphs].map(p).join(''), img(photo), `${date} 09:00:00`]);
      counts.added += 1;
    });
  }
  for (const [slug, title, excerpt, startsAt, endsAt, venue, photo] of events) {
    await once(`post:${slug}`, async () => {
      if (await one('SELECT id FROM posts WHERE slug = ?', [slug])) return fillImage('posts', 'slug', slug, 'cover_image_url', img(photo));
      const body = [excerpt, 'Entry is free and open to students, parents and the public. Please bring your CNIC or student card for entry.'].map(p).join('');
      await run(`INSERT INTO posts (post_type, slug, title, excerpt, body_html, cover_image_url, event_starts_at, event_ends_at, venue_text, status, published_at, audience)
        VALUES ('event', ?, ?, ?, ?, ?, DATE_SUB(?, INTERVAL 5 HOUR), DATE_SUB(?, INTERVAL 5 HOUR), ?, 'published', '2026-11-01 04:00:00', 'public')`, [slug, title, excerpt, body, img(photo), startsAt, endsAt, venue]);
      counts.added += 1;
    });
  }
  for (const [index, [category, question, answer]] of faqs.entries()) {
    await once(`faq:${question}`, async () => {
      if (await one('SELECT id FROM faqs WHERE question = ?', [question])) return;
      await run('INSERT INTO faqs (category, question, answer, sort_order, is_public) VALUES (?, ?, ?, ?, 1)', [category, question, answer, index]);
      counts.added += 1;
    });
  }
  for (const [index, [name, title, message, slug]] of leadership.entries()) {
    await once(`leader:${name}`, async () => {
      if (await one('SELECT id FROM leadership_profiles WHERE name = ?', [name])) return fillImage('leadership_profiles', 'name', name, 'photo_url', portrait(slug));
      await run('INSERT INTO leadership_profiles (name, title, message, photo_url, sort_order) VALUES (?, ?, ?, ?, ?)', [name, title, message, portrait(slug), index]);
      counts.added += 1;
    });
  }
  for (const [index, [name, programLabel, quote, slug]] of testimonials.entries()) {
    await once(`testimonial:${name}`, async () => {
      if (await one('SELECT id FROM testimonials WHERE name = ?', [name])) return fillImage('testimonials', 'name', name, 'photo_url', portrait(slug));
      await run('INSERT INTO testimonials (name, program_label, quote, photo_url, sort_order, is_public) VALUES (?, ?, ?, ?, ?, 1)', [name, programLabel, quote, portrait(slug), index]);
      counts.added += 1;
    });
  }
  // Leadership and testimonial pictures were illustrations (.svg) before 2026-12-21: swap only those for the photos.
  for (const [table, rows, slugAt] of [['leadership_profiles', leadership, 3], ['testimonials', testimonials, 3]]) {
    for (const row of rows) {
      const [, meta] = await run(`UPDATE ${table} SET photo_url = ? WHERE name = ? AND photo_url = ?`, [portrait(row[slugAt]), row[0], `/media/site/people/${row[slugAt]}.svg`]);
      counts.updated += meta?.affectedRows ?? 0;
    }
  }
  for (const cms of pages) {
    await once(`page:${cms.slug}`, async () => {
      const values = [cms.title, cms.subtitle, cms.hero ? img(cms.hero) : null, JSON.stringify(cms.sections)];
      const existing = await one('SELECT id, version FROM cms_pages WHERE slug = ?', [cms.slug]);
      if (existing) {
        if (Number(existing.version) <= 1) { await run('UPDATE cms_pages SET title = ?, subtitle = ?, hero_image_url = ?, sections = ? WHERE id = ?', [...values, existing.id]); counts.updated += 1; }
        return;
      }
      await run(`INSERT INTO cms_pages (slug, title, subtitle, hero_image_url, sections, status, published_at) VALUES (?, ?, ?, ?, ?, 'published', NOW(3))`, [cms.slug, ...values]);
      counts.added += 1;
    });
  }
  // Bus routes, fares and hostel charges now come live from their modules: the typed copies go, where nobody has edited them.
  await once('fix:live-services', async () => {
    for (const cms of pages.filter((page) => ['hostel', 'transport'].includes(page.slug))) {
      const [, meta] = await run('UPDATE cms_pages SET sections = ? WHERE slug = ? AND version = 1', [JSON.stringify(cms.sections), cms.slug]);
      counts.updated += meta?.affectedRows ?? 0;
    }
    const [, question, answer] = faqs.find((row) => row[1].includes('transport'));
    await run("UPDATE faqs SET answer = ? WHERE question = ? AND answer LIKE '%18 routes%'", [answer, question]);
  });
  for (const [table, keyColumn, column, map] of ASSIGNMENTS) {
    for (const [key, photo] of Object.entries(map)) {
      // Demo records may not exist yet (production, or before `npm run seed`): try again on the next run.
      await once(`image:${table}:${key}`, async () => {
        if (!(await one(`SELECT id FROM ${table} WHERE ${keyColumn} = ?`, [key]))) return false;
        await fillImage(table, keyColumn, key, column, img(photo));
      });
    }
  }

  // The first photo of the Computing Block was withdrawn on 2026-12-27 (decades-old computers, wrong credit): swap only that one.
  const [, withdrawn] = await run('UPDATE buildings SET photo_url = ? WHERE photo_url = ?', [img('computer-lab-class'), img('computer-lab-rows')]);
  counts.updated += withdrawn?.affectedRows ?? 0;

  // The credits page is generated from the photos above, so it is refreshed on every run.
  const credits = JSON.parse(await readFile(path.join(ASSETS, 'credits.json'), 'utf8'));
  const sections = JSON.stringify(creditsPage(credits));
  const subtitle = 'Photos on this website come from Wikimedia Commons and are used under the licences below.';
  if (await one('SELECT id FROM cms_pages WHERE slug = ?', ['image-credits'])) {
    await run('UPDATE cms_pages SET sections = ?, subtitle = ? WHERE slug = ?', [sections, subtitle, 'image-credits']);
  } else {
    await run(`INSERT INTO cms_pages (slug, title, subtitle, sections, status, published_at) VALUES ('image-credits', 'Image credits', ?, ?, 'published', NOW(3))`, [subtitle, sections]);
  }
  return counts;
}
