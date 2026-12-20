// LMCS Office Backend -- config (categories, limits, campuses) and opening balances.
// Config tabs live in the Office Config book and are created + seeded on first open if missing.

var OFFICE_CAMPUSES = ['LMS1', 'LMS2', 'LMS3', 'LMS4', 'LMS5', 'LMS6', 'HES'];
var OFFICE_CONFIG_SEED = {
  Categories: [
    ['id', 'label', 'direction'],
    ['fee_collection', 'Fee collection', 'IN'],
    ['deposit_cash_out', 'Bank deposit (cash out)', 'OUT'],
    ['deposit_bank_in', 'Bank deposit (bank in)', 'IN'],
    ['petty_expense', 'Petty expense', 'OUT'],
    ['bill_payment', 'Bill payment', 'OUT'],
    ['donation', 'Donation', 'IN'],
    ['other_in', 'Other receipt', 'IN'],
    ['other_out', 'Other payment', 'OUT'],
  ],
  // Headers only; rows are added by the Accounts page. Default cash:/bank: accounts per campus are not stored.
  Accounts: [['id', 'label', 'kind', 'campus', 'active', 'created_at', 'created_by']],
  Vehicles: [['reg', 'label', 'kind', 'campus', 'active', 'created_at', 'created_by']],
  // Student collection heads (trips, events, ID cards...). Switching one off appends a row; the latest row per id wins.
  Collections: [['id', 'label', 'active', 'created_at', 'created_by']].concat([
    ['annual_function', 'Annual Function'], ['mun', 'MUN'], ['olympiads', 'SOF and other Olympiads'], ['field_trips', 'Field trips'],
    ['senior_tour', "Senior students' tour"], ['id_cards', 'ID cards'], ['red_cross', 'Red Cross'], ['scouts_guides', 'Scouts & Guides registration'],
    ['board_registration', 'Board registration (IX / XI)'], ['certificates', 'Certificates and corrections (name, DOB, other)'], ['sports', 'Sports fund and tournaments'],
  ].map(function (c) { return [c[0], c[1], 'true', '', '']; })),
  // Placeholder until Uday decides the approval limits (0 = no limit set).
  Limits: [
    ['role', 'max_amount_paise'],
    ['AdminManager', '0'],
    ['FinanceHead', '0'],
    ['Principal', '0'],
  ],
  // lane-d: expense heads a school doesn't use, hidden from its entry form (the Owner's setting, not a code change); latest row per
  // (campus, category) wins; hidden 'false' shows it again. Entries already made keep their head.
  HiddenHeads: [['campus', 'category', 'hidden', 'created_at', 'created_by']],
  // lane-d (Uday, 25 Nov: the Tally questions become the accounts verifier's quests): the accountants' answers the Tally export reads;
  // append-only, the latest row per key wins (value is text, or JSON for the ledger tables)
  TallySetup: [['key', 'value', 'created_at', 'created_by']],
  // Small settings, key -> value; the latest row per key wins. fund_transfer_emails: comma list of who may enter fund.transfer (besides the Owner).
  Settings: [['key', 'value', 'created_at', 'created_by']],
  // Cash handovers between campuses (office-handover.gs). Append-only events: the handover row (id = handover id, state pending)
  // then <id>:accepted / <id>:disputed / <id>:closed; the latest row per handover is its state.
  Handovers: [['id', 'handover', 'state', 'from_account', 'to_account', 'from_campus', 'to_campus', 'amount_paise', 'bucket', 'handover_date', 'note', 'by_name', 'created_at', 'created_by']],
  // Day Book starting data (office-start.gs). Append-only; the latest row per (quest, item, field) wins.
  StartData: [['id', 'quest', 'item', 'campus', 'field', 'value', 'status', 'note', 'at', 'by']],
  // Who fills and who approves each starting-data quest (office-start.gs merges these over its code defaults; the
  // fields stay in code). Role lists are comma lists; approval/optional/active are yes/no. The latest row per id wins.
  SetupQuests: [['id', 'label', 'fillRoles', 'approveRoles', 'approval', 'cutoff', 'optional', 'active'],
    ['cash', 'Cash in hand', 'FeeClerk,AdminManager', 'Coordinator,Owner', 'yes', '2026-10-31', 'no', 'yes'],
    ['bank', 'Bank balances', 'FinanceHead', '', 'no', '2026-10-31', 'no', 'yes'],
    ['supplier', 'Credit suppliers', 'FinanceHead', '', 'no', '2026-10-31', 'no', 'yes'],
    ['odometer', 'Vehicle odometers', 'FeeClerk,AdminManager', 'Coordinator,Owner', 'yes', '2026-10-31', 'no', 'yes'],
    ['loan', 'Vehicle loans', 'FinanceHead', '', 'no', '2026-10-31', 'yes', 'yes'],
    ['users', 'Portal users', 'FinanceHead', '', 'no', '2026-10-31', 'no', 'yes']],
};
// Categories are code, not config (P2). group: fee|income|school|transport|movement. active false = not offered for typing.
// [id, label, direction, group, needs_vehicle, pnl_column, active]
var OFFICE_CATEGORIES = [
  ['fee_collection', 'Fee cash', 'IN', 'fee', 0, '', 1],
  ['fee_online', 'Fee online', 'IN', 'fee', 0, '', 1],
  ['fee_cheque', 'Fee cheque (imported from ERP)', 'IN', 'fee', 0, '', 0],
  ['student_collection', 'Student collection (trips, ID cards, events)', 'IN', 'income', 0, '', 1],
  ['transport_income', 'Transport income (cashback, scrap, hire)', 'IN', 'transport', 1, 'income', 1],
  ['donation', 'Donation', 'IN', 'income', 0, '', 1],
  ['other_in', 'Other receipt', 'IN', 'income', 0, '', 1],
  ['stationery', 'Stationery', 'OUT', 'school', 0, '', 1],
  ['postage_courier', 'Postage and courier', 'OUT', 'school', 0, '', 1],
  ['travel_errands', 'Travel and errands', 'OUT', 'school', 0, '', 1],
  ['cleaning_housekeeping', 'Cleaning and housekeeping', 'OUT', 'school', 0, '', 1],
  ['snacks_pantry', 'Snacks and pantry', 'OUT', 'school', 0, '', 1],
  ['activities_events', 'Activities and events', 'OUT', 'school', 0, '', 1],
  ['exams_board', 'Exams and board fees', 'OUT', 'school', 0, '', 1],
  ['utilities', 'Utilities (electricity, internet, phone, gas)', 'OUT', 'school', 0, '', 1],
  ['repairs_hardware', 'Repairs and hardware', 'OUT', 'school', 0, '', 1],
  ['computers_it', 'Computers and IT hardware', 'OUT', 'school', 0, '', 1],
  ['printing_photocopy', 'Printing and photocopying', 'OUT', 'school', 0, '', 1],
  ['ilp_kitchen', 'ILP kitchen', 'OUT', 'school', 0, '', 1],
  ['labour_wages', 'Labour and daily wages', 'OUT', 'school', 0, '', 1],
  ['medical_first_aid', 'Medical and first aid', 'OUT', 'school', 0, '', 1],
  ['security_refund', 'Security deposit refund', 'OUT', 'school', 0, '', 1],
  ['salary_advance', 'Salary advance', 'OUT', 'school', 0, '', 1],
  ['govt_legal', 'Government and legal (stamp paper, NOC, fees)', 'OUT', 'school', 0, '', 1],
  ['chairman_personal', 'Personal (Chairman and family)', 'OUT', 'school', 0, '', 1],
  ['construction_works', 'Construction and building works', 'OUT', 'school', 0, '', 1],
  ['student_collection_paid', 'Student collection paid onward', 'OUT', 'school', 0, '', 1],
  // lane-d (Uday, 19 Nov: "yes" to the 13 heads in the day-book gap check): offered at every school; the Owner hides any a school doesn't use
  ['bank_charges', 'Bank charges (fees, cheque book, SMS)', 'OUT', 'school', 0, '', 1],
  ['statutory_dues', 'PF, ESI, TDS and GST payments', 'OUT', 'school', 0, '', 1],
  ['rent', 'Rent', 'OUT', 'school', 0, '', 1],
  ['insurance', 'Insurance (building, staff, students)', 'OUT', 'school', 0, '', 1],
  ['security_guards', 'Security guards and CCTV service', 'OUT', 'school', 0, '', 1],
  ['professional_fees', 'Professional fees (CA, audit, lawyer)', 'OUT', 'school', 0, '', 1],
  ['generator_diesel', 'Generator (DG set) diesel', 'OUT', 'school', 0, '', 1], // no vehicle: the vehicle fuel head is 'fuel'
  ['fee_refund', 'Fee refund to a parent', 'OUT', 'fee', 0, '', 1], // group fee: nets against fee income in the ledger
  ['library_books', 'Library books', 'OUT', 'school', 0, '', 1],
  ['lab_consumables', 'Lab consumables', 'OUT', 'school', 0, '', 1],
  ['furniture', 'Furniture and fixtures', 'OUT', 'school', 0, '', 1],
  ['advertising', 'Advertising and admissions marketing', 'OUT', 'school', 0, '', 1],
  ['staff_welfare', 'Staff welfare and training', 'OUT', 'school', 0, '', 1],
  // Redesign R2 (Uday, 20 Dec, decision F7; lms-game 1606): Sports and Garden, the same ids and attributes as the game's private.daybook_category
  ['sports', 'Sports', 'OUT', 'school', 0, '', 1],
  ['garden', 'Garden', 'OUT', 'school', 0, '', 1],
  ['other_out', 'Other payment (say what for)', 'OUT', 'school', 0, '', 1],
  ['transport_legacy', 'Transport before 23 Oct 2026 (not by vehicle)', 'OUT', 'transport', 0, '', 0], // import only: no vehicle, so no per-vehicle figure
  ['petty_expense', 'Petty expense (old)', 'OUT', 'school', 0, '', 0],
  ['bill_payment', 'Bill payment (old)', 'OUT', 'school', 0, '', 0],
  ['fuel', 'Fuel (diesel/petrol)', 'OUT', 'transport', 1, 'fuel', 1],
  ['vehicle_washing', 'Washing and greasing', 'OUT', 'transport', 1, 'service', 1],
  ['vehicle_service', 'Service and mechanical repair', 'OUT', 'transport', 1, 'service', 1],
  ['vehicle_parts', 'Spare parts and lubricants (engine oil, filters, coolant)', 'OUT', 'transport', 1, 'service', 1],
  ['vehicle_electrical', 'Battery and electrical', 'OUT', 'transport', 1, 'service', 1],
  ['vehicle_body', 'Body, welding and paint', 'OUT', 'transport', 1, 'service', 1],
  ['tyres', 'Tyres and punctures', 'OUT', 'transport', 1, 'service', 1],
  ['vehicle_insurance', 'Vehicle insurance', 'OUT', 'transport', 1, 'insurance', 1],
  ['vehicle_tax_permit', 'Tax, permit, fitness, passing, pollution', 'OUT', 'transport', 1, 'taxes', 1],
  ['vehicle_gps', 'GPS and speed governor (recharge, certificate)', 'OUT', 'transport', 1, 'taxes', 1],
  ['parking', 'Parking and toll', 'OUT', 'transport', 1, 'parking', 1],
  ['challan', 'Challan (traffic fine)', 'OUT', 'transport', 1, 'challan', 1],
  ['loan_interest', 'Vehicle loan interest', 'OUT', 'transport', 1, 'loan_interest', 1],
  ['loan_principal', 'Vehicle loan principal', 'OUT', 'transport', 1, 'loan_principal', 1],
  ['driver_travel', 'Driver travel and allowance', 'OUT', 'transport', 1, 'other', 1],
  ['vehicle_other', 'Other transport expense', 'OUT', 'transport', 1, 'other', 1],
  ['deposit_cash_out', 'Bank deposit (cash out)', 'OUT', 'movement', 0, '', 0],
  ['deposit_bank_in', 'Bank deposit (bank in)', 'IN', 'movement', 0, '', 0],
  ['credit_settlement', 'Settle a supplier credit account', 'OUT', 'movement', 0, '', 1],
  ['cash_transfer', 'Cash transfer between cash boxes', 'OUT', 'movement', 0, '', 1],
  ['cash_received', 'Cash received (from another cash box or bank withdrawal)', 'IN', 'movement', 0, '', 1],
  ['fund_transfer_out', 'Fund transfer out (bank to bank)', 'OUT', 'movement', 0, '', 0], // written only by fund.transfer
  ['fund_transfer_in', 'Fund transfer in (bank to bank)', 'IN', 'movement', 0, '', 0],
  ['import_adjustment_in', 'Sheet import adjustment (in)', 'IN', 'movement', 0, '', 0],
  ['import_adjustment_out', 'Sheet import adjustment (out)', 'OUT', 'movement', 0, '', 0],
].map(function (c) {
  return { id: c[0], label: c[1], direction: c[2], group: c[3], needs_vehicle: !!c[4], pnl_column: c[5], active: !!c[6] };
});

