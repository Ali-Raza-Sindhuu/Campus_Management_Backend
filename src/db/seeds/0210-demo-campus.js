import { idsByCode, insert, isEmpty } from './helpers.js';

/** Development demo data: one campus → buildings → floors → rooms (docs/01 §5). */
export const productionSafe = false;

// code, name, type, floors, basements, gender, dept, year, area, photo, description, room plan per floor [type, count, capacity, name?]
const buildings = [
  ['CSB', 'Computing Block', 'academic', 4, 0, 'none', 'CS', 2012, 86000, null,
    'Home of Computer Science and Software Engineering with 14 computer labs, an AI research lab and a 24/7 project studio.',
    [['computer_lab', 4, 50, 'Computer Lab'], ['classroom', 6, 60], ['faculty_office', 6, 2]]],
  ['ENG', 'Engineering Block', 'academic', 3, 1, 'none', 'EE', 2008, 92000, null,
    'Electrical engineering laboratories for power, electronics, communication and control, plus lecture halls.',
    [['lab', 4, 40, 'Engineering Lab'], ['lecture_hall', 2, 120, 'Lecture Hall'], ['classroom', 4, 60]]],
  ['BUS', 'Business School', 'academic', 4, 0, 'none', 'BA', 2015, 74000, null,
    'Case-method classrooms, a Bloomberg finance lab, incubation centre and executive education suites.',
    [['classroom', 6, 55], ['seminar_room', 2, 30, 'Case Room'], ['faculty_office', 5, 2]]],
  ['SCI', 'Science Complex', 'academic', 3, 0, 'none', 'PHY', 2005, 88000, null,
    'Physics, chemistry and bioscience laboratories with a central instrumentation facility.',
    [['lab', 5, 36, 'Science Lab'], ['classroom', 4, 60], ['lecture_hall', 1, 150, 'Science Lecture Theatre']]],
  ['HUM', 'Humanities Block', 'academic', 3, 0, 'none', 'ENG', 2010, 52000, null,
    'Classrooms, a language lab and the psychology clinic for supervised counselling practice.',
    [['classroom', 6, 50], ['lab', 1, 30, 'Language Lab'], ['faculty_office', 4, 2]]],
  ['LIB', 'Central Library', 'library', 3, 1, 'none', null, 2009, 64000, null,
    'Over 120,000 print volumes, HEC Digital Library access, silent reading halls and bookable group study rooms.',
    [['library_space', 2, 200, 'Reading Hall'], ['meeting_room', 4, 8, 'Group Study Room']]],
  ['ADM', 'Administration Block', 'administrative', 3, 0, 'none', null, 1998, 40000, null,
    'Admissions office, registrar, finance, HR and the Vice-Chancellor\'s secretariat — the university\'s first building.',
    [['admin_office', 6, 6], ['meeting_room', 2, 20, 'Board Room']]],
  ['AUD', 'Convocation Hall', 'auditorium', 1, 0, 'none', null, 2016, 30000, null,
    'A 1,200-seat auditorium for convocations, conferences and cultural events.',
    [['auditorium', 1, 1200, 'Main Auditorium'], ['exam_hall', 1, 400, 'Examination Hall']]],
  ['SPC', 'Sports Complex', 'sports', 2, 0, 'none', null, 2018, 58000, null,
    'Indoor courts, gymnasium, swimming pool, cricket ground and floodlit football pitch.',
    [['sports', 3, 60, 'Sports Hall']]],
  ['BH1', 'Iqbal Hall (Boys Hostel)', 'hostel', 4, 0, 'male', null, 2011, 70000, null,
    'Furnished single, double and triple rooms with mess, common rooms and 24-hour security.',
    [['hostel_room', 12, 2, 'Room']]],
  ['GH1', 'Fatima Jinnah Hall (Girls Hostel)', 'hostel', 4, 0, 'female', null, 2013, 68000, null,
    'Secure on-campus residence with a female warden, mess, study rooms and laundry.',
    [['hostel_room', 12, 2, 'Room']]],
  ['MED', 'University Medical Centre', 'medical', 1, 0, 'none', 'PH', 2014, 12000, null,
    'Free primary care for students and staff, a pharmacy and a counselling desk.',
    [['admin_office', 4, 2, 'Clinic']]],
  ['CAF', 'Food Court', 'cafeteria', 1, 0, 'none', null, 2017, 15000, null,
    'Eight food outlets and seating for 600, open from breakfast to late evening.',
    [['cafeteria', 1, 600, 'Food Court']]],
  ['MSQ', 'Central Mosque', 'mosque', 1, 0, 'none', null, 2004, 18000, null,
    'A serene mosque accommodating 1,500 worshippers, with separate prayer areas.',
    [['prayer_room', 1, 1500, 'Prayer Hall']]],
  ['ICT', 'Innovation & Technology Park', 'academic', 5, 0, 'none', 'SE', null, 120000, null,
    'Planned expansion: research centres, startup incubation and industry labs. Construction begins in 2027.',
    []],
];

