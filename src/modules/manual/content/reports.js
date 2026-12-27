import { entry, field, need, section, stage, table } from '../kit.js';

export default [
  entry({
    id: 'reports', name: 'Reports', path: '/admin/reports', permission: 'reports.catalogue.view',
    description: 'Ready reports for every module, from live records. Open one, choose the term or dates, then print it or save it to Excel.',
    steps: [
      'Find a report in the list, or type its name in the search box.',
      'Choose the term, cycle, month, programme, department or dates shown above the report.',
      'Read the chart and the table. The last row of the table holds the totals.',
      'Press "Excel" or "CSV" to save the rows, or "Print" for an A4 copy.',
    ],
    note: 'A report only reads records; nothing can be changed here. You see only the reports of modules you may open. Saving to Excel or CSV needs the export permission and is written to the audit log. The filters are kept in the page address, so a link opens the same report.',
    form: {
      sections: [
        section('Fees by programme', [
          field('Term', 'FA26, Fall 2026', 'select'),
        ]),
      ],
      actions: ['CSV', 'Excel', 'Print'],
      data: table(['Programme', 'Billed', 'Collected', 'Outstanding'], [
        ['BS Computer Science', 'PKR 4,200,000', 'PKR 3,150,000', 'PKR 1,050,000'],
        ['BS Accounting & Finance', 'PKR 2,600,000', 'PKR 2,080,000', 'PKR 520,000'],
        ['Total', 'PKR 6,800,000', 'PKR 5,230,000', 'PKR 1,570,000'],
      ]),
    },
    flow: {
      needs: [need('Records in the modules', 'all-students', 'A report shows what the modules hold'), need('A term', 'years-terms', 'Most reports are for one term')],
      stages: [
        stage('Choose a report', 'reports', 'Twenty reports, grouped by module'),
        stage('Set the filters', 'reports', 'Term, cycle, month, programme, department or dates'),
        stage('Print or save', 'reports', 'A4 print, Excel or CSV'),
      ],
      arrows: ['opens', 'shows'],
      returnLabel: 'Change a filter and the figures are read again.',
    },
  }),
];