// Parts a vehicle service bill can be for (garage data): [id, label, categories]. A clerk taps these in the day book.
var OFFICE_SERVICE_CATS_ = ['vehicle_service', 'vehicle_parts'];
var OFFICE_COMPONENTS = [
  ['engine_oil', 'Engine oil', OFFICE_SERVICE_CATS_], ['oil_filter', 'Oil filter', OFFICE_SERVICE_CATS_], ['fuel_filter', 'Fuel filter', OFFICE_SERVICE_CATS_],
  ['air_filter', 'Air filter', OFFICE_SERVICE_CATS_], ['coolant', 'Coolant', OFFICE_SERVICE_CATS_], ['belts', 'Belts', OFFICE_SERVICE_CATS_],
  ['brake_front', 'Front brakes', OFFICE_SERVICE_CATS_], ['brake_rear', 'Rear brakes', OFFICE_SERVICE_CATS_], ['brake_fluid', 'Brake fluid', OFFICE_SERVICE_CATS_],
  ['clutch', 'Clutch', OFFICE_SERVICE_CATS_], ['gearbox_oil', 'Gearbox oil', OFFICE_SERVICE_CATS_], ['axle_grease', 'Axle grease', OFFICE_SERVICE_CATS_],
  ['suspension', 'Suspension', OFFICE_SERVICE_CATS_], ['steering', 'Steering', OFFICE_SERVICE_CATS_], ['wheel_bearing', 'Wheel bearing', OFFICE_SERVICE_CATS_],
  ['battery', 'Battery', ['vehicle_electrical']], ['lights_wiring', 'Lights and wiring', ['vehicle_electrical']], ['starter_alternator', 'Starter / alternator', ['vehicle_electrical']],
  ['tyre_fl', 'Tyre front left', ['tyres']], ['tyre_fr', 'Tyre front right', ['tyres']], ['tyre_rl', 'Tyre rear left', ['tyres']], ['tyre_rr', 'Tyre rear right', ['tyres']],
  ['tyre_spare', 'Spare tyre', ['tyres']], ['puncture', 'Puncture', ['tyres']],
  ['body_paint', 'Body and paint', ['vehicle_body']], ['seats_windows', 'Seats and windows', ['vehicle_body']], ['door', 'Door', ['vehicle_body']],
  ['washing_greasing', 'Washing / greasing', ['vehicle_washing']],
  ['other', 'Other', ['vehicle_washing', 'vehicle_service', 'vehicle_parts', 'vehicle_electrical', 'vehicle_body', 'tyres']],
];

