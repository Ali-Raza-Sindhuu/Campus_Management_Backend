import { insert, isEmpty } from './helpers.js';

/** Development demo data: banners, news, events, notices, FAQs, leadership, testimonials, CMS pages. */
export const productionSafe = false;

const p = (text) => `<p>${text}</p>`;

const posts = [
  ['news', 'nbu-ranked-among-top-10-young-universities', 'Northbridge ranked among Pakistan\'s top 10 young universities', 'The national rankings place Northbridge in the top ten universities under 30 years old for teaching quality and graduate employability.', '2026-12-10'],
  ['news', 'ai-lab-wins-national-grant', 'AI Research Lab wins PKR 45 million national research grant', 'The grant will fund work on Urdu speech recognition and crop-disease detection for smallholder farmers.', '2026-12-04'],
  ['news', 'students-win-national-hackathon', 'BSSE students take first place at the National Hackathon 2026', 'A team of third-year software engineering students built a blood-donor matching app in 36 hours.', '2026-11-26'],
  ['news', 'new-innovation-park-announced', 'University announces new Innovation & Technology Park', 'A five-storey building for research centres and startup incubation will be added to campus, with construction beginning in 2027.', '2026-11-18'],
  ['news', 'psychology-clinic-opens', 'Free community psychology clinic opens on campus', 'Supervised by licensed clinical psychologists, the clinic offers free counselling sessions to the community.', '2026-11-05'],
  ['news', 'uk-exchange-partnership', 'New student-exchange partnership with a UK university', 'Students in computing and business can now spend a semester abroad with full credit transfer.', '2026-10-22'],
  ['notice', 'spring-2027-admissions-open', 'Spring 2027 admissions are now open', 'Applications for undergraduate and graduate programmes are open until 20 January 2027.', '2026-12-01'],
  ['notice', 'fall-2026-final-exam-schedule', 'Fall 2026 final examination schedule published', 'The date sheet for final examinations starting 4 January 2027 is now available in the Student Portal.', '2026-12-08'],
];

const events = [
  ['open-house-spring-2027', 'Admissions Open House', 'Meet faculty, tour labs and hostels, and get help with your application on the spot.', '2026-12-19 10:00:00', '2026-12-19 15:00:00', 'Convocation Hall'],
  ['ai-for-good-symposium', 'AI for Good Symposium 2027', 'Researchers and industry leaders on responsible AI for agriculture, health and education.', '2027-01-21 09:30:00', '2027-01-21 17:00:00', 'Computing Block, Lecture Hall'],
  ['career-fair-2027', 'Spring Career Fair', 'More than 60 employers recruiting for internships and graduate roles.', '2027-02-24 10:00:00', '2027-02-24 16:00:00', 'Sports Complex'],
  ['annual-sports-gala', 'Annual Sports Gala', 'A week of cricket, football, athletics and e-sports across all faculties.', '2027-03-01 09:00:00', '2027-03-06 18:00:00', 'Sports Complex'],
  ['literary-festival', 'Northbridge Literary Festival', 'Readings, debates and workshops with writers from across South Asia.', '2027-03-18 11:00:00', '2027-03-19 19:00:00', 'Humanities Block'],
  ['convocation-2026', 'Convocation 2026', 'Celebrating the graduating class of 2026.', '2026-06-27 10:00:00', '2026-06-27 14:00:00', 'Convocation Hall'],
];

