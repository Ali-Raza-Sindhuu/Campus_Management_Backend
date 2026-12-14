import { idsByCode, insert, isEmpty } from './helpers.js';

/** Development demo data: published vacancies and library catalogue. */
export const productionSafe = false;

const vacancies = [
  ['assistant-professor-computer-science', 'Assistant Professor — Computer Science', 'CS', 'ASST_PROF', 'tenure_track', 3, '2027-01-15',
    'Teach undergraduate and graduate courses and lead research in AI, data science or systems.',
    ['PhD in Computer Science or a closely related field (HEC recognised)', 'At least 3 HEC-recognised journal publications', 'Evidence of teaching excellence', 'Ability to supervise MS and PhD students']],
  ['lecturer-software-engineering', 'Lecturer — Software Engineering', 'SE', 'LECTURER', 'permanent', 2, '2027-01-10',
    'Deliver core software engineering courses and mentor final-year projects.',
    ['MS in Software Engineering or Computer Science (18 years)', 'Industry experience is a plus', 'Strong communication skills']],
  ['lab-engineer-electrical', 'Lab Engineer — Electrical Engineering', 'EE', 'LAB_ENGINEER', 'contract', 1, '2026-12-28',
    'Run power and electronics laboratories and support undergraduate lab sessions.',
    ['BS Electrical Engineering (PEC registered)', 'Familiarity with lab safety and instrumentation', 'MS in progress preferred']],
  ['associate-professor-business', 'Associate Professor — Business Administration', 'BA', 'ASSOC_PROF', 'permanent', 1, '2027-01-31',
    'Provide academic leadership in strategy or marketing and grow the MBA programme.',
    ['PhD in Management Sciences', '10 years of teaching/research experience', '10 HEC-recognised publications']],
  ['admissions-officer', 'Admissions Officer', null, 'OFFICER', 'permanent', 1, '2027-01-05',
    'Counsel applicants, manage admission campaigns and process applications.',
    ['Master\'s degree (16 years)', '2+ years in student services or admissions', 'Excellent communication in English and Urdu']],
];