// [{id, label}] offered for a category; empty for every category that asks no parts (fuel, insurance, non-vehicle...).
function officeComponentsFor_(categoryId) {
  return OFFICE_COMPONENTS.filter(function (c) { return c[2].indexOf(categoryId) !== -1; }).map(function (c) { return { id: c[0], label: c[1] }; });
}

function officeCategory_(id) {
  return OFFICE_CATEGORIES.filter(function (c) { return c.id === id; })[0] || null;
}

// Config rows keep every cell as text, so 'false' (any case) is the only way to switch one off.
function officeActiveCell_(v) { return String(v).toLowerCase() !== 'false'; }

// The default cash:/bank: account of every campus, then the Config Accounts rows.
function officeAccounts_() {
  const out = [];
  OFFICE_CAMPUSES.forEach(function (c) {
    out.push({ id: 'cash:' + c, label: c + ' cash', kind: 'cash', campus: c, active: true });
    out.push({ id: 'bank:' + c, label: c + ' bank', kind: 'bank', campus: c, active: true });
  });
  officeRows_(officeConfigBook_(), 'Accounts').forEach(function (r) {
    out.push({ id: r.id, label: r.label, kind: r.kind, campus: r.campus, active: officeActiveCell_(r.active) });
  });
  return out;
}
function officeAccount_(id) {
  return officeAccounts_().filter(function (a) { return a.id === id; })[0] || null;
}