const faqs = [
  ['Admissions', 'When are admissions open?', 'We admit students twice a year: Fall (applications from June to August) and Spring (applications from December to January). Exact dates are shown on the Admissions page.'],
  ['Admissions', 'How do I apply?', 'Create an applicant account, complete the online application form, upload your documents and pay the application fee. You can track every step from your applicant dashboard.'],
  ['Admissions', 'Is there an entry test?', 'Most undergraduate programmes require the Northbridge Admission Test or an equivalent NTS/SAT score. Graduate programmes may also include an interview.'],
  ['Admissions', 'Can I apply for more than one programme?', 'Yes. You can list up to three programme preferences in one application, in order of priority.'],
  ['Fees & scholarships', 'How much is the tuition fee?', 'Fees differ by programme. See the Fee Structure page for a semester-by-semester breakdown of every programme.'],
  ['Fees & scholarships', 'What scholarships are available?', 'We offer merit, need-based, sports, Hafiz-e-Quran, employee-ward and externally funded scholarships. More than a third of our students receive financial support.'],
  ['Fees & scholarships', 'Can I pay fees in instalments?', 'Yes. Semester fees can be paid in two instalments on request through the Finance Office.'],
  ['Campus life', 'Is hostel accommodation available?', 'Yes, separate boys\' and girls\' hostels on campus offer furnished rooms, mess and 24-hour security. Allocation is on a first-come, merit-based basis.'],
  ['Campus life', 'Does the university provide transport?', 'University buses run on 18 routes across the city. Students subscribe each semester through the Student Portal.'],
  ['Academics', 'What is the grading system?', 'We use a 4.00 CGPA scale. A minimum CGPA of 2.00 is required to graduate from undergraduate programmes and 2.50 from graduate programmes.'],
  ['Academics', 'Are the degrees HEC recognised?', 'Yes. Northbridge is chartered and recognised by the Higher Education Commission, and engineering programmes are accredited by PEC.'],
  ['International', 'Can international students apply?', 'Yes. International applicants apply online and submit an equivalence certificate from IBCC for foreign qualifications.'],
];

const leadership = [
  ['Prof. Dr. Tariq Mahmood', 'Vice-Chancellor', 'Welcome to Northbridge. For over 25 years we have believed that a university is measured by the difference its graduates make. Our single, green campus brings together students, researchers and industry so that ideas move quickly from the classroom to the community. I invite you to visit us and see that spirit for yourself.'],
  ['Prof. Dr. Saima Qureshi', 'Pro Vice-Chancellor (Academics)', 'Our curricula are reviewed every year with industry advisory boards so that what you learn today is what the world needs tomorrow.'],
  ['Mr. Haris Iqbal', 'Registrar', 'The Registrar\'s Office keeps every student\'s academic journey — from admission to degree — accurate, transparent and on time.'],
  ['Ms. Farah Naz', 'Director Finance', 'We work to keep a Northbridge education affordable through transparent fees and generous scholarships.'],
];

const testimonials = [
  ['Ali Hassan', 'BS Computer Science, Class of 2024 — now at a global tech company', 'The final year project and the AI lab gave me real experience. I had two job offers before my convocation.'],
  ['Maham Fatima', 'BBA, Class of 2023 — founder of a retail startup', 'The incubation centre helped me register my company while I was still a student. Faculty mentors still advise me today.'],
  ['Hamza Sheikh', 'MS Computer Science, current student', 'Evening classes let me keep working full-time. My thesis supervisor connected me with researchers abroad.'],
];

const page = (slug, title, subtitle, sections) => ({ slug, title, subtitle, sections, status: 'published', publishedAt: new Date() });