const roomFeatureMap = {
  computer_lab: ['PROJECTOR', 'AC', 'LAB_PC', 'WIFI'],
  lab: ['PROJECTOR', 'AC', 'WIFI'],
  classroom: ['PROJECTOR', 'AC', 'WIFI'],
  lecture_hall: ['PROJECTOR', 'AC', 'SOUND', 'WIFI'],
  seminar_room: ['SMART_BOARD', 'AC', 'VIDEO_CONF', 'WIFI'],
  auditorium: ['PROJECTOR', 'AC', 'SOUND', 'VIDEO_CONF'],
  meeting_room: ['SMART_BOARD', 'AC', 'VIDEO_CONF'],
  library_space: ['AC', 'WIFI'],
};

const floorName = (level) => (level < 0 ? `Basement ${Math.abs(level)}` : level === 0 ? 'Ground Floor' : `Floor ${level}`);

export async function run(sequelize) {
  if (!(await isEmpty(sequelize, 'buildings'))) return;
  const departmentIds = await idsByCode(sequelize, 'departments');
  const featureIds = await idsByCode(sequelize, 'features');

  for (const [code, name, buildingType, totalFloors, basementFloors, genderRestriction, dept, yearBuilt, area, photoUrl, description, plan] of buildings) {
    const planned = code === 'ICT';
    const buildingId = await insert(sequelize, 'buildings', {
      code, name, buildingType, status: planned ? 'planned' : 'active', totalFloors, basementFloors, genderRestriction,
      managedByDepartmentId: dept ? departmentIds[dept] : null, yearBuilt, coveredAreaSqft: area, photoUrl, description,
      isPublic: true, latitude: 31.4697 + Math.random() * 0.004, longitude: 74.4087 + Math.random() * 0.004,
    });

    const floorIds = [];
    for (let level = -basementFloors; level < totalFloors; level += 1) {
      floorIds.push({ level, id: await insert(sequelize, 'floors', { buildingId, level, name: floorName(level) }) });
    }
    const usableFloors = floorIds.filter((floor) => floor.level >= 0);
    let roomIndex = 0;
    for (const [roomType, count, capacity, label] of plan) {
      for (let n = 0; n < count; n += 1) {
        const floor = usableFloors[roomIndex % usableFloors.length];
        roomIndex += 1;
        const number = `${floor.level}${String(roomIndex).padStart(2, '0')}`;
        const roomId = await insert(sequelize, 'rooms', {
          code: `${code}-${floor.level}-${number}`, buildingId, floorId: floor.id, number,
          name: label ? `${label} ${n + 1}` : null, roomType, capacity,
          examCapacity: ['classroom', 'lecture_hall', 'exam_hall', 'auditorium'].includes(roomType) ? Math.floor(capacity * 0.6) : 0,
          ownerDepartmentId: dept && ['computer_lab', 'lab', 'faculty_office'].includes(roomType) ? departmentIds[dept] : null,
          isBookable: !['hostel_room', 'faculty_office', 'admin_office', 'prayer_room', 'cafeteria'].includes(roomType),
          isAccessible: floor.level === 0, status: 'active',
        });
        for (const feature of roomFeatureMap[roomType] ?? []) {
          await sequelize.query('INSERT INTO room_features (room_id, feature_id, quantity) VALUES (?, ?, ?)', {
            replacements: [roomId, featureIds[feature], feature === 'LAB_PC' ? capacity : 1],
          });
        }
      }
    }
  }
}