function officeVehicles_() {
  return officeRows_(officeConfigBook_(), 'Vehicles').map(function (r) {
    return { reg: r.reg, label: r.label, kind: r.kind, campus: r.campus, active: officeActiveCell_(r.active) };
  });
}
// Collection heads in first-appearance order; the latest row per id wins (label and active), so a head is never lost.
function officeCollections_() {
  const out = [], at = {};
  officeRows_(officeConfigBook_(), 'Collections').forEach(function (r) {
    const c = { id: r.id, label: r.label, active: officeActiveCell_(r.active) };
    if (at[r.id] === undefined) { at[r.id] = out.length; out.push(c); } else out[at[r.id]] = c;
  });
  return out;
}
function officeCollection_(id) {
  return officeCollections_().filter(function (c) { return c.id === id; })[0] || null;
}

// `data.id` is the outbox request id (the outbox overwrites it); the head's own id travels in `data.head`.
function officeCollectionAdd_(ctx, data) {
  const id = String(data.head || '');
  if (!id) throw new Error('MISSING_ID');
  if (!/^[a-z0-9_]+$/.test(id)) throw new Error('BAD_FIELD');
  if (!String(data.label || '').trim()) throw new Error('LABEL_REQUIRED');
  const res = officeAppend_(officeConfigBook_(), 'Collections', { id: id, label: String(data.label).trim(), active: 'true' }, ctx.caller,
    { action: 'collection.add', auditSs: officeCollectionAuditBook_(ctx.caller) });
  return { id: id, duplicate: res.duplicate };
}

// Switch a head off or back on: appends a row (latest wins) and audits it. Not officeAppend_, which refuses a second row for an id.
function officeCollectionSetActive_(ctx, data) {
  const c = officeCollection_(String(data.head || ''));
  if (!c) throw new Error('NOT_FOUND');
  if (typeof data.active !== 'boolean') throw new Error('BAD_FIELD');
  const iso = officeNow_().toISOString();
  const row = { id: c.id, label: c.label, active: String(data.active), created_at: iso, created_by: ctx.caller.email };
  officeWriteRow_(officeConfigBook_(), 'Collections', row);
  officeWriteRow_(officeCollectionAuditBook_(ctx.caller), 'Audit', {
    id: Utilities.getUuid(), ts: iso, who: ctx.caller.email, action: 'collection.set_active', tab: 'Collections', row_id: c.id, campus: '', after: JSON.stringify(row),
  });
  return { id: c.id, active: data.active };
}

// The Config book has no Audit tab, so collection changes are audited in the book of a campus the caller may use.
function officeCollectionAuditBook_(caller) {
  const fy = officeFy_(officeToday_());
  const campus = OFFICE_CAMPUSES.filter(function (c) { return (caller.campuses.indexOf('ALL') !== -1 || caller.campuses.indexOf(c) !== -1) && officeHasBook_(c, fy); })[0];
  if (!campus) throw new Error('NO_BOOK');
  return officeOpen_(campus, fy);
}

function officeNormReg_(s) { return String(s === undefined || s === null ? '' : s).toUpperCase().replace(/[\s.\-]/g, ''); }

function officeAccountAdd_(ctx, data) {
  const id = String(data.id || '');
  if (!id) throw new Error('MISSING_ID');
  if (data.kind !== 'bank' && data.kind !== 'credit') throw new Error('BAD_KIND');
  if (!String(data.label || '').trim()) throw new Error('LABEL_REQUIRED');
  if (OFFICE_CAMPUSES.indexOf(data.campus) === -1) throw new Error('BAD_CAMPUS');
  // Default ids are reserved; a clash with another stored id is a duplicate (retry).
  if (/^(cash|bank):/.test(id) && OFFICE_CAMPUSES.some(function (c) { return id === 'cash:' + c || id === 'bank:' + c; })) throw new Error('BAD_ID');
  const row = { id: id, label: String(data.label).trim(), kind: data.kind, campus: data.campus, active: 'true' };
  const res = officeAppend_(officeConfigBook_(), 'Accounts', row, ctx.caller,
    { action: 'account.add', campus: data.campus, auditSs: officeOpen_(data.campus, officeFy_(officeToday_())) });
  return { id: id, duplicate: res.duplicate };
}

var OFFICE_VEHICLE_KINDS = ['bus', 'jeep', 'car', 'van'];

// Validates one vehicle and returns the Config row, or throws.
function officeVehicleRow_(caller, v) {
  const reg = officeNormReg_(v && v.reg);
  if (!reg) throw new Error('MISSING_REG');
  if (OFFICE_VEHICLE_KINDS.indexOf(v.kind) === -1) throw new Error('BAD_KIND');
  const campus = String(v.campus || '').trim().toUpperCase();
  if (OFFICE_CAMPUSES.indexOf(campus) === -1) throw new Error('BAD_CAMPUS');
  officeAssertCampus_(caller, campus);
  return { reg: reg, label: String(v.label || '').trim() || reg, kind: v.kind, campus: campus, active: 'true' };
}

function officeVehicleWrite_(ctx, row, action) {
  return officeAppend_(officeConfigBook_(), 'Vehicles', row, ctx.caller,
    { action: action, key: 'reg', campus: row.campus, auditSs: officeOpen_(row.campus, officeFy_(officeToday_())) });
}

function officeVehicleAdd_(ctx, data) {
  const res = officeVehicleWrite_(ctx, officeVehicleRow_(ctx.caller, data), 'vehicle.add');
  return { reg: res.id, duplicate: res.duplicate };
}