const pages = [
  page('history', 'Our history', 'From one building in 1998 to a 120-acre campus.', [
    { type: 'timeline', items: [
      { year: '1998', title: 'Founded', text: 'Northbridge opens with 240 students in what is now the Administration Block.' },
      { year: '2005', title: 'Science Complex', text: 'Laboratories for physics, chemistry and bioscience open.' },
      { year: '2009', title: 'Central Library', text: 'A three-storey library with HEC Digital Library access opens.' },
      { year: '2012', title: 'Computing Block', text: 'Computer Science moves into a dedicated building with 14 labs.' },
      { year: '2016', title: 'Convocation Hall', text: 'A 1,200-seat auditorium hosts the first on-campus convocation.' },
      { year: '2024', title: 'HEC W-category', text: 'Northbridge is placed in the highest HEC category.' },
    ] },
  ]),
  page('campus-life', 'Campus life', 'Societies, sport, culture and a community that feels like home.', [
    { type: 'text', title: 'More than a degree', text: 'With 40+ student societies, a sports complex, a literary festival and a startup incubator, there is always something happening on campus.' },
    { type: 'cards', title: 'Get involved', items: [
      { title: 'Student societies', text: 'From robotics and debating to dramatics and community service — or start your own.' },
      { title: 'Sports', text: 'Indoor courts, a pool, cricket and football grounds, and inter-university leagues.' },
      { title: 'Arts & culture', text: 'Music, theatre, photography and the annual literary festival.' },
      { title: 'Community service', text: 'Teach in local schools, run blood drives and volunteer at the free clinic.' },
      { title: 'Entrepreneurship', text: 'Pitch competitions, mentoring and seed funding through the incubation centre.' },
      { title: 'Wellbeing', text: 'Free counselling, a medical centre and quiet spaces across campus.' },
    ] },
  ]),
  page('research', 'Research', 'Solving problems that matter — locally and globally.', [
    { type: 'text', title: 'Research at Northbridge', text: 'Our Office of Research, Innovation & Commercialization (ORIC) supports more than 120 funded projects, 9 research centres and an active technology-transfer programme.' },
    { type: 'cards', title: 'Research centres', items: [
      { title: 'Centre for Artificial Intelligence', text: 'Urdu language technology, computer vision and AI for agriculture.' },
      { title: 'Energy Systems Lab', text: 'Smart grids, solar integration and energy efficiency.' },
      { title: 'Centre for Public Health Research', text: 'Maternal health, infectious disease surveillance and health policy.' },
      { title: 'Business Analytics Centre', text: 'Data-driven decision making for SMEs and the public sector.' },
    ] },
    { type: 'stats', items: [
      { label: 'Funded projects', value: '120+' }, { label: 'Research centres', value: '9' }, { label: 'Publications (2026)', value: '640' }, { label: 'Patents filed', value: '18' },
    ] },
  ]),
  page('hostel', 'Hostels', 'Safe, comfortable on-campus living.', [
    { type: 'text', title: 'Living on campus', text: 'Iqbal Hall (boys) and Fatima Jinnah Hall (girls) offer furnished rooms, a mess serving three meals a day, common rooms, laundry and 24-hour security with resident wardens.' },
    { type: 'table', title: 'Room types and charges (per semester)', columns: ['Room type', 'Occupancy', 'Charges (PKR)'], rows: [['Single', '1', '95,000'], ['Double', '2', '70,000'], ['Triple', '3', '55,000']] },
    { type: 'text', title: 'How to apply', text: 'Enrolled students apply through the Student Portal before each semester. New students can request accommodation when accepting their admission offer.' },
  ]),
  page('transport', 'Transport', 'University buses across the city.', [
    { type: 'text', title: 'Getting to campus', text: 'University buses run on 18 routes covering all major areas of the city, with morning and evening shifts.' },
    { type: 'table', title: 'Popular routes', columns: ['Route', 'Key stops', 'First pickup'], rows: [['R-01', 'DHA Phase 5 · Cavalry Ground · Walton', '6:45 AM'], ['R-04', 'Model Town · Faisal Town · Barkat Market', '6:50 AM'], ['R-07', 'Johar Town · Wapda Town · Thokar', '7:00 AM'], ['R-12', 'Shahdara · Ravi Road · Data Darbar', '6:30 AM']] },
    { type: 'text', title: 'Fares', text: 'Semester transport charges are PKR 28,000 for all routes. Subscribe through the Student Portal at the start of each semester.' },
  ]),
  page('international-students', 'International students', 'Study in Pakistan at Northbridge.', [
    { type: 'text', title: 'Welcome', text: 'Students from 14 countries study at Northbridge. Our International Office helps with admission, equivalence, visas and accommodation.' },
    { type: 'list', title: 'Requirements', items: ['IBCC equivalence certificate for foreign qualifications', 'Valid passport', 'English proficiency (IELTS 6.0 or equivalent) for non-native speakers', 'Study visa issued by the Government of Pakistan'] },
    { type: 'text', title: 'Contact', text: 'International Office, Administration Block — international@northbridge.edu.pk' },
  ]),
  page('privacy', 'Privacy policy', 'How we handle your personal information.', [
    { type: 'text', title: 'What we collect', text: 'We collect the information you provide in forms (such as your name, email and phone number) only to respond to your request or process your application.' },
    { type: 'text', title: 'How we use it', text: 'Your information is used for admissions, academic administration and communication from the university. We do not sell personal data.' },
    { type: 'text', title: 'Contact', text: 'For privacy questions, email privacy@northbridge.edu.pk.' },
  ]),
  page('terms', 'Terms of use', 'Rules for using this website.', [
    { type: 'text', title: 'Use of this website', text: 'Content on this website is provided for information. Programme details and fees may change; the official prospectus and your offer letter prevail.' },
  ]),
];

