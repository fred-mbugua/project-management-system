import { DocCategorySource } from '../types';
import { ui, path, steps, tip, note, table, doc } from '../helpers';

const UPDATED = '2026-12-15';

export const assets: DocCategorySource = {
  slug: 'assets',
  title: 'Project assets',
  description: 'Keep a register of the equipment used on your projects, your own and equipment issued by clients, who holds it and when it goes back.',
  icon: 'wrench',
  articles: [
    {
      slug: 'asset-register',
      title: 'The asset register',
      description: 'Track laptops, tools, meters and other equipment across projects, whether your company owns it or a client issued it to you.',
      keywords: ['asset', 'assets', 'equipment', 'inventory', 'asset register', 'asset tag', 'serial number', 'client equipment', 'tools', 'devices'],
      updated: UPDATED,
      popular: true,
      appLink: { href: '/assets', label: 'Open assets' },
      related: ['assets/add-an-asset', 'assets/assign-and-return-assets', 'assets/import-and-export-assets'],
      body: `
<p>${path('Assets')} lists every piece of equipment you track: equipment your company owns, and equipment a client has issued to you for a project. Each asset shows its tag and serial number, owner, project, who holds it and its status.</p>

<h2>Summary cards</h2>
${table(
  ['Card', 'What it counts'],
  [
    ['Total assets', 'Every asset in the register.'],
    ['In use', 'Assets currently assigned to a project or team member.'],
    ['Client equipment held', 'Client-issued equipment not yet returned.'],
    ['Client not in system', 'Client equipment recorded before the client was added. It links when you add the client.'],
  ]
)}

<h2>Statuses</h2>
${table(
  ['Status', 'Meaning'],
  [
    ['Available', 'Not assigned and ready to use.'],
    ['In use', 'Assigned to a project or a team member.'],
    ['Under maintenance', 'Being repaired or serviced.'],
    ['Returned to client', 'Client equipment that has been handed back.'],
    ['Retired', 'No longer in use.'],
    ['Lost / damaged', 'Missing or damaged beyond use.'],
  ]
)}

<h2>Search and filter</h2>
<p>Search by tag, serial number, model, name or client. Filter by owner, status, project, client and label, then click ${ui('Filter')}.</p>

<h2>Assets in projects and clients</h2>
<ul>
  <li>A project's ${ui('Assets')} tab lists the equipment on that project. You can add an asset there or export the list to PDF or Excel.</li>
  <li>A client's page shows ${ui('Equipment issued by this client')}, with a shortcut to add more.</li>
</ul>
${note('Assets use the same permission as projects. Team members limited to assigned projects see only assets on those projects.')}
`,
    },
    {
      slug: 'add-an-asset',
      title: 'Add an asset',
      description: 'Add your own or client-issued equipment with tag, serial number, handover details and purchase cost, and put it on a project.',
      keywords: ['add asset', 'new asset', 'client issued', 'handover', 'condition', 'expected return', 'purchase cost', 'asset tag', 'kra pin', 'auto link'],
      updated: UPDATED,
      appLink: { href: '/assets/new', label: 'Add asset' },
      related: ['assets/asset-register', 'assets/assign-and-return-assets', 'expenses-and-accounting/record-expenses'],
      body: `
${steps([
  `Open ${path('Assets')} and click ${ui('Add asset')}, or use ${ui('Add asset')} on a project's Assets tab.`,
  `Enter the ${ui('Name')}. Optionally add the ${ui('Asset tag no.')}, ${ui('Serial number')}, model, manufacturer, category, labels and a description. Leave the tag empty to generate one (AST-0001, AST-0002…).`,
  `Under ownership, choose ${ui('Our company')} or ${ui('Issued by the client')}.`,
  'For client equipment, record the handover: who handed it over, the date received, its condition (New, Good, Fair, Poor or Damaged), the expected return date and any notes.',
  `For your own equipment, you can add the purchase date, purchase cost and supplier.`,
  `Choose a ${ui('Project')} and who it is ${ui('Held by')} if it is already in use.`,
  'Save.',
])}

<h2>When the client isn't in the system yet</h2>
<p>For client equipment, choose ${ui('Not added yet')} and enter the client's name, and if you have them, their email, phone and KRA PIN. When you later add that client, the asset links to them automatically. The match uses the email, phone or KRA PIN, or a name that matches exactly one client.</p>
${tip('If more than one client has the same name, the client\'s page lists the unlinked equipment. Tick the items that belong to them and click <strong>Link selected</strong>.')}

<h2>Record the cost as a project expense</h2>
<p>Tick ${ui('Record as a project expense')} to post the purchase or hire cost against the project. The cost then appears under ${ui('Costs recorded for this asset')} and in ${path('Expenses')}. See ${doc('expenses-and-accounting/record-expenses', 'Record expenses')}.</p>
`,
    },
    {
      slug: 'assign-and-return-assets',
      title: 'Assign, bring back and return assets',
      description: 'Hand equipment to a team member or project, bring it back, return client equipment, and keep a full custody history with conditions.',
      keywords: ['assign asset', 'check out', 'check in', 'bring back', 'return to client', 'custody', 'custody history', 'handover', 'received back by'],
      updated: UPDATED,
      related: ['assets/asset-register', 'assets/add-an-asset'],
      body: `
<p>Open an asset to see where it is now and its history. The actions on the right move it between people, projects and the client.</p>

<h2>Assign</h2>
<p>Choose a project, who holds it, the date and its condition, then click ${ui('Assign')}. The status changes to In use.</p>

<h2>Bring it back</h2>
<p>When the work is done, use ${ui('Bring back')} with the date and condition. The asset becomes Available again.</p>

<h2>Return to the client</h2>
<p>For client equipment, enter the ${ui('Return date')}, who it was ${ui('Received back by')} and its condition, then click ${ui('Record return')}. The status changes to Returned to client and it no longer counts as client equipment held.</p>

<h2>Custody history</h2>
<p>Every assignment is kept with its project, holder, dates and condition out and in, so you can see who had the equipment and in what state it came back.</p>
`,
    },
    {
      slug: 'import-and-export-assets',
      title: 'Import and export assets',
      description: 'Import assets from an Excel or CSV template, choose how to handle tags already registered, and export the register to CSV, Excel or PDF.',
      keywords: ['import assets', 'export assets', 'excel', 'csv', 'pdf', 'template', 'bulk upload', 'spreadsheet', 'duplicate'],
      updated: UPDATED,
      appLink: { href: '/assets/import', label: 'Import assets' },
      related: ['assets/asset-register', 'assets/add-an-asset'],
      body: `
<h2>Import</h2>
${steps([
  `Open ${path('Assets')} and click ${ui('Import')}.`,
  'Download the Excel or CSV template. An asset export can also be edited and imported again.',
  'Fill in one row per asset. Only the name is required. Put <strong>Ours</strong> or <strong>Client</strong> in the Ownership column, and a project code to place the asset on that project. Write dates as YYYY-MM-DD or DD/MM/YYYY.',
  'Upload the file (.xlsx or .csv, up to 5 MB and 5,000 rows).',
  'Choose what to do if a tag or serial number is already registered: skip that row, or update the existing asset.',
  'Check the preview. Nothing is saved until you confirm the import.',
])}

<h2>Export</h2>
<p>Use ${ui('CSV')}, ${ui('Excel')} or ${ui('PDF')} on the Assets page. The export follows your current search and filters. A project's Assets tab also exports that project's equipment to PDF or Excel.</p>
`,
    },
  ],
};