function officeVehiclesImport_(ctx, data) {
  if (!Array.isArray(data.vehicles)) throw new Error('NO_VEHICLES');
  const rows = data.vehicles.map(function (v) { return officeVehicleRow_(ctx.caller, v); }); // all valid before any write
  let added = 0;
  rows.forEach(function (r) { if (!officeVehicleWrite_(ctx, r, 'vehicles.import').duplicate) added++; });
  return { added: added };
}

// Opening balance of a bank or credit account (cash accounts use opening.set). Once per account, any time.
function officeAccountOpening_(ctx, data) {
  const id = String(data.id || '');
  if (!id) throw new Error('MISSING_ID');
  const acct = officeAccount_(String(data.account || ''));
  if (!acct) throw new Error('UNKNOWN_ACCOUNT');
  if (acct.kind === 'cash') throw new Error('BAD_KIND');
  if (acct.campus !== data.campus) throw new Error('BAD_CAMPUS');
  if (!Number.isSafeInteger(data.amount_paise) || data.amount_paise < 0) throw new Error('BAD_AMOUNT');
  const prior = officeRecentBooks_(data.campus).reduce(function (all, b) { return all.concat(officeRows_(b, 'Opening')); }, []);
  if (prior.some(function (r) { return r.id === id; })) return { id: id, duplicate: true };
  if (prior.some(function (r) { return r.account === acct.id; })) throw officeCoded_('ACCOUNT_OPENING_EXISTS');
  const ss = officeOpen_(data.campus, officeFy_(officeToday_()));
  officeAppend_(ss, 'Opening', { id: id, campus: data.campus, mode: acct.kind, bucket: '', amount_paise: data.amount_paise, account: acct.id },
    ctx.caller, { action: 'account.opening', campus: data.campus });
  return { id: id, duplicate: false };
}

var OFFICE_ALL_ROLES = ['FeeClerk', 'AdminManager', 'FinanceHead', 'Principal', 'Coordinator', 'Owner'];

function officeConfigActions_() {
  return {
    'config.get': { roles: OFFICE_ALL_ROLES, write: false, run: officeConfigGet_ },
    'account.add': { roles: ['FinanceHead', 'Owner'], write: true, run: officeAccountAdd_ },
    'collection.add': { roles: ['FinanceHead', 'Owner'], write: true, run: officeCollectionAdd_ },
    'collection.set_active': { roles: ['FinanceHead', 'Owner'], write: true, run: officeCollectionSetActive_ },
    'vehicle.add': { roles: ['FinanceHead', 'Owner'], write: true, run: officeVehicleAdd_ },
    'vehicles.import': { roles: ['FinanceHead', 'Owner'], write: true, run: officeVehiclesImport_ },
    'account.opening': { roles: ['FinanceHead', 'Owner'], write: true, run: officeAccountOpening_ },
    'opening.set': { roles: ['FinanceHead', 'Owner'], write: true, run: officeOpeningSet_ },
    'opening.bankSet': { roles: ['FinanceHead', 'Owner'], write: true, run: officeOpeningBankSet_ },   // 1450: the bank opening, once, later
    'opening.bankStatus': { roles: ['FinanceHead', 'Owner'], write: false, run: officeOpeningBankStatus_ },   // 1450: counts only, for Jarvis
    'heads.hide': { roles: ['FinanceHead', 'Owner'], write: true, run: officeHeadsHide_ },   // lane-d
    'tally.get': { roles: ['FinanceHead', 'Owner'], write: false, run: officeTallyGet_ },     // lane-d: the Tally set-up answers
    'tally.set': { roles: ['FinanceHead', 'Owner'], write: true, run: officeTallySet_ },
    'limit.set': { roles: ['Owner'], write: true, run: officeLimitSet_ },   // lane-d slice 2: a school's cash approval limit
  };
}

// The Office Config book with every seed tab present (created if missing). Only Accounts, Vehicles, Collections, StartData, SetupQuests, Settings and Handovers get a
// header check (Limits and the retired Categories tab are left as they are). Checked once per request.
function officeConfigBook_() {
  const ss = officeConfig_();
  if (OFFICE_MEMO && OFFICE_MEMO.books.OFFICE_CONFIG_CHECKED) return ss;
  Object.keys(OFFICE_CONFIG_SEED).forEach(function (tab) {
    const v = OFFICE_CONFIG_SEED[tab];
    const have = ss.getSheetByName(tab);
    if (have) { if (['Accounts', 'Vehicles', 'Collections', 'StartData', 'SetupQuests', 'Settings', 'Handovers', 'HiddenHeads', 'TallySetup'].indexOf(tab) !== -1) officeEnsureHeader_(have, v[0]); return; }
    const sh = ss.insertSheet(tab);
    sh.getRange(1, 1, v.length, v[0].length).setNumberFormat('@').setValues(v); // plain text, as in the store
    sh.setFrozenRows(1);
  });
  if (OFFICE_MEMO) OFFICE_MEMO.books.OFFICE_CONFIG_CHECKED = true;
  return ss;
}

