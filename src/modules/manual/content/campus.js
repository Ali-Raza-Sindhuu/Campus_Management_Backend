import { entry, field, link, need, section, stage, table } from '../kit.js';

export default [
  entry({
    id: 'buildings', name: 'Buildings', path: '/admin/campus/buildings', permission: 'campus.buildings.view',
    description: 'A card for each building with its rooms, seats and how much of its teaching space is used. Opening one shows its floors and rooms.',
    steps: [
      'Search by name or code, or filter by Type and State.',
      'Click "New building", enter Code, Name, Type and floors, then "Add building".',
      'Open the building and use "Add rooms" on a floor, or "Room" for a single room.',
      'Use "Edit", or "More actions" to mark it in use, closed or under renovation.',
    ],
    note: 'A new building starts as planned. The code cannot change once it has rooms. A building with rooms cannot be deleted, and it cannot be taken out of use while classes or bookings use its rooms.',
    form: {
      sections: [
        section('Name and use', [field('Code *', 'CSB', 'text', 'For example CSB'), field('Name *', 'Example Science Block'), field('Type *', 'Academic', 'select'), field('Looked after by', 'Computer Science', 'select')]),
        section('Floors and size', [field('Floors above ground *', '3', 'text', 'Counts the ground floor'), field('Basement floors', '0'), field('Year built', '2015')]),
        section('Website', [field('Show on the public website', 'Yes', 'check'), field('Description', 'Classrooms and computer labs.', 'area')]),
      ],
      actions: ['Cancel', 'Add building'],
      data: table(['Building', 'Code', 'Type', 'Rooms', 'Seats', 'Week used'], [['Example Science Block', 'CSB', 'Academic', '24', '960', '42%'], ['Sample Library', 'LIB', 'Library', '6', '300', '—']]),
    },
    flow: {
      needs: [need('Departments', 'departments', 'Optional: who looks after it')],
      stages: [
        stage('Add building', 'buildings', 'Floors are made from the floor counts'),
        stage('Add rooms', 'rooms', 'Single rooms or a run of numbers on a floor'),
        stage('Put to use', 'buildings', 'Mark in use; rooms serve classes and hostels', [link('Timetable', 'timetable'), link('Hostels', 'hostels-beds')]),
      ],
      arrows: ['add', 'open'],
      returnLabel: 'Use "Edit"; a floor with rooms cannot be removed',
    },
  }),
  entry({
    id: 'rooms', name: 'Rooms', path: '/admin/campus/rooms', permission: 'campus.rooms.view',
    description: 'Finds rooms by place, size or equipment and shows how much each is used. Opening a room shows its week, bookings, assets and maintenance.',
    steps: [
      'Switch between "All rooms", "Teaching rooms" and "Not available", or use the filters.',
      'Click "New room", choose Building and Floor, enter Number and Seats, then "Add room".',
      'Click a row to open the room; use "Edit" or "Book".',
      'Under "More actions" choose "Close room", "Put under maintenance" or "Open again".',
      'Click "Features" to keep the list of equipment a room can have.',
    ],
    note: 'The room code is made from building, floor and number and cannot change. Exam seats cannot exceed capacity, and capacity cannot drop below a class that meets there. Closing a room first lists the classes and bookings affected.',
    form: {
      sections: [
        section('Place', [field('Building *', 'Example Science Block', 'select'), field('Floor *', 'Floor 1', 'select'), field('Number *', '101', 'text', 'Code: CSB-1-101'), field('Name', 'Seminar Hall A')]),
        section('Use and seats', [field('Room type *', 'Classroom', 'select'), field('Seats *', '40'), field('Seats in an exam', '20', 'text', '0 means no exams here.'), field('Can be booked', 'Yes', 'check'), field('A wheelchair can get in', 'Yes', 'check')]),
      ],
      actions: ['Cancel', 'Add room'],
      data: table(['Room', 'Place', 'Seats', 'Has', 'Week used', 'State'], [['CSB-1-101', 'Example Science Block, Floor 1', '40', 'Projector', '38%', 'In use'], ['CSB-2-204', 'Example Science Block, Floor 2', '30', 'Nothing listed', '0%', 'Under maintenance']]),
    },
    flow: {
      needs: [need('Building with floors', 'buildings', 'Every room sits on a floor'), need('Departments', 'departments', 'Optional: the owning department')],
      stages: [
        stage('Add room', 'rooms', 'Type, seats and equipment'),
        stage('Use it', 'timetable', 'Classes, exams and bookings share rooms', [link('Bookings', 'room-bookings'), link('Exam seating', 'seating-invigilation')]),
        stage('Look after it', 'maintenance', 'Repairs and assets are tracked per room', [link('Assets', 'assets')]),
      ],
      arrows: ['schedule', 'maintain'],
      returnLabel: 'Use "Edit" for seats and equipment; "Open again" to reopen',
    },
  }),
  entry({
    id: 'room-bookings', name: 'Room bookings', path: '/admin/campus/room-bookings', permission: 'campus.room-bookings.view',
    description: 'Shows all rooms for a day on one timeline, lists bookings, and lists classes or bookings left in a closed room.',
    steps: [
      'In "Day" view choose a date and building; click a free hour, or "Book a room".',
      'Set Date, From and To, a Title, pick one of the free rooms and click "Book room".',
      'Set "Repeat every week until" for a weekly booking.',
      'In "List" view use the row menu: "Move to another room" or "Cancel booking" (with a reason).',
      'Check "Needs a room" for anything planned in a closed room.',
    ],
    note: 'A room is never given twice and past times are refused. Repeats run at most 26 weeks and every week must be free. Exam and test bookings are changed in Examinations or Admissions, not here.',
    form: {
      sections: [
        section('When', [field('Date *', '2027-01-12', 'date'), field('From *', '09:00'), field('To *', '10:00'), field('Repeat every week until', '2027-02-09', 'date', 'Leave empty for one day. All weeks must be free.')]),
        section('What for', [field('Type', 'Meeting', 'select'), field('Title *', 'Faculty board meeting')]),
        section('Room', [field('People', '12'), field('Free room', 'CSB-1-101 (40 seats)', 'select')]),
      ],
      actions: ['Cancel', 'Book room'],
      data: table(['Booking', 'When', 'Room', 'Booked by'], [['Faculty board meeting', '2027-01-12, 09:00 to 10:00', 'CSB-1-101', 'Sana Example'], ['Coding society seminar', '2027-01-14, 14:00 to 16:00', 'CSB-2-201', 'Bilal Sample']]),
    },
    flow: {
      needs: [need('Bookable rooms', 'rooms', 'Open rooms marked "Can be booked"'), need('Timetable', 'timetable', 'Class times are blocked automatically')],
      stages: [
        stage('Find free time', 'room-bookings', 'The day view shows classes, exams and bookings'),
        stage('Book', 'room-bookings', 'Pick a room free for the whole time'),
        stage('Change', 'room-bookings', 'Move or cancel an upcoming booking', [link('Exam schedule', 'date-sheet')]),
      ],
      arrows: ['reserve', 'if needed'],
      returnLabel: 'Cancel with a reason, or move to another free room',
    },
  }),
  entry({
    id: 'maintenance', name: 'Maintenance', path: '/admin/campus/maintenance', permission: 'campus.maintenance.view',
    description: 'A board of repair requests by state: Open, In progress, On hold and Resolved.',
    steps: [
      'Click "New request", choose a room or only the building, describe the problem and click "Add request".',
      'Tick "Close the room until this is fixed" if nobody should use it.',
      'Open a card, choose "Who does it" and click "Start work", or "Put on hold".',
      'Press "Add photo" to show the problem, and later the finished work.',
      'Click "Resolve", write what was done and click "Mark resolved".',
    ],
    note: 'Work cannot start until someone is assigned, and resolving needs a note. A request holds up to 4 photos of the problem and 4 of the work. A closed room reopens when its last blocking request is resolved. Resolved cards show for 30 days; "Open again" reopens one.',
    form: {
      sections: [
        section('Where', [field('Room', 'CSB-1-101, Seminar Hall A', 'select'), field('Or building', '', 'select')]),
        section('Problem', [field('In a few words *', 'Projector does not turn on'), field('Kind of work', 'IT', 'select'), field('Priority', 'High', 'select'), field('Details', 'Power light stays off.', 'area'), field('Close the room until this is fixed', 'No', 'check')]),
        section('Who does it', [field('Person', 'Usman Sample (EMP-0042)', 'select', 'Can be chosen later.')]),
      ],
      actions: ['Cancel', 'Add request'],
      data: table(['Request', 'Place', 'Priority', 'State', 'Person'], [['Projector does not turn on', 'CSB-1-101', 'High', 'Open', 'Usman Sample'], ['Leaking tap', 'Example Science Block', 'Low', 'Resolved', 'Nobody yet']]),
    },
    flow: {
      needs: [need('Building or room', 'buildings', 'Where the problem is'), need('Employees', 'employees', 'Who will do the work')],
      stages: [
        stage('Report', 'maintenance', 'Place, problem, kind of work and priority'),
        stage('Work on it', 'maintenance', 'Assign a person, start or hold', [link('Assets', 'assets')]),
        stage('Resolve', 'maintenance', 'Note what was done; room and asset return to use', [link('Room', 'rooms')]),
      ],
      arrows: ['assign', 'finish'],
      returnLabel: 'Use "Open again" if the problem comes back',
    },
  }),
  entry({
    id: 'assets', name: 'Assets', path: '/admin/campus/assets', permission: 'campus.assets.view',
    description: 'The register of furniture and equipment: where each item is, its cost and warranty, and where it has been.',
    steps: [
      'Search by tag, name, model or serial number, or filter by Category, Building and State.',
      'Click "Add items", choose Category, Name, number of items and Room, then "Add to register".',
      'Click a row to see details; use "Edit" or "Report a problem".',
      'Click "Move or dispose", choose what happens and save with "Move" or "Dispose".',
      'Click "Categories" to add, rename or delete the kinds of items.',
      'Click "Labels" to print barcode labels of the items shown in the list.',
    ],
    note: 'Each item gets its own tag. Without a room it goes to the store. Items with a serial number are added one at a time. Disposal needs a reason and is final. The category cannot be changed later.',
    form: {
      sections: [
        section('Item', [field('Category *', 'Furniture', 'select'), field('Name *', 'Student chair'), field('Make and model', 'Sample Model C2'), field('Serial number', '')]),
        section('How many and where', [field('Items *', '40'), field('Room', 'CSB-1-101', 'select')]),
        section('Purchase', [field('Bought on', '2026-11-20', 'date'), field('Cost of one (PKR)', 'PKR 6,500'), field('Warranty until', '2027-11-20', 'date')]),
        section('Care', [field('Looked after by', 'Usman Sample', 'select'), field('Notes', '', 'area')]),
      ],
      actions: ['Cancel', 'Add to register'],
      data: table(['Tag', 'Item', 'Where', 'Cost', 'Warranty', 'State'], [['FRN-0001', 'Student chair', 'CSB-1-101', 'PKR 6,500', '2027-11-20', 'In use'], ['ITE-0007', 'Projector', 'Store', 'PKR 125,000', 'None', 'In store']]),
    },
    flow: {
      needs: [need('Rooms', 'rooms', 'Where items are placed'), need('Employees', 'employees', 'Optional: who looks after them')],
      stages: [
        stage('Register', 'assets', 'Items get tag numbers'),
        stage('Move or repair', 'assets', 'Each move is kept in the history', [link('Maintenance', 'maintenance')]),
        stage('Dispose', 'assets', 'With a reason; stays in the register'),
      ],
      arrows: ['place', 'retire'],
      returnLabel: 'Move items again as needed; a disposed item cannot return',
    },
  }),
];
