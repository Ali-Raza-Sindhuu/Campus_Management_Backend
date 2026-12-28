import { entry, field, link, need, section, stage, table } from '../kit.js';

export default [
  entry({
    id: 'library-catalogue', name: 'Library catalogue', path: '/admin/library', permission: 'library.catalogue.view',
    description: 'The titles the library holds, their copies and how many are on the shelf.',
    steps: [
      'Search by title, author, ISBN or barcode, or filter by Type and Copies.',
      'Click "Add title", type the ISBN and press "Fill from ISBN", or fill Title and Authors yourself. Set the number of copies and Room, then "Save".',
      'Open a title and use "Add copies", or "Change" on one copy to set its state, room or shelf.',
      'Press "Labels" to print barcode labels for all copies, or the printer sign beside one copy.',
      'Use "Edit" for details, or "More actions" then "Delete title".',
    ],
    note: '"Fill from ISBN" needs the internet and does not know every book; check the fields before you save. Each copy gets its own accession number and barcode. An ISBN is listed once. A title ever lent or reserved cannot be deleted. A copy on loan or kept for a reader changes only at the desk.',
    form: {
      sections: [
        section('The work', [field('Title *', 'Introduction to Example Systems'), field('Authors *', 'A. Sample, B. Example', 'text', 'Separate them with commas.'), field('Type', 'Book', 'select'), field('ISBN', '9780000000000')]),
        section('In the library', [field('Call number', '005.1 SAM'), field('Price in rupees', 'PKR 2,500', 'text', 'Suggested charge when a copy is lost.'), field('Show in the catalogue on the website', 'Yes', 'check')]),
        section('First copies', [field('Copies', '3'), field('Room', 'Main reading room', 'select')]),
      ],
      actions: ['Cancel', 'Save'],
      data: table(['Title', 'Type', 'On the shelf', 'Waiting'], [['Introduction to Example Systems', 'Book', '2 of 3', '—'], ['Sample Studies Journal', 'Journal', '0 of 1', '2 waiting']]),
    },
    flow: {
      needs: [need('Library rooms', 'rooms', 'Rooms in a building of type library')],
      stages: [
        stage('Add title', 'library-catalogue', 'Details of the work'),
        stage('Add copies', 'library-catalogue', 'Each copy gets a barcode'),
        stage('Lend', 'library-desk', 'Copies are lent and returned at the desk', [link('Library desk', 'library-desk')]),
      ],
      arrows: ['stock', 'circulate'],
      returnLabel: 'Use "Edit" or "Change"; withdraw copies no longer used',
    },
  }),
  entry({
    id: 'library-desk', name: 'Library desk', path: '/admin/library/circulation', permission: 'library.circulation.view',
    description: 'Lends and takes back books, and shows loans, reservations and the borrowing limits.',
    steps: [
      'On "Desk" choose "Lend", find the reader, scan the barcode and press Enter.',
      'Choose "Take back" and scan the book; the reader is found from it.',
      'From a loan’s menu choose "Renew" or "Lost or damaged".',
      'Use "Reserve a title" for a reader when no copy is on the shelf.',
      'Check the "Loans", "Reservations" and "Limits" tabs; change limits and "Save".',
    ],
    note: 'Borrowing is blocked by an overdue book, the loan limit, an inactive reader or unpaid fines above the limit. Only students are fined. By default: students 4 books for 14 days, staff 10 for 30, fine PKR 20 a day.',
    form: {
      sections: [section('Desk', [field('Reader', 'Ayesha Example · NBU-FA26-500001'), field('Barcode of the book', 'NB000123', 'text', 'Scan or type, then Enter')])],
      actions: ['Lend'],
      data: table(['Book', 'Reader', 'Due', 'Fine'], [['Introduction to Example Systems', 'Ayesha Example', 'Due in 3 days', '—'], ['Sample Studies Journal', 'Bilal Sample', '5 days late', 'PKR 100']]),
    },
    flow: {
      needs: [need('Titles and copies', 'library-catalogue', 'A copy with a barcode'), need('Reader', 'all-students', 'Active student or employee')],
      stages: [
        stage('Lend', 'library-desk', 'Due date follows the limits'),
        stage('Take back', 'library-desk', 'Late, lost or damaged may add a fine', [link('Fines', 'fines')]),
        stage('Next reader', 'library-desk', 'A reserved copy is kept for the next in line', [link('Catalogue', 'library-catalogue')]),
      ],
      arrows: ['return', 'if reserved'],
      returnLabel: 'Renew a loan, or cancel a reservation',
    },
  }),
  entry({
    id: 'hostels-beds', name: 'Hostels', path: '/admin/hostel', permission: 'hostel.hostels.view',
    description: 'Shows each hostel and its free beds. Opening one gives a bed map, the term charges and incidents.',
    steps: [
      'Open a hostel; click "Add N beds" if beds are not set up yet.',
      'On "Beds", click a bed to see who is there, move them, end the stay, or close and open a free bed.',
      'On "Charges", enter the amount per student per term for each room size and click "Save".',
      'On "Incidents", click "Record incident", then "Close" with what was done.',
    ],
    note: 'Hostels are buildings of type hostel with rooms of type hostel room; beds follow room capacity. A taken bed cannot be closed. New charges do not change bills already issued.',
    form: {
      sections: [section('Charges', [field('Single', 'PKR 45,000', 'text', 'For one student and one term'), field('Double', 'PKR 32,000'), field('Triple', 'PKR 25,000')])],
      actions: ['Undo changes', 'Save'],
      data: table(['Hostel', 'For', 'Rooms', 'Beds taken'], [['Example Hall', 'For women', '40', '68 of 80'], ['Sample House', 'For men', '30', '41 of 60']]),
    },
    flow: {
      needs: [need('Hostel building', 'buildings', 'A building of type hostel'), need('Hostel rooms', 'rooms', 'Capacity sets the number of beds')],
      stages: [
        stage('Set up beds', 'hostels-beds', 'Add beds and set term charges'),
        stage('Give beds', 'residents', 'Answer applications with a free bed'),
        stage('Bill and run', 'residents', 'Bill the term; record incidents', [link('Invoices', 'vouchers-invoices')]),
      ],
      arrows: ['open', 'allocate'],
      returnLabel: 'Move a student or end a stay from the bed',
    },
  }),
  entry({
    id: 'residents', name: 'Applications and residents', path: '/admin/hostel/applications', permission: 'hostel.applications.view',
    description: 'Answers hostel applications, lists who lives where, and bills residents for a term.',
    steps: [
      'On "Applications", click "Give a bed", choose a free bed and click "Give bed", or click "Refuse" with a reason.',
      'On "Residents", search by name, number or room, or filter by Hostel.',
      'Use the row menu to "Move to another bed" or "End stay".',
      'Choose the term and click "Bill term", set "Pay by" and click "Issue bills".',
    ],
    note: 'Only an active student gets a bed, one at a time, in a hostel for their gender (the record must state it). Billing needs a charge for every resident’s room size; students already billed are left out.',
    form: {
      sections: [section('A bed for Sana Example', [field('Hostel', 'Example Hall', 'select'), field('Room', 'Double', 'select'), field('Bed', 'EXH-1-101, bed B', 'select')])],
      actions: ['Cancel', 'Give bed'],
      data: table(['Student', 'Wants', 'Note', 'State'], [['Sana Example', 'Example Hall, double', 'Lives far from campus', 'Waiting'], ['Hamza Sample', 'Any hostel', '—', 'Accepted']]),
    },
    flow: {
      needs: [need('Beds and charges', 'hostels-beds', 'Set up in the hostel first'), need('Student records', 'all-students', 'Gender and active status'), need('Term', 'years-terms', 'For applications and bills')],
      stages: [
        stage('Apply', 'residents', 'Student applies in the portal'),
        stage('Give a bed', 'residents', 'Choose a free bed, or refuse with a reason', [link('Bed map', 'hostels-beds')]),
        stage('Bill term', 'residents', 'Each resident gets an invoice and voucher', [link('Invoices', 'vouchers-invoices'), link('Payments', 'payments')]),
      ],
      arrows: ['review', 'charge'],
      returnLabel: 'Move to another bed or "End stay"; issued charges stay',
    },
  }),
  entry({
    id: 'transport', name: 'Transport', path: '/admin/transport', permission: 'transport.routes.view',
    description: 'Manages bus routes with their stops and fares, the vehicles, and who has a seat each term.',
    steps: [
      'On "Vehicles", click "Add vehicle" with number plate, seats and driver, then "Save".',
      'On "Routes", click "Add route", enter Code, Name, fare, stops with pickup times and vehicles, then "Save".',
      'In "Place on the map" of a stop, paste its Google Maps link or the two numbers; the routes are then drawn as a map for students and visitors.',
      'On "Riders", click "Accept" or "Refuse" on a waiting request, or "Give a seat".',
      'Use "End seat" to free a place, and "Bill term" then "Issue bills" to charge riders.',
    ],
    note: 'Riders cannot exceed the seats of the route’s active vehicles. Stop times must be in order. A vehicle serves one route. A stop with bookings cannot be removed, and a route with riders cannot be stopped. One seat per student per term.',
    form: {
      sections: [
        section('Route', [field('Name *', 'Model Town to Campus'), field('Code *', 'R-01'), field('Fare for a term *', 'PKR 18,000')]),
        section('Stops', [field('Stop 1', 'Model Town'), field('Pickup', '07:00'), field('Place on the map', '31.4720, 74.3180'), field('Stop 2', 'Example Chowk'), field('Pickup', '07:20')]),
        section('Vehicles', [field('ABC-123, 45 seats', 'Yes', 'check')]),
      ],
      actions: ['Cancel', 'Save'],
      data: table(['Student', 'Route', 'Bill', 'State'], [['Ayesha Example', 'R-01 Model Town to Campus', 'Not billed', 'Has a seat'], ['Bilal Sample', 'R-02 Sample Road', '—', 'Waiting']]),
    },
    flow: {
      needs: [need('Term', 'years-terms', 'Seats are given per term'), need('Student records', 'all-students', 'Only active students ride')],
      stages: [
        stage('Set up routes', 'transport', 'Vehicles, stops, pickup times and fare'),
        stage('Give seats', 'transport', 'Accept requests while seats are free'),
        stage('Bill riders', 'transport', 'Each rider gets an invoice and voucher', [link('Invoices', 'vouchers-invoices')]),
      ],
      arrows: ['open', 'charge'],
      returnLabel: 'Use "End seat"; a bill already issued stays',
    },
  }),
];