// Latest Settings value for `key` ('' when unset).
// lane-d slice 2: a cash payment above this (paise) waits for the Principal's approval. Per school, the Owner's setting; ₹2,000 by default.
var OFFICE_APPROVAL_LIMIT_DEFAULT = 500000;   // Uday, 26 Nov: cash payments up to ₹5,000 (was ₹2,000); above that is a bank payment request (office-payreq.gs)
function officeApprovalLimit_(campus) {
  const v = officeSetting_('approval_limit:' + campus);
  return /^\d{1,12}$/.test(v) ? Number(v) : OFFICE_APPROVAL_LIMIT_DEFAULT;
}
function officeLimitSet_(ctx, data) {
  if (OFFICE_CAMPUSES.indexOf(data.campus) === -1) throw new Error('MISSING_CAMPUS');
  if (typeof data.limit_paise !== 'number' || !Number.isSafeInteger(data.limit_paise) || data.limit_paise < 0) throw new Error('BAD_AMOUNT');
  const iso = officeNow_().toISOString(), row = { key: 'approval_limit:' + data.campus, value: String(data.limit_paise), created_at: iso, created_by: ctx.caller.email };
  officeWriteRow_(officeConfigBook_(), 'Settings', row);
  officeWriteRow_(officeCollectionAuditBook_(ctx.caller), 'Audit', { id: Utilities.getUuid(), ts: iso, who: ctx.caller.email, action: 'limit.set', tab: 'Settings', row_id: row.key, campus: data.campus, after: JSON.stringify(row) });
  return { campus: data.campus, limit_paise: data.limit_paise };
}

// Rule 7 (Uday, 12 Dec 2026): one entry can't be over a school's cap, the same setting and defaults as the game's 1547 money_cap.
// Settings key money_max_paise = {"LMS1": {"cash": n, "bank": n}, ...}; a missing or bad value falls back to ₹10 lakh cash / ₹1 crore other; a setting never lifts it past ten times that.
var OFFICE_MAX_ENTRY_DEFAULT = { cash: 100000000, bank: 1000000000 };
function officeMaxEntry_(campus, mode) {
  const kind = mode === 'cash' ? 'cash' : 'bank';
  let mine = null;
  try { mine = (JSON.parse(officeSetting_('money_max_paise') || '{}') || {})[campus]; } catch (e) { mine = null; }
  const n = mine && mine[kind];
  return Number.isSafeInteger(n) && n > 0 ? Math.min(n, 10 * OFFICE_MAX_ENTRY_DEFAULT[kind]) : OFFICE_MAX_ENTRY_DEFAULT[kind]; // never past 10× the default (game 1599)
}

function officeSetting_(key) {
  return officeRows_(officeConfigBook_(), 'Settings').reduce(function (v, r) { return r.key === key ? String(r.value) : v; }, '');
}

function officeHasFunction_(caller, fn) {
  return (caller.functions || []).some(function (f) { return String(f).trim().toLowerCase() === fn; });
}

// fund.transfer and its reversal: the Owner, whoever holds the "Fees & Accounts" function (allowlist Functions column),
// or an email in Settings fund_transfer_emails (fallback only). A caller cached before functions existed has none.
function officeFundAllowed_(caller) {
  if (caller.roles.indexOf('Owner') !== -1) return true;
  if (officeHasFunction_(caller, 'fees & accounts')) return true;
  return officeSetting_('fund_transfer_emails').split(',').map(function (e) { return e.trim().toLowerCase(); }).indexOf(String(caller.email).toLowerCase()) !== -1;
}

// The school lock (Uday, 29 Oct: "a schoolwise lock for the schools and the principals, we know which vehicle belongs to who"): a
// Principal with no office role sees their own school's vehicles and accounts only. The office roles keep every campus: the day
// book can charge another campus's bus, and a fund transfer names another campus's bank.
function officeSchoolLock_(caller) {
  const office = ['FeeClerk', 'AdminManager', 'FinanceHead', 'Coordinator', 'Owner'];
  if (!caller || caller.campuses.indexOf('ALL') !== -1 || caller.roles.some(function (r) { return office.indexOf(r) !== -1; })) return null;
  return function (campus) { return caller.campuses.indexOf(String(campus || '').toUpperCase()) !== -1; };
}

function officeConfigGet_(ctx) {
  const ss = officeConfigBook_();
  const limits = {};
  officeRows_(ss, 'Limits').forEach(function (r) { limits[r.role] = r.max_amount_paise; });
  const lock = officeSchoolLock_(ctx && ctx.caller), mine = function (x) { return !lock || lock(x.campus); };
  return { categories: OFFICE_CATEGORIES, accounts: officeAccounts_().filter(mine), vehicles: officeVehicles_().filter(mine), collections: officeCollections_(), limits: limits, approval_limits: OFFICE_CAMPUSES.reduce(function (m, c) { m[c] = officeApprovalLimit_(c); return m; }, {}), campuses: OFFICE_CAMPUSES,
    hidden_heads: officeHiddenHeads_(),   // lane-d: { LMS1: ['ilp_kitchen', ...], ... }
    fund_transfer_allowed: !!(ctx && officeFundAllowed_(ctx.caller)) };
}