const books = [
  ['Introduction to Algorithms', 'Cormen, Leiserson, Rivest, Stein', 'MIT Press', '4th', 2022, 'Algorithms; Computer science', '005.1 COR'],
  ['Artificial Intelligence: A Modern Approach', 'Russell, Norvig', 'Pearson', '4th', 2020, 'Artificial intelligence', '006.3 RUS'],
  ['Database System Concepts', 'Silberschatz, Korth, Sudarshan', 'McGraw-Hill', '7th', 2019, 'Databases', '005.74 SIL'],
  ['Operating System Concepts', 'Silberschatz, Galvin, Gagne', 'Wiley', '10th', 2018, 'Operating systems', '005.43 SIL'],
  ['Computer Networking: A Top-Down Approach', 'Kurose, Ross', 'Pearson', '8th', 2021, 'Networks', '004.6 KUR'],
  ['Software Engineering', 'Sommerville', 'Pearson', '10th', 2015, 'Software engineering', '005.1 SOM'],
  ['Clean Code', 'Robert C. Martin', 'Prentice Hall', '1st', 2008, 'Software engineering; Programming', '005.1 MAR'],
  ['Deep Learning', 'Goodfellow, Bengio, Courville', 'MIT Press', '1st', 2016, 'Machine learning; Artificial intelligence', '006.31 GOO'],
  ['Pattern Recognition and Machine Learning', 'Christopher M. Bishop', 'Springer', '1st', 2006, 'Machine learning; Statistics', '006.4 BIS'],
  ['Calculus: Early Transcendentals', 'James Stewart', 'Cengage', '9th', 2020, 'Mathematics; Calculus', '515 STE'],
  ['Linear Algebra and Its Applications', 'David C. Lay', 'Pearson', '6th', 2021, 'Mathematics; Linear algebra', '512.5 LAY'],
  ['Fundamentals of Physics', 'Halliday, Resnick, Walker', 'Wiley', '12th', 2021, 'Physics', '530 HAL'],
  ['Microelectronic Circuits', 'Sedra, Smith', 'Oxford University Press', '8th', 2019, 'Electronics; Electrical engineering', '621.381 SED'],
  ['Electric Machinery Fundamentals', 'Stephen J. Chapman', 'McGraw-Hill', '5th', 2011, 'Electrical engineering; Machines', '621.31 CHA'],
  ['Principles of Marketing', 'Kotler, Armstrong', 'Pearson', '18th', 2020, 'Marketing; Business', '658.8 KOT'],
  ['Corporate Finance', 'Ross, Westerfield, Jaffe', 'McGraw-Hill', '13th', 2022, 'Finance; Business', '658.15 ROS'],
  ['Financial Accounting', 'Weygandt, Kimmel, Kieso', 'Wiley', '11th', 2019, 'Accounting', '657 WEY'],
  ['Strategic Management: Concepts and Cases', 'Fred R. David', 'Pearson', '17th', 2019, 'Management; Strategy', '658.4 DAV'],
  ['Psychology', 'David G. Myers', 'Worth Publishers', '13th', 2021, 'Psychology', '150 MYE'],
  ['Abnormal Psychology', 'Ronald J. Comer', 'Worth Publishers', '11th', 2021, 'Psychology; Clinical psychology', '616.89 COM'],
  ['Epidemiology', 'Leon Gordis', 'Elsevier', '6th', 2018, 'Public health; Epidemiology', '614.4 GOR'],
  ['A History of Pakistan', 'Ian Talbot', 'Hurst', '3rd', 2012, 'History; Pakistan', '954.91 TAL'],
  ['Bang-e-Dra', 'Allama Muhammad Iqbal', 'Iqbal Academy', null, 1924, 'Urdu poetry; Literature', '891.4391 IQB'],
  ['Pride and Prejudice', 'Jane Austen', 'Penguin Classics', null, 1813, 'English literature; Novel', '823.7 AUS'],
  ['An Introduction to Language', 'Fromkin, Rodman, Hyams', 'Cengage', '11th', 2018, 'Linguistics', '410 FRO'],
];

export async function run(sequelize) {
  if (!(await isEmpty(sequelize, 'vacancies'))) return;
  const departmentIds = await idsByCode(sequelize, 'departments');
  const designationIds = await idsByCode(sequelize, 'designations');
  const roomIds = await idsByCode(sequelize, 'rooms');
  const libraryRoom = Object.keys(roomIds).find((code) => code.startsWith('LIB-0'));

  for (const [slug, title, dept, designation, employmentType, positions, closesOn, summary, requirements] of vacancies) {
    await insert(sequelize, 'vacancies', {
      slug, title, departmentId: dept ? departmentIds[dept] : null, designationId: designationIds[designation], employmentType, positions, closesOn,
      summary, requirements, isPublic: true, status: 'published', publishedAt: '2026-12-01 09:00:00',
      description: `${summary} Northbridge offers a competitive salary package, medical cover, research grants, conference support and children's tuition concessions.`,
    });
  }

  let accession = 1;
  for (const [index, [title, authors, publisher, edition, year, subjects, callNumber]] of books.entries()) {
    const itemId = await insert(sequelize, 'library_items', {
      itemType: 'book', isbn: `978${String(1000000000 + index * 7919).slice(0, 10)}`, title, authors, publisher, edition, year, subjects, callNumber,
      language: title === 'Bang-e-Dra' ? 'Urdu' : 'English', isPublic: true,
    });
    const copies = 2 + (index % 4);
    for (let copy = 0; copy < copies; copy += 1) {
      const number = String(accession++).padStart(6, '0');
      await insert(sequelize, 'library_copies', {
        itemId, accessionNo: `NBU-${number}`, barcode: `NB${number}`, locationRoomId: libraryRoom ? roomIds[libraryRoom] : null,
        shelf: `${callNumber.split(' ')[0]}`, status: copy === 0 && index % 3 === 0 ? 'on_loan' : 'available',
      });
    }
  }
}