export async function run(sequelize) {
  if (!(await isEmpty(sequelize, 'posts'))) return;

  const banners = [
    ['Spring 2027 admissions open', 'Shape what comes next', 'Undergraduate and graduate programmes across five faculties on one green campus. Applications close 20 January 2027.', 'Apply now', '/admissions', 'Explore programmes', '/academics/programs', '/images/campus-hero.png'],
    ['Research that matters', 'Ideas that leave the lab', 'From Urdu speech recognition to smart grids, our researchers work on problems that change lives.', 'Discover research', '/research', null, null, '/images/campus-hero.png'],
    ['Life at Northbridge', 'A campus that feels like home', 'Forty societies, a sports complex and hostels for boys and girls — all within walking distance.', 'See campus life', '/campus/life', 'Visit campus', '/campus/facilities', '/images/students.png'],
  ];
  for (const [index, [eyebrow, title, subtitle, ctaLabel, ctaUrl, secondaryCtaLabel, secondaryCtaUrl, imageUrl]] of banners.entries()) {
    await insert(sequelize, 'banners', { placement: 'home_hero', eyebrow, title, subtitle, ctaLabel, ctaUrl, secondaryCtaLabel, secondaryCtaUrl, imageUrl, sortOrder: index });
  }

  for (const [postType, slug, title, excerpt, date] of posts) {
    await insert(sequelize, 'posts', {
      postType, slug, title, excerpt, status: 'published', publishedAt: `${date} 09:00:00`, audience: 'public',
      bodyHtml: [excerpt, 'The announcement was welcomed by students, faculty and partners. The university will share further details through its official channels in the coming weeks.', 'For more information, contact the Office of Communications at media@northbridge.edu.pk.'].map(p).join(''),
    });
  }
  for (const [slug, title, excerpt, startsAt, endsAt, venueText] of events) {
    await insert(sequelize, 'posts', {
      postType: 'event', slug, title, excerpt, eventStartsAt: startsAt, eventEndsAt: endsAt, venueText,
      status: 'published', publishedAt: '2026-11-01 09:00:00', audience: 'public',
      bodyHtml: [excerpt, 'Entry is free and open to students, parents and the public. Please bring your CNIC or student card for entry.'].map(p).join(''),
    });
  }
  for (const [index, [category, question, answer]] of faqs.entries()) await insert(sequelize, 'faqs', { category, question, answer, sortOrder: index, isPublic: true });
  for (const [index, [name, title, message]] of leadership.entries()) await insert(sequelize, 'leadership_profiles', { name, title, message, sortOrder: index });
  for (const [index, [name, programLabel, quote]] of testimonials.entries()) await insert(sequelize, 'testimonials', { name, programLabel, quote, sortOrder: index, isPublic: true });
  for (const cmsPage of pages) await insert(sequelize, 'cms_pages', cmsPage);
}