function officeOpeningSet_(ctx, data) {
  const id = String(data.id || '');
  if (!id) throw new Error('MISSING_ID');
  if (!data.campus) throw new Error('MISSING_CAMPUS');
  // audit #7 (V2, 28 Nov): the school's opening is set only by the game's Seal. The game's server checks the sealed-to-be books and the
  // split, then sends their seal id (ob:<campus uuid>:<entered_at>) through the game key; the portal's Opening page and a bare call can't.
  if (!ctx.caller.viaGame || !/^ob:[0-9a-f-]{36}:[0-9TZ:.+ -]{10,40}$/.test(String(data.seal || ''))) throw officeCoded_('SEAL_REQUIRED');
  if (!Array.isArray(data.balances) || !data.balances.length) throw new Error('NO_BALANCES');
  const bucketOk = { petty: 1, fee: 1, other: 1 };
  const rows = data.balances.map(function (b, i) {
    if (['cash', 'bank', 'upi'].indexOf(b.mode) === -1) throw new Error('BAD_MODE');
    if (b.mode === 'cash' && !bucketOk[b.bucket]) throw new Error('BUCKET_REQUIRED');
    if (b.mode !== 'cash' && b.bucket) throw new Error('BUCKET_NOT_ALLOWED');
    if (!Number.isInteger(b.amount_paise) || b.amount_paise < 0) throw new Error('BAD_AMOUNT');
    return { id: id + ':' + i, campus: data.campus, mode: b.mode, bucket: b.bucket || '', amount_paise: b.amount_paise, seal: String(data.seal) };
  });
  // A retry (same id) is a duplicate wherever it landed, even in last year's book after 1 April (R41).
  const prior = officeRecentBooks_(data.campus).filter(function (b) {
    return officeRows_(b, 'Opening').some(function (r) { return r.id.indexOf(id + ':') === 0; });
  })[0];
  if (prior) return { opening: officeOpening_(prior), duplicate: true };
  const ss = officeOpen_(data.campus, officeFy_(officeToday_()));
  // 1587 mirror (13 Dec): no OPENING_LOCKED for entries or closed days any more. Clerks enter before the Seal (1559) and Uday seals in the
  // vacation, so the Seal must set or replace the opening of a book that has entries. Only the game's Seal reaches here (SEAL_REQUIRED), and it
  // refuses books already sealed (classic sealCheck: ALREADY_SEALED). The latest Opening row wins (officeOpening_), every balance recomputes from
  // it, and each set keeps its own row plus an Audit row (officeAppend_).
  // 1587 (G3 low): the latest Seal is the whole truth. With no bank line, a bank figure an EARLIER Seal wrote is cleared to "not set yet" (a ₹0 row
  // under this seal: zero_seal), so the Finance Head sets it once again; a bank set on its own later (opening.bankSet) is kept
  const st = officeBankOpeningState_(ss), lastBank = st.index >= 0 ? officeRows_(ss, 'Opening')[st.index] : null;
  if (!rows.some(function (r) { return r.mode === 'bank'; }) && st.state === 'set' && /^ob:/.test(String(lastBank.seal || ''))) {
    rows.push({ id: id + ':bank0', campus: data.campus, mode: 'bank', bucket: '', amount_paise: 0, seal: String(data.seal) });
  }
  rows.forEach(function (r) { officeAppend_(ss, 'Opening', r, ctx.caller, { action: 'opening.set', campus: data.campus }); });
  return { opening: officeOpening_(ss) };
}

// 1450 (Uday, 2 Dec: bank balances come later): a cash-only Seal sends no bank line, so the school's bank opening is UNSET, never a silent 0.
// The Finance Head or the Owner sets it ONCE later through the game, even after Day Book entries exist (the cash opening stays locked as
// before); a second time is BANK_OPENING_SET. Needs the school's opening (the Seal) first. A resend with the same id is a duplicate.
// Schools sealed by the old game (before this push) carry a ₹0 bank row written by that Seal ('zero_seal'): it means "not entered", so the
// one set REPLACES that row in place (no second row) and the Audit row keeps the old ₹0, who and when. Any other existing value is refused.
function officeOpeningBankSet_(ctx, data) {
  const id = String(data.id || '');
  if (!id) throw new Error('MISSING_ID');
  if (!data.campus) throw new Error('MISSING_CAMPUS');
  if (!ctx.caller.viaGame) throw officeCoded_('SEAL_REQUIRED');
  const amt = Number(data.amount_paise);
  if (!Number.isInteger(amt) || amt < 0) throw new Error('BAD_AMOUNT');
  const ss = officeOpen_(data.campus, officeFy_(officeToday_()));
  const tag = 'bank-later:' + id, rows = officeRows_(ss, 'Opening');
  if (rows.some(function (r) { return r.seal === tag; })) return { opening: officeOpening_(ss), bank_set: true, duplicate: true };
  if (!officeHasOpening_(ss)) throw officeCoded_('OPENING_NOT_SEALED');
  const st = officeBankOpeningState_(ss);
  if (st.state === 'set') throw officeCoded_('BANK_OPENING_SET');
  if (st.state === 'zero_seal') {
    officeReplaceRow_(ss, 'Opening', st.index, { amount_paise: amt, seal: tag }, ctx.caller, { action: 'opening.bankSet', campus: data.campus });
  } else {
    officeAppend_(ss, 'Opening', { id: id + ':0', campus: data.campus, mode: 'bank', bucket: '', amount_paise: amt, seal: tag }, ctx.caller, { action: 'opening.bankSet', campus: data.campus });
  }
  return { opening: officeOpening_(ss), bank_set: true };
}

// 1450: the school's own bank opening in this book: 'unset' (no campus bank row), 'zero_seal' (only the old Seal's ₹0 row: not entered) or
// 'set'. index = the row (0-based among data rows) of the latest campus bank row. Per-account openings don't count.
function officeBankOpeningState_(ss) {
  let index = -1, row = null;
  officeRows_(ss, 'Opening').forEach(function (r, i) { if (!r.account && r.mode === 'bank') { index = i; row = r; } });
  if (!row) return { state: 'unset', index: -1 };
  return { state: Number(row.amount_paise) === 0 && /^ob:/.test(String(row.seal || '')) ? 'zero_seal' : 'set', index: index };
}
function officeBankOpeningSet_(ss) { return officeBankOpeningState_(ss).state === 'set'; }

// 1450: Jarvis's counts-only check before anyone sets a bank opening: per school, sealed yes/no and the bank opening's state. No amounts.
function officeOpeningBankStatus_(ctx) {
  const lock = officeSchoolLock_(ctx && ctx.caller), out = [];
  OFFICE_CAMPUSES.filter(function (c) { return !lock || lock(c); }).forEach(function (c) {
    if (!officeHasBook_(c, officeFy_(officeToday_()))) { out.push({ campus: c, sealed: false, bank: 'no_book' }); return; }
    const ss = officeOpen_(c, officeFy_(officeToday_()));
    out.push({ campus: c, sealed: officeHasOpening_(ss), bank: officeBankOpeningState_(ss).state });
  });
  return { schools: out };
}

