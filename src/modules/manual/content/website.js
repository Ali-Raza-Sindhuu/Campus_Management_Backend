import { entry, field, link, need, section, stage, table } from '../kit.js';

export default [
  entry({
    id: 'pages', name: 'Pages', path: '/admin/website/pages', permission: 'content.pages.view',
    description: 'The text pages of the public website. Each page is built from blocks; changes stay in a draft until you publish them.',
    steps: [
      'Press "New page", give a Title (and an Address if you wish), then press "Add page".',
      'Open a page and add blocks under "Content". Set the heading, photo and search text under "Top and search".',
      'Check "How it looks", then press "Save draft".',
      'Press "Publish" to put the page online.',
      'To go back, open "Earlier versions", press "Use again", then "Publish".',
    ],
    note: 'A page needs at least one block to be published. The address cannot be changed later. Pages the website menu links to cannot be taken offline or deleted. Publishing needs the publish permission.',
    form: {
      sections: [
        section('Top and search', [
          field('Title *', 'Student societies'),
          field('Line under the title', 'Clubs you can join in your first week.', 'area'),
          field('Photo at the top', 'Uploaded photo', 'select'),
          field('Search title', 'Student societies at the university', 'text', 'About 60 letters.'),
          field('Search description', 'See the clubs, what they do and how to join.', 'area', 'About 155 letters.'),
        ]),
      ],
      actions: ['Save draft', 'Publish'],
      data: table(['Page', 'Address', 'Blocks', 'State'], [
        ['Student societies', '/pages/student-societies', '4 blocks', 'Online'],
        ['Alumni network', '/pages/alumni-network', '1 block', 'Not online'],
      ]),
    },
    flow: {
      needs: [need('Photos in the library', 'banners-faqs-people', 'Upload photos the page will show')],
      stages: [
        stage('Add the page', 'pages', 'New page with a title and address'),
        stage('Write the blocks', 'pages', 'Save draft and check the preview', [link('Photo library', 'banners-faqs-people')]),
        stage('Publish', 'pages', 'The page is online at its address'),
      ],
      arrows: ['fill', 'publish'],
      returnLabel: 'Restore an earlier version with "Use again", then publish it.',
    },
  }),
  entry({
    id: 'news-events', name: 'News & events', path: '/admin/website/posts', permission: 'content.posts.view',
    description: 'News, notices and events that visitors read on the public website. A post can be a draft, scheduled or live.',
    steps: [
      'Press "Write" and choose the Type: news, notice or event.',
      'Fill in Title, Summary and Text. For an event also fill in Starts, Ends and Place.',
      'Add a Cover photo and check "How it looks".',
      'Press "Save draft", or "Publish". To publish later, choose "Later", set the time and press "Schedule".',
      'Use "Take offline" to remove a post from the website, or "Delete" to remove it for good.',
    ],
    note: 'The title needs at least 5 letters. An event needs a start time and a place, and must end after it starts. A live post keeps its address. Without publishing rights you can only work on drafts.',
    form: {
      sections: [
        section('Post', [
          field('Type', 'Event', 'select'),
          field('Title *', 'Spring open day for new students'),
          field('Starts *', '2027-02-13 10:00', 'date'),
          field('Ends', '2027-02-13 15:00', 'date'),
          field('Place *', 'Main Auditorium'),
          field('Summary', 'Tour the campus and meet the departments.', 'area'),
          field('Text', 'Families are welcome. Bring your questions about admission.', 'area'),
        ]),
        section('Publishing', [field('When it goes online', 'When I publish', 'select'), field('Address', '', 'text', 'Made from the title when empty.')]),
      ],
      actions: ['Save draft', 'Publish'],
      data: table(['Post', 'Date', 'State'], [
        ['Spring open day for new students', '13 Feb 2027', 'Draft'],
        ['Library hours during finals', '05 Jan 2027', 'Scheduled'],
        ['New computing lab opens', '10 Dec 2026', 'Live'],
      ]),
    },
    flow: {
      needs: [need('Cover photo', 'banners-faqs-people', 'Optional photo from the library')],
      stages: [
        stage('Write the post', 'news-events', 'Type, title, text and photo'),
        stage('Publish or schedule', 'news-events', 'Online now or at a later time'),
        stage('Visitors read it', 'news-events', 'Shown on the public website'),
      ],
      arrows: ['publish', 'appears'],
      returnLabel: 'Press "Take offline", correct the draft and publish again.',
    },
  }),
  entry({
    id: 'banners-faqs-people', name: 'Banners, FAQs & people', path: '/admin/website/content', permission: 'content.banners.view',
    description: 'Home banners, common questions, leadership profiles, student quotes and the photo library. Changes are online at once.',
    steps: [
      'Choose a tab: "Home banners", "Questions", "Leadership", "Quotes" or "Photos".',
      'Press "Add banner", "Add question", "Add person" or "Add quote", fill the fields and press "Save".',
      'Use the up and down arrows to set the order; use "Edit" or "Delete" on a line.',
      'On "Photos", press "Upload photo", or open a photo to change its title and credit and see where it is used.',
    ],
    note: 'The first five banners that are due are shown. A banner needs a photo; each button needs both a text and a link to a page of this website. Only uploaded photos that are not in use can be deleted. Photos: JPG, PNG or WEBP, up to 4 MB.',
    form: {
      sections: [
        section('Add banner', [
          field('Small line above', 'Admissions 2027', 'text'),
          field('Title *', 'Apply for Fall 2027'),
          field('Text', 'Applications are open for undergraduate programmes.', 'area'),
          field('First button', 'Apply now'),
          field('Opens', '/admissions'),
          field('Show from', '2027-03-01 09:00', 'date', 'Empty means at once.'),
          field('Show until', '2027-06-30 17:00', 'date', 'Empty means no end.'),
        ]),
      ],
      actions: ['Cancel', 'Save'],
      data: table(['Banner', 'Text', 'Showing'], [
        ['Apply for Fall 2027', 'Applications are open.', 'From 01 Mar 2027'],
        ['Visit our campus', 'Tours every Saturday.', 'Showing'],
      ]),
    },
    flow: {
      needs: [need('Your photos', 'banners-faqs-people', 'Upload before adding a banner')],
      stages: [
        stage('Upload photos', 'banners-faqs-people', 'Add them with a title and credit'),
        stage('Add the item', 'banners-faqs-people', 'Banner, question, person or quote'),
        stage('Order and show', 'banners-faqs-people', 'Arrows set the order on the website', [link('Website pages', 'pages')]),
      ],
      arrows: ['use in', 'arrange'],
      returnLabel: 'Edit or delete the item; the website changes at once.',
    },
  }),
  entry({
    id: 'contact-messages', name: 'Contact messages', path: '/admin/website/messages', permission: 'content.contact-messages.view',
    description: 'The inbox for messages that visitors send from the website contact page.',
    steps: [
      'Choose "Inbox", "New", "Answered" or "Archived", or search by name, email or words.',
      'Open a message to read it. A new message is then marked as read.',
      'Press "Reply by email" to answer from your own mail program, then "Mark as answered".',
      'Type a "Note for colleagues" and press "Save note".',
      'Press "Archive" when finished. Archived messages can be moved back or deleted.',
    ],
    note: '"Reply by email" does not mark the message as answered. The visitor never sees the note. Only an archived message can be deleted. Changing a message needs the update permission.',
    form: {
      sections: [
        section('Message', [
          field('From', 'Ayesha Example, ayesha@example.com', 'readonly'),
          field('Subject', 'Question about hostel places', 'readonly'),
          field('Message', 'Are hostel places open to first-year students?', 'readonly'),
          field('Note for colleagues', 'Sent the question to the hostel office.', 'area', 'The visitor does not see it.'),
        ]),
      ],
      actions: ['Archive', 'Save note', 'Mark as answered', 'Reply by email'],
      data: table(['Name', 'Subject', 'Received'], [
        ['Ayesha Example', 'Question about hostel places', '24 Dec 2026'],
        ['Bilal Sample', 'Transcript request', '22 Dec 2026'],
      ]),
    },
    flow: {
      needs: [need('Public contact page', 'institution', 'Contact details shown to visitors')],
      stages: [
        stage('Message arrives', 'contact-messages', 'A visitor uses the contact page'),
        stage('Reply', 'contact-messages', 'Reply by email and mark as answered'),
        stage('Archive', 'contact-messages', 'Finished messages leave the inbox'),
      ],
      arrows: ['read', 'finish'],
      returnLabel: 'Open "Archived" and press "Move to inbox".',
    },
  }),
];