// The school's own opening (opening.set rows; per-account openings don't count) is in this book.
function officeHasOpening_(ss) {
  return officeRows_(ss, 'Opening').some(function (r) { return !r.account; });
}

// Opening balances in paise; zero when absent, the latest row per mode/bucket wins.
function officeOpening_(ss) {
  const o = { cash: { petty: 0, fee: 0, other: 0 }, bank: 0, upi: 0 };
  officeRows_(ss, 'Opening').forEach(function (r) {
    if (r.account) return; // per-account openings (bank/credit accounts) are not the campus cash/bank/upi opening
    if (r.mode === 'cash') o.cash[r.bucket] = r.amount_paise; else o[r.mode] = r.amount_paise;
  });
  return o;
}

// lane-d: { campus: [category, ...] } of the heads each school hides (latest row per campus and category wins)
function officeHiddenHeads_() {
  const last = {};
  officeRows_(officeConfigBook_(), 'HiddenHeads').forEach(function (r) { last[r.campus + '|' + r.category] = r; });
  const out = {};
  Object.keys(last).forEach(function (k) { const r = last[k]; if (String(r.hidden) === 'true') (out[r.campus] = out[r.campus] || []).push(r.category); });
  return out;
}
// hide (or show again) one expense head at one school: a Money-out category that exists; appends a row and audits it
// lane-d: the Tally set-up, answered by the accounts verifier (game role accounts_verifier → FinanceHead here) or the Owner. One value per
// known key: the choices, short notes, one key per school box (ledger:<school>:<petty|fee|other|bank>) and one per Day Book head
// (head:<category>), each a ledger name. The Tally export reads exactly this (officeTallyAnswers_), never a guess.
var OFFICE_TALLY_KEYS = {
  import_format: ['xml', 'excel'], tally_version: ['prime', 'erp9'], company_model: ['one', 'per_school'], credit_bills: ['journal', 'purchase'],
  voucher_numbering: ['tally', 'ours'], fee_income: ['one_ledger', 'per_head'], fee_vouchers: ['day_total', 'per_entry'], cost_centres: ['yes', 'no'],
  reversal_style: ['opposite_voucher', 'cancel_original'], export_frequency: ['daily', 'weekly', 'monthly'], export_days: ['closed_only', 'provisional_too'],
  company_note: 'text', cost_centre_names: 'text', narration_note: 'text', gst_tds_note: 'text',
  passthrough_note: 'text', year_note: 'text',
  upload_ledger_list: 'text', upload_test_import: 'text', // the Files row id of the verifier's upload (a document in the school book, its Drive folder)
};
function officeTallyAnswers_() {
  const out = {};
  officeRows_(officeConfigBook_(), 'TallySetup').forEach(function (r) { out[r.key] = { value: String(r.value), at: r.created_at, by: r.created_by }; });
  return out;
}
function officeTallyGet_() { return { answers: officeTallyAnswers_(), keys: OFFICE_TALLY_KEYS }; }
function officeTallySet_(ctx, data) {
  const key = String(data.key || ''), value = String(data.value == null ? '' : data.value).trim();
  const lm = /^ledger:([A-Z0-9]{2,8}):(petty|fee|other|bank)$/.exec(key), head = /^head:([a-z0-9_]{1,40})$/.exec(key);
  const ledger = !!lm && OFFICE_CAMPUSES.indexOf(lm[1]) !== -1; // any of this office's campuses (config), not a fixed list
  if (lm && !ledger) throw new Error('BAD_FIELD');
  const kind = ledger || head ? 'ledger' : Object.prototype.hasOwnProperty.call(OFFICE_TALLY_KEYS, key) ? OFFICE_TALLY_KEYS[key] : null;
  if (!kind || (head && !officeCategory_(head[1]))) throw new Error('BAD_FIELD');
  if (Array.isArray(kind) ? kind.indexOf(value) === -1 : !value || value.length > (kind === 'ledger' ? 120 : 480)) throw officeCoded_('BAD_INPUT');
  const iso = officeNow_().toISOString(), row = { key: key, value: value, created_at: iso, created_by: ctx.caller.email };
  officeWriteRow_(officeConfigBook_(), 'TallySetup', row);
  officeWriteRow_(officeCollectionAuditBook_(ctx.caller), 'Audit', { id: Utilities.getUuid(), ts: iso, who: ctx.caller.email, action: 'tally.set', tab: 'TallySetup', row_id: key, campus: data.campus || '', after: JSON.stringify(row) });
  return { key: key, saved: true };
}

function officeHeadsHide_(ctx, data) {
  const cat = officeCategory_(String(data.category || ''));
  if (!cat || cat.direction !== 'OUT') throw new Error('BAD_CATEGORY');
  if (OFFICE_CAMPUSES.indexOf(data.campus) === -1) throw new Error('MISSING_CAMPUS');
  if (typeof data.hidden !== 'boolean') throw new Error('BAD_FIELD');
  const iso = officeNow_().toISOString();
  const row = { campus: data.campus, category: cat.id, hidden: String(data.hidden), created_at: iso, created_by: ctx.caller.email };
  officeWriteRow_(officeConfigBook_(), 'HiddenHeads', row);
  officeWriteRow_(officeCollectionAuditBook_(ctx.caller), 'Audit', {
    id: Utilities.getUuid(), ts: iso, who: ctx.caller.email, action: 'heads.hide', tab: 'HiddenHeads', row_id: data.campus + ':' + cat.id, campus: data.campus, after: JSON.stringify(row),
  });
  return { campus: data.campus, category: cat.id, hidden: data.hidden };
}
