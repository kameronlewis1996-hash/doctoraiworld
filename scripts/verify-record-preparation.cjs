'use strict';

// Run selected production functions with fictional records and an in-memory UI.
// This does not start the application, render a page, or access browser storage/network.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../health-hub.js'), 'utf8');
const healthStateCore = require('../server-src/_lib/doctorai-core.cjs');
const clone = value => JSON.parse(JSON.stringify(value));
const escaped = value => String(value ?? '').replace(/[&<>'"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[character]);
const decode = value => String(value).replace(/&quot;|&#39;|&lt;|&gt;|&amp;/g, entity => ({ '&quot;': '"', '&#39;': "'", '&lt;': '<', '&gt;': '>', '&amp;': '&' })[entity]);
function between(start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, `Production source fixture exists: ${start.trim()}`);
  return source.slice(first, last);
}
function declaration(name) {
  const line = source.match(new RegExp(`^  const ${name} = .+$`, 'm'))?.[0];
  assert.ok(line, `Production declaration exists: ${name}`);
  return line;
}
const production = [
  declaration('escapeHTML'),
  between('  function currentSessionOwnerVerified()', '  function currentHealthOwnerReady()'),
  between('  function currentHealthOwnerReady()', '  function updateTodayFocusSyncFeedback('),
  "let trendRange = 'blood-pressure';",
  "let timelineFilter = 'all';",
  between('  let measurementIdSequence =', '  const state = {'),
  between('  function appointmentGroups(', '  function renderTodayOverview('),
  between('  const symptomImpactLabels =', '  const symptomLogDescription ='),
  between('  const measurementPills =', '  const showToast ='),
  between('  function createMeasurementId()', '  function healthStateSnapshot()'),
  between('  function renderMedicationHistory()', '  function renderAppointments('),
  between('  function renderTimeline()', '  function renderDocuments()'),
  between('  let careSummaryDraft =', '  function openPersonalOverview('),
  between('  function renderAppointments(', '  function renderProfileShortcuts('),
  between('  const measurementTypeLabel =', '  function renderHealthAlerts('),
  between('  function openAppointmentModal(', '  function openProviderModal('),
  between('  function openMeasurementEditor(', '  function openMeasurementModal()'),
  between('  function openMeasurementModal()', '  function openHealthModal()'),
  between('  function medicationObservations(', '  function printCareSummary('),
  between('  function handleModalSubmit(', '  function renderLocalMedicationDatabaseResult('),
  between('  async function handleClick(', '  function setupQuickAccessOrbit(')
].join('\n');

const now = new Date(2026, 9, 14, 12, 0, 0).getTime();
class FixtureDate extends Date {
  constructor(...values) { super(...(values.length ? values : [now])); }
  static now() { return now; }
}
class FixtureFormData {
  constructor(form) { this.values = { ...form.values }; this.entriesSelected = (form.choices || []).map(choice => choice.querySelector("input")).filter(input => input.checked).map(input => input.value); }
  entries() { return Object.entries(this.values)[Symbol.iterator](); }
  get(name) { return this.values[name] ?? null; }
  getAll(name) { return name === "entry" ? this.entriesSelected : []; }
}
function appointmentForm(values, id = '') {
  const form = {
    values, dataset: { modalForm: 'appointment', editAppointmentId: id }, elements: {},
    matches: () => false,
    closest: selector => selector === '[data-modal-form]' ? form : null
  };
  for (const [name, value] of Object.entries(values)) form.elements[name] = { value, focused: false, focus() { this.focused = true; } };
  return form;
}
function measurementForm(values, id = '') {
  const form = {
    values, dataset: { modalForm: 'measurement', editMeasurementId: id }, elements: {},
    matches: () => false,
    closest: selector => selector === '[data-modal-form]' ? form : null
  };
  for (const [name, value] of Object.entries(values)) form.elements[name] = { value, focused: false, focus() { this.focused = true; } };
  return form;
}
function appointmentRequestForm(values) {
  const form = { values, elements: { reason: { focused: false, focus() { this.focused = true; } } },
    matches: selector => selector === '[data-appointment-request-form]', closest: () => null,
    querySelector: selector => selector === '[name="reason"]' ? form.elements.reason : null };
  return form;
}
function attributes(tag) {
  return Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, decode(value)]));
}
function prefilledForm(html) {
  const opening = attributes(html.match(/<form\b[^>]*>/)?.[0] || '');
  const values = {};
  for (const match of html.matchAll(/<input\b[^>]*>/g)) {
    const attrs = attributes(match[0]);
    if (attrs.name) values[attrs.name] = attrs.value || '';
  }
  for (const [, openingTag, text] of html.matchAll(/(<textarea\b[^>]*>)([\s\S]*?)<\/textarea>/g)) values[attributes(openingTag).name] = decode(text);
  return appointmentForm(values, opening['data-edit-appointment-id'] || '');
}
function briefForm(html) {
  const questionField = { focused: false, focus() { this.focused = true; } };
  const choices = [...html.matchAll(/<label class="care-summary-choice">([\s\S]*?)<\/label>/g)].map(([, contents]) => {
    const input = { checked: false, value: attributes(contents.match(/<input\b[^>]*>/)[0]).value };
    return { html: contents, querySelector: selector => selector === 'input' ? input : null };
  });
  return {
    values: { questions: '' }, elements: {}, choices,
    matches: selector => selector === '[data-care-summary-form]',
    querySelector: selector => selector === '[name="questions"]' ? questionField : null
  };
}
function fixture(initial = {}) {
  const state = { medications: [], appointments: [], providers: [], timeline: [], measurements: [], documents: [], tasks: [], profile: {}, memoryEnabled: false, memoryDetails: [], ...clone(initial) };
  const observed = { modals: [], toasts: [], saves: [], renders: 0, closes: 0, routes: [], forbiddenCalls: 0, confirm: true, confirmations: [], reviewFocus: 0, printClassRemoved: 0, printRemoved: 0 };
  let activeBriefForm;
  const forbidden = () => { observed.forbiddenCalls++; throw new Error('Browser, network and real storage access are forbidden in this synthetic check.'); };
  const context = vm.createContext({
    state, Date: FixtureDate, FormData: FixtureFormData,
    currentMedicationRecords: () => require("../medication-records.js").currentMedicines(state.medications),
    accountSessionReady: true, accountSessionVerification: 'verified', authUser: null, accountSyncState: 'not-signed-in', medicationAccountDataReady: false, cloudSyncEnabled: true,
    activeHealthDataOwner: 'guest', localHealthAccountScope: 'guest',
    splitDetails: value => String(value || '').split(',').map(item => item.trim()).filter(Boolean),
    els: {
      appointmentsCount: {}, upcomingAppointments: {}, pastAppointments: {},
      medicationHistory: { innerHTML: '' }, timelineList: { innerHTML: '' },
      measurementValue: { textContent: '', innerHTML: '' }, measurementLabel: { textContent: '' },
      measurementStatus: { textContent: '' }, largeChart: { hidden: false }, measurementChips: { innerHTML: '' },
      modalBody: { append: item => observed.returnedForm = item },
      modalTitle: { setAttribute() {}, focus: () => observed.reviewFocus++ }
    },
    document: { body: { classList: { contains: () => false, remove: () => observed.printClassRemoved++ } }, querySelector: () => null },
    window: { confirm: message => { observed.confirmations.push(message); return observed.confirm; }, fetch: forbidden, open: forbidden },
    fetch: forbidden, localStorage: { getItem: forbidden, setItem: forbidden }, sessionStorage: { getItem: forbidden, setItem: forbidden },
    iconMarkup: () => '<svg aria-hidden="true"></svg>',
    timelineIconMarkup: () => '<svg aria-hidden="true"></svg>',
    hasProAccess: () => true, isDocumentEntry: () => false,
    symptomLogDescription: item => item.description || '',
    $$: () => [],
    formatShortDate: value => 'Short ' + value,
    formatDate: value => `Formatted ${value}`, formatTime: value => value,
    appointmentParts: () => ({ day: '20', month: 'Oct', weekday: 'Tue' }),
    $: selector => selector === '[data-care-summary-form]' ? activeBriefForm : selector === '#care-summary-print' ? observed.printRoot || null : null,
    setModal: (title, eyebrow, html) => { observed.modals.push({ title, eyebrow, html }); if (html.includes('data-care-summary-form')) activeBriefForm = briefForm(html); },
    saveState: () => observed.saves.push(clone(state)), renderAll: () => observed.renders++,
    clearMedicationSafetyResults: () => {},
    focusCurrentViewHeading: () => {},
    closeModal: () => observed.closes++, showToast: text => observed.toasts.push(text),
    showView: (...route) => observed.routes.push(route)
  });
  vm.runInContext(production, context, { timeout: 1000, filename: 'health-hub-selected-record-functions.js' });
  return { context, state, observed, modal: () => observed.modals.at(-1), brief: () => activeBriefForm };
}
function serializeHealthState(state) {
  const cloneSource = declaration('clone');
  const serializerSource = source.match(/^  const serialiseHealthState = \(\) => \(\{[\s\S]*?^  \}\);/m)?.[0];
  assert.ok(cloneSource && serializerSource, 'The actual browser serializer is available for measurement identity checks.');
  const serialized = new vm.Script(cloneSource + '\n' + serializerSource + '\nserialiseHealthState();', { filename: 'health-hub.js:serialiseHealthState' }).runInNewContext({ state });
  return JSON.parse(JSON.stringify(serialized));
}
async function healthStateApiRoundTrip(state) {
  let stored = null;
  const account = { sub: 'synthetic-measurement-owner', email: 'measurement@example.invalid' };
  const serviceCore = {
    ...healthStateCore,
    identityFromRequest: async () => account,
    storageConfigured: () => true,
    accountKey: () => 'synthetic-measurement-owner',
    rateLimit: async () => ({ allowed: true, retryAfter: 0 }),
    saveHealthState: async (_owner, value) => { stored = { state: clone(value), updatedAt: 1700000000000 }; },
    readHealthState: async () => stored ? clone(stored) : null
  };
  const handlerModule = { exports: {} };
  const handlerSource = fs.readFileSync(require.resolve('../api/health/state.js'), 'utf8');
  vm.runInNewContext(handlerSource, {
    module: handlerModule,
    require: name => {
      assert.equal(name, '../../server-src/_lib/doctorai-core.cjs');
      return serviceCore;
    },
    Date
  }, { filename: 'api/health/state.js:measurement-roundtrip' });
  const responseFor = () => ({
    statusCode: 0, headers: {}, body: null,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = clone(value); return this; }
  });
  const writeResponse = responseFor();
  await handlerModule.exports({ method: 'PUT', body: JSON.stringify({ state }) }, writeResponse);
  assert.equal(writeResponse.statusCode, 200, 'The actual API accepts the browser-serialized measurement state.');
  const readResponse = responseFor();
  await handlerModule.exports({ method: 'GET' }, readResponse);
  assert.equal(readResponse.statusCode, 200, 'The actual API returns the saved measurement state.');
  return readResponse.body.state;
}
function submit(context, form) {
  let prevented = false;
  context.handleModalSubmit({ target: form, preventDefault() { prevented = true; } });
  assert.ok(prevented, 'The real submit handler intercepts the fictional form.');
}
async function click(context, attribute, value = '') {
  const key = attribute.replace(/^data-/, '').replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
  const button = { dataset: { [key]: value } };
  await context.handleClick({ target: { closest: selector => selector === `[${attribute}]` ? button : null }, preventDefault() {} });
}

function verifyAppointmentDayRefresh() {
  const f = fixture({ appointments: [{ id: 'fictional-refresh-visit', title: 'Fictional visit', date: '2026-10-14', time: '09:00', status: 'upcoming' }] });
  const before = clone(f.state);
  const calls = { overview: 0, preview: 0, appointments: 0 };
  let clock = new Date(2026, 9, 14, 12, 0, 0).getTime();
  f.context.Date = class extends Date {
    constructor(...values) { super(...(values.length ? values : [clock])); }
  };
  f.context.renderMedicationLibrary = () => {};
  f.context.renderMedicationSchedule = () => {};
  f.context.clearMedicationSafetyResults = () => {};
  f.context.renderHealthAlerts = () => {};
  f.context.renderTodayOverview = () => calls.overview++;
  f.context.renderTodayAppointment = () => calls.preview++;
  f.context.renderAppointments = () => calls.appointments++;
  // Invoke only the real controller; browser events and timer execution are not exercised.
  f.context.refreshAppointmentDateViews();
  assert.deepEqual(calls, { overview: 1, preview: 1, appointments: 1 }, 'The initial day refresh updates all three appointment surfaces.');
  clock = new Date(2026, 9, 14, 23, 59, 59).getTime();
  f.context.refreshAppointmentDateViews();
  assert.deepEqual(calls, { overview: 1, preview: 1, appointments: 1 }, 'Repeated refresh on the same local day does not rerender.');
  clock = new Date(2026, 9, 15, 0, 0, 0).getTime();
  f.context.refreshAppointmentDateViews();
  assert.deepEqual(calls, { overview: 2, preview: 2, appointments: 2 }, 'Advancing to the next local day refreshes overview, preview and appointment list once.');
  f.context.refreshAppointmentDateViews();
  assert.deepEqual(calls, { overview: 2, preview: 2, appointments: 2 }, 'The new local day is recorded before later refresh calls.');
  assert.deepEqual(clone(f.state), before, 'The date-view refresh does not rewrite saved records.');
  assert.equal(f.observed.saves.length, 0, 'The date-view refresh does not persist derived UI state.');
  assert.equal(f.observed.forbiddenCalls, 0);
}

async function verifyAppointmentDateGroups() {
  const records = [
    { id: 'future-later', title: 'Later fictional visit', date: '2026-10-20', time: '15:00', status: 'upcoming' },
    { id: 'previous-later-time', title: 'Yesterday later', date: '2026-10-13', time: '16:00', status: 'upcoming' },
    { id: 'date-invalid', title: 'Invalid <date> & details', date: '2026-02-30', time: '11:00', status: 'upcoming' },
    { id: 'previous-older', title: 'Older fictional visit', date: '2026-10-01', time: '09:00', status: 'upcoming' },
    { id: 'today-later', title: 'Today later', date: '2026-10-14', time: '18:00', status: 'past' },
    { id: 'date-missing', title: 'Missing fictional date', time: '08:00', status: 'past', opaqueMetadata: { retained: true } },
    { id: 'today-earlier', title: 'Today earlier', date: '2026-10-14', time: '07:00', status: 'upcoming' },
    { id: 'future-legacy-past', title: 'Future visit with stale status', date: '2026-10-16', time: '09:00', status: 'past' },
    { id: 'previous-earlier-time', title: 'Yesterday earlier', date: '2026-10-13', time: '08:00', status: 'upcoming' },
    { id: 'date-unknown', title: 'Unknown fictional date', date: 'not-a-date', time: '10:00', status: 'upcoming' }
  ];
  const history = [{ id: 'original-grouping-history', type: 'appointment', title: 'Original history must stay unchanged' }];
  const f = fixture({ appointments: records, timeline: history });
  const before = clone(f.state);
  const ids = entries => Array.from(entries, entry => entry.id);
  const groups = f.context.appointmentGroups(new FixtureDate(2026, 9, 14, 12));
  const expectedUpcoming = ['today-earlier', 'today-later', 'future-legacy-past', 'future-later'];
  const expectedPrevious = ['previous-later-time', 'previous-earlier-time', 'previous-older'];
  const expectedNeedsDate = ['date-invalid', 'date-missing', 'date-unknown'];
  assert.deepEqual(ids(groups.upcoming), expectedUpcoming, 'Today/future dates win over legacy status and sort by ascending date/time.');
  assert.deepEqual(ids(groups.previous), expectedPrevious, 'Past dates win over stale upcoming status and sort by descending date/time.');
  assert.deepEqual(ids(groups.needsDate), expectedNeedsDate, 'Missing, invalid and unknown dates form a separate group in saved order.');
  assert.deepEqual(ids(vm.runInContext('upcomingAppointments()', f.context)), expectedUpcoming, 'The existing next-appointment consumer returns only valid today/future appointments.');
  assert.equal(vm.runInContext('upcomingAppointments()[0].id', f.context), 'today-earlier', 'A stale past-dated upcoming record cannot become the next appointment.');
  assert.deepEqual(clone(f.state), before, 'Grouping preserves stored record order, fields, statuses and history.');

  f.context.renderAppointments();
  const current = f.context.els.upcomingAppointments.innerHTML;
  const previous = f.context.els.pastAppointments.innerHTML;
  const editIDs = html => [...html.matchAll(/data-edit-appointment="([^"]+)"/g)].map(([, id]) => decode(id));
  const deleteIDs = html => [...html.matchAll(/data-delete-appointment="([^"]+)"/g)].map(([, id]) => decode(id));
  assert.deepEqual(editIDs(current), [...expectedUpcoming, ...expectedNeedsDate], 'The current card renders the same upcoming order and all date-needed entries with Edit.');
  assert.deepEqual(deleteIDs(current), [...expectedUpcoming, ...expectedNeedsDate], 'Every upcoming/date-needed record retains its Delete action.');
  assert.deepEqual(editIDs(previous), expectedPrevious, 'Previous appointments remain visible and editable in reverse date/time order.');
  assert.deepEqual(deleteIDs(previous), expectedPrevious, 'Previous appointments retain their exact Delete actions.');
  assert.match(current, /needs? (?:a )?(?:valid )?date|date (?:needs? (?:review|confirmation)|to (?:check|confirm))/i, 'Date-needed records have a visible explanatory label.');
  assert.ok(current.includes(escaped(records[2].title)), 'Date-needed titles remain escaped.');
  assert.doesNotMatch(current, /Invalid <date>/, 'Invalid-date display cannot inject markup.');
  for (const id of expectedNeedsDate) assert.ok(!current.includes(`data-prepare-appointment="${id}"`), 'Date-needed entries cannot imply a scheduled next appointment.');
  assert.match(f.context.els.appointmentsCount.textContent, /^4\b/, 'Scheduled count includes only valid today/future dates.');
  assert.deepEqual(clone(f.state), before, 'Rendering does not rewrite saved status or history to produce its groups.');
  assert.equal(f.observed.saves.length, 0, 'Grouping/rendering does not save derived state.');

  f.context.openCareSummary();
  assert.doesNotMatch(f.modal().html, /name="appointment"/, "The medication summary does not share appointment details.");
  assert.deepEqual(clone(f.state), before);

  const boundary = fixture({ appointments: [{ id: 'day-boundary', title: 'Fictional boundary visit', date: '2026-10-14', time: '00:01', status: 'upcoming' }] });
  const lateToday = boundary.context.appointmentGroups(new FixtureDate(2026, 9, 14, 23, 59, 59));
  const nextDay = boundary.context.appointmentGroups(new FixtureDate(2026, 9, 15, 0, 0, 0));
  assert.deepEqual(ids(lateToday.upcoming), ['day-boundary'], 'An appointment remains in today’s group until the local day changes, even after its time.');
  assert.deepEqual(ids(lateToday.previous), []);
  assert.deepEqual(ids(nextDay.upcoming), [], 'The same record leaves upcoming at the next local day boundary.');
  assert.deepEqual(ids(nextDay.previous), ['day-boundary']);
  assert.equal(boundary.state.appointments[0].status, 'upcoming', 'Day-boundary grouping does not migrate stored status.');

  const move = fixture({ appointments: [{ id: 'date-edit-move', title: 'Fictional movable visit', date: '2026-10-13', time: '09:00', status: 'upcoming', opaqueMetadata: { retained: true } }], timeline: history });
  const edited = { title: 'Fictional movable visit', provider: 'Fictional clinic', date: '2026-10-20', time: '09:00', location: 'Room one', note: 'Fictional preparation' };
  assert.deepEqual(ids(move.context.appointmentGroups().previous), ['date-edit-move']);
  await click(move.context, 'data-edit-appointment', 'date-edit-move');
  assert.equal(prefilledForm(move.modal().html).values.date, '2026-10-13', 'A previous appointment opens its actual existing date for editing.');
  submit(move.context, appointmentForm(edited, 'date-edit-move'));
  assert.deepEqual(ids(move.context.appointmentGroups().upcoming), ['date-edit-move'], 'Editing the saved date moves that same appointment into upcoming.');
  assert.deepEqual(ids(move.context.appointmentGroups().previous), []);
  move.context.renderAppointments();
  assert.deepEqual(editIDs(move.context.els.upcomingAppointments.innerHTML), ['date-edit-move']);
  assert.deepEqual(editIDs(move.context.els.pastAppointments.innerHTML), []);
  submit(move.context, appointmentForm({ ...edited, date: '2026-10-12' }, 'date-edit-move'));
  assert.deepEqual(ids(move.context.appointmentGroups().upcoming), []);
  assert.deepEqual(ids(move.context.appointmentGroups().previous), ['date-edit-move'], 'Moving the date back moves the existing record into previous.');
  assert.equal(move.state.appointments.length, 1, 'Date corrections never create duplicate appointments.');
  assert.equal(move.state.appointments[0].status, 'upcoming');
  assert.deepEqual(move.state.appointments[0].opaqueMetadata, { retained: true });
  assert.deepEqual(clone(move.state.timeline.slice(2)), history, 'Date edits retain original history after their separate update events.');

  const repair = fixture({ appointments: [records[5]] });
  assert.deepEqual(ids(repair.context.appointmentGroups().needsDate), ['date-missing']);
  await click(repair.context, 'data-edit-appointment', 'date-missing');
  const repairedForm = prefilledForm(repair.modal().html);
  assert.equal(repairedForm.dataset.editAppointmentId, 'date-missing', 'Date-needed entries open their own edit form.');
  submit(repair.context, appointmentForm({ ...repairedForm.values, date: '2026-10-18', time: '08:00' }, 'date-missing'));
  assert.deepEqual(ids(repair.context.appointmentGroups().needsDate), []);
  assert.deepEqual(ids(repair.context.appointmentGroups().upcoming), ['date-missing'], 'A repaired valid date can become upcoming despite its preserved legacy past status.');
  assert.equal(repair.state.appointments[0].status, 'past');
  for (const item of [f, boundary, move, repair]) assert.equal(item.observed.forbiddenCalls, 0);
}

async function verifyMeasurementHistory() {
  const linkedHistory = {
    id: 'linked-measurement-event', type: 'result', measurementId: 'measurement-target',
    date: '2026-10-13', title: 'Weight logged', description: '70', opaqueMetadata: { retain: 'linked event marker' }
  };
  const unlinkedHistory = {
    id: 'legacy-result-history', type: 'result', date: '2026-10-11',
    title: 'Older manual result', description: 'Keep this unlinked history',
    opaqueMetadata: { retain: 'legacy history marker' }
  };
  const unrelatedHistory = { id: 'unrelated-visit-event', type: 'appointment', title: 'Other history' };
  const target = {
    id: 'measurement-target', type: 'weight', value: '70', date: '2026-10-13', unit: 'kg',
    note: '<script>measurement note</script>', createdAt: 12345, opaqueMetadata: { retain: 'target marker' }
  };
  const legacy = {
    type: 'weight', value: '71', date: '2026-10-14', unit: 'kg', note: 'Legacy note',
    opaqueMetadata: { retain: 'older reading marker' }
  };
  const numericId = { id: 23, type: 'sleep', value: '7', date: '2026-10-12', unit: 'hours', sourceMetadata: { keep: true } };
  const f = fixture({ measurements: [target, legacy, numericId], timeline: [linkedHistory, unlinkedHistory, unrelatedHistory] });
  assert.equal(f.context.ensureMeasurementIds(f.state.measurements), true, 'Legacy readings receive persistent IDs.');
  const migratedLegacyId = String(f.state.measurements[1].id);
  assert.ok(migratedLegacyId && migratedLegacyId !== '23' && migratedLegacyId !== 'measurement-target');
  assert.equal(f.state.measurements[2].id, 23, 'A unique existing numeric ID remains unchanged.');
  assert.equal(f.context.ensureMeasurementIds(f.state.measurements), false, 'The migration leaves saved IDs stable on later renders and reloads.');
  assert.equal(String(f.state.measurements[1].id), migratedLegacyId);
  assert.deepEqual(f.state.measurements[1].opaqueMetadata, legacy.opaqueMetadata, 'Legacy metadata survives ID migration.');

  const beforeRender = clone(f.state);
  f.context.renderMeasurement('weight');
  assert.equal(f.context.els.measurementValue.innerHTML, '71', 'The trend summary shows the newest dated reading.');
  assert.match(f.context.els.measurementStatus.textContent, /recorded value; no interpretation/i, 'The trend status uses neutral recorded-value wording.');
  assert.equal(f.context.els.largeChart.hidden, true, 'The decorative static chart stays hidden without data-backed chart points.');
  const historyHTML = f.context.els.measurementChips.innerHTML;
  assert.match(historyHTML, /measurement-summary-chips[^]*?<b>71<\/b>/, 'The summary chip uses the newest dated reading even after ID migration.');
  for (const id of ['measurement-target', migratedLegacyId, '23']) {
    assert.ok(historyHTML.includes('data-edit-measurement="' + escaped(id) + '"'), 'Each reading has an edit action keyed by its stable ID.');
    assert.ok(historyHTML.includes('data-delete-measurement="' + escaped(id) + '"'), 'Each reading has a delete action keyed by its stable ID.');
  }
  assert.ok(historyHTML.includes('&lt;script&gt;measurement note&lt;/script&gt;') && !historyHTML.includes('<script>measurement note'), 'Legacy notes are escaped in the measurement history.');
  assert.deepEqual(clone(f.state), beforeRender, 'History rendering does not rewrite saved records or timeline entries.');

  await click(f.context, 'data-edit-measurement', 'measurement-target');
  assert.equal(f.modal().title, 'Edit measurement');
  assert.ok(f.modal().html.includes('data-edit-measurement-id="measurement-target"'), 'The edit form names only the chosen measurement.');
  assert.ok(f.modal().html.includes('<option value="weight" selected>Weight</option>'), 'The measurement type is preselected for the selected record.');
  assert.ok(f.modal().html.includes('value="70"') && f.modal().html.includes('value="2026-10-13"'), 'The selected value and date are prefilled.');
  assert.ok(f.modal().html.includes('&lt;script&gt;measurement note&lt;/script&gt;') && !f.modal().html.includes('<script>measurement note'), 'The edit form safely escapes a legacy note.');
  const beforeInvalidCorrection = clone(f.state);
  for (const date of ['2026-02-30', '2026-13-01']) {
    const invalid = measurementForm({ type: 'weight', value: '69.5', date, note: 'Should not save' }, 'measurement-target');
    submit(f.context, invalid);
    assert.deepEqual(clone(f.state), beforeInvalidCorrection, 'An impossible measurement date leaves saved readings unchanged.');
    assert.ok(invalid.elements.date.focused, 'An impossible measurement date receives focus.');
  }
  assert.equal(f.observed.saves.length, 0, 'Invalid measurement dates never persist.');
  const otherMeasurementsBeforeEdit = clone(f.state.measurements.filter(item => String(item.id) !== 'measurement-target'));
  submit(f.context, measurementForm({ type: 'weight', value: '69.5', date: '2026-10-10', note: 'Corrected reading' }, 'measurement-target'));
  const edited = f.state.measurements.find(item => String(item.id) === 'measurement-target');
  assert.equal(edited.value, '69.5');
  assert.equal(edited.date, '2026-10-10');
  assert.equal(edited.note, 'Corrected reading');
  assert.equal(edited.unit, 'kg');
  assert.equal(edited.createdAt, 12345);
  assert.deepEqual(edited.opaqueMetadata, target.opaqueMetadata, 'Editing spreads and preserves unknown measurement metadata.');
  assert.deepEqual(clone(f.state.measurements.filter(item => String(item.id) !== 'measurement-target')), otherMeasurementsBeforeEdit, 'Editing one record does not replace or reorder older readings.');
  assert.equal(f.state.measurements.length, 3, 'Correction does not create a second measurement.');
  assert.equal(f.state.timeline.length, 3, 'Correction does not add a timeline event.');
  const updatedEvent = f.state.timeline.find(item => item.id === linkedHistory.id);
  assert.equal(updatedEvent.description, '69.5', 'A linked timeline event reflects the corrected value in place.');
  assert.equal(updatedEvent.date, '2026-10-10');
  assert.deepEqual(updatedEvent.opaqueMetadata, linkedHistory.opaqueMetadata, 'Editing preserves linked timeline metadata.');
  assert.deepEqual(f.state.timeline.find(item => item.id === unlinkedHistory.id), unlinkedHistory, 'Legacy unlinked history is untouched.');
  assert.deepEqual(f.state.timeline.find(item => item.id === unrelatedHistory.id), unrelatedHistory);
  assert.equal(f.observed.saves.length, 1, 'A valid correction saves once.');

  const serialized = serializeHealthState(f.state);
  assert.equal(healthStateCore.validHealthState(serialized), true, 'The actual server validator accepts IDs and linked timeline references.');
  const reloaded = JSON.parse(JSON.stringify(serialized));
  assert.deepEqual(reloaded.measurements, clone(f.state.measurements), 'Measurement IDs and opaque metadata survive the state serialization roundtrip.');
  assert.deepEqual(reloaded.timeline, clone(f.state.timeline), 'Linked measurement IDs and older timeline metadata survive the state serialization roundtrip.');
  const apiReloaded = await healthStateApiRoundTrip(serialized);
  assert.deepEqual(apiReloaded, reloaded, 'The actual API preserves measurement IDs and linked timeline identifiers after save and reload.');

  const staleSnapshot = clone(f.state);
  await click(f.context, 'data-edit-measurement', 'missing-measurement-id');
  assert.match(f.observed.toasts.at(-1), /no longer in your history/i, 'A stale edit ID has a clear error state.');
  submit(f.context, measurementForm({ type: 'sleep', value: 'fallback must not happen', date: '2026-10-14', note: '' }, 'missing-measurement-id'));
  assert.match(f.observed.toasts.at(-1), /no longer in your history/i, 'Submitting a stale edit ID reports the missing record.');
  assert.deepEqual(clone(f.state), staleSnapshot, 'A stale ID never falls back to another measurement.');
  assert.equal(f.observed.saves.length, 1, 'Stale edits do not save.');

  f.observed.confirm = false;
  const beforeCancel = clone(f.state);
  await click(f.context, 'data-delete-measurement', '23');
  assert.match(f.observed.confirmations.at(-1), /Delete the saved measurement/i, 'Deleting a reading asks for confirmation.');
  assert.deepEqual(clone(f.state), beforeCancel, 'Canceling deletion retains the selected reading and history.');
  f.observed.confirm = true;
  await click(f.context, 'data-delete-measurement', 'measurement-target');
  assert.equal(f.state.measurements.length, 2, 'Confirmed deletion removes only the selected reading.');
  assert.ok(f.state.measurements.some(item => String(item.id) === migratedLegacyId), 'Older readings remain after deletion.');
  assert.ok(f.state.measurements.some(item => String(item.id) === '23'), 'Other existing measurements remain after deletion.');
  assert.ok(!f.state.timeline.some(item => String(item.measurementId ?? '') === 'measurement-target'), 'Deletion removes only timeline entries explicitly linked to that reading.');
  assert.deepEqual(f.state.timeline.find(item => item.id === unlinkedHistory.id), unlinkedHistory, 'Unlinked legacy history remains after reading deletion.');
  assert.deepEqual(f.state.timeline.find(item => item.id === unrelatedHistory.id), unrelatedHistory);
  assert.equal(f.observed.saves.length, 2, 'Confirmed deletion persists once.');

  const add = fixture({ timeline: [unlinkedHistory] });
  submit(add.context, measurementForm({ type: 'heart-rate', value: '68', date: '2026-10-14', note: 'First saved reading' }));
  const added = add.state.measurements[0];
  assert.ok(String(added.id).startsWith('measurement-'), 'New measurements receive stable IDs before persistence.');
  assert.equal(add.state.timeline.length, 2, 'Adding one measurement creates one timeline entry.');
  const addedEvent = add.state.timeline.find(item => String(item.measurementId) === String(added.id));
  assert.ok(addedEvent, 'New timeline entries link to their source measurement.');
  assert.equal(addedEvent.id, 'timeline-measurement-' + added.id, 'A linked timeline event has a stable ID derived from its measurement.');
  const addedEventId = addedEvent.id;
  const timelineLengthBeforeCorrection = add.state.timeline.length;
  submit(add.context, measurementForm({ type: 'heart-rate', value: '69', date: '2026-10-14', note: 'Corrected after review' }, String(added.id)));
  assert.equal(add.state.measurements.length, 1, 'Editing the new reading updates the same record.');
  assert.equal(add.state.timeline.length, timelineLengthBeforeCorrection, 'Editing does not duplicate its linked timeline event.');
  const correctedAddedEvent = add.state.timeline.find(item => String(item.measurementId) === String(added.id));
  assert.equal(correctedAddedEvent.description, '69', 'The linked event changes in place.');
  assert.equal(correctedAddedEvent.id, addedEventId, 'Editing preserves the linked event ID.');
  assert.deepEqual(add.state.timeline.find(item => item.id === unlinkedHistory.id), unlinkedHistory, 'The add/edit flow preserves older unlinked history.');
  assert.equal(healthStateCore.validHealthState(serializeHealthState(add.state)), true, 'The actual state validator accepts a newly saved measurement ID.');

  const empty = fixture();
  empty.context.renderMeasurement('blood-pressure');
  assert.match(empty.context.els.measurementChips.innerHTML, /No measurements saved yet/ , 'An empty history has a clear next step.');
  assert.equal(empty.context.els.largeChart.hidden, true);
  assert.equal(empty.observed.forbiddenCalls, 0);
  assert.equal(add.observed.forbiddenCalls, 0);
  assert.equal(f.observed.forbiddenCalls, 0);
}

function verifyMeasurementOwnerScopedMigration() {
  const prefix = 'doctorai-health-hub-';
  const key = (scope, item) => scope === null ? prefix + item : scope === 'guest' ? prefix + 'guest-' + item : prefix + 'account-' + scope + '-' + item;
  const memory = new Map([
    [key(null, 'measurements'), JSON.stringify([{ type: 'weight', value: 'unassigned-only', date: '2026-10-01', legacyMarker: 'unassigned' }])],
    [key('guest', 'measurements'), JSON.stringify([{ type: 'weight', value: 'guest-only', date: '2026-10-04', legacyMarker: 'guest' }])],
    [key('scope-a', 'measurements'), JSON.stringify([{ type: 'weight', value: 'account-a-only', date: '2026-10-02', legacyMarker: 'account-a' }])],
    [key('scope-b', 'measurements'), JSON.stringify([{ type: 'weight', value: 'account-b-only', date: '2026-10-03', legacyMarker: 'account-b' }])]
  ]);
  const writes = [];
  const localStorage = {
    getItem: storageKey => memory.get(storageKey) ?? null,
    setItem: (storageKey, value) => { writes.push({ key: storageKey, value }); memory.set(storageKey, value); }
  };
  const sourceToRun = [
    declaration('storagePrefix'),
    declaration('accountScopedStorageKeys'),
    'let localHealthAccountScope = null;',
    'let localStorageAllowed = true;',
    'let localStorageWriteFailed = false;',
    'let deviceStorageChoice = "yes";',
    between('  const localStorageKey = key => {', '  const clone = value =>'),
    declaration('clone'),
    declaration('emptyProfile'),
    between('  let measurementIdSequence =', '  const state = {'),
    'let localStateUpdatedAt = 0;',
    'const sessionHealthStateCache = new Map();',
    'let activeHealthDataOwner = "pending";',
    'let healthOwnerRevision = 0;',
    'let cloudSyncTimer = 0; let cloudSyncDirty = false; let cloudSyncRevision = 0; let cloudSyncEnabled = true;',
    'const clearMedicationSafetyResults = () => {};',
    between('  function healthStateSnapshot()', '  const els = {')
  ].join('\n');
  const context = vm.createContext({
    state: { medications: [], appointments: [], providers: [], timeline: [], documents: [], measurements: [], tasks: [], profile: {}, memoryEnabled: false, memoryDetails: [] },
    localStorage, window: { clearTimeout() {} }, renderStorageStatus() {}
  });
  vm.runInContext(sourceToRun, context, { timeout: 1000, filename: 'health-hub-measurement-owner-migration.js' });

  context.activateHealthDataOwner({ email: 'owner-a@example.invalid' }, 'scope-a', false);
  const accountAId = String(context.state.measurements[0].id);
  assert.ok(accountAId, 'Account A legacy records receive an ID in the account A namespace.');
  assert.equal(context.state.measurements[0].legacyMarker, 'account-a');
  context.activateHealthDataOwner(null, '', true);
  const guestId = String(context.state.measurements[0].id);
  assert.ok(guestId && guestId !== accountAId, 'Verified signed-out mode restores only the intentionally guest-scoped record.');
  assert.equal(context.state.measurements[0].legacyMarker, 'guest');
  assert.equal(JSON.parse(memory.get(key(null, 'measurements')))[0].id, undefined, 'Unassigned legacy records remain unchanged and are never migrated into guest storage.');
  context.activateHealthDataOwner({ email: 'owner-b@example.invalid' }, 'scope-b', false);
  const accountBId = String(context.state.measurements[0].id);
  assert.ok(accountBId && accountBId !== accountAId && accountBId !== guestId, 'Account B receives its own stable migration ID.');
  assert.equal(context.state.measurements[0].legacyMarker, 'account-b');
  context.activateHealthDataOwner({ email: 'owner-a@example.invalid' }, 'scope-a', false);
  assert.equal(String(context.state.measurements[0].id), accountAId, 'Switching back restores the account A session record with its same ID.');
  assert.equal(context.state.measurements[0].legacyMarker, 'account-a', 'Account A cannot receive guest or account B records.');

  const savedA = JSON.parse(memory.get(key('scope-a', 'measurements')));
  const savedB = JSON.parse(memory.get(key('scope-b', 'measurements')));
  const savedGuest = JSON.parse(memory.get(key('guest', 'measurements')));
  const savedUnassigned = JSON.parse(memory.get(key(null, 'measurements')));
  assert.equal(String(savedA[0].id), accountAId);
  assert.equal(String(savedB[0].id), accountBId);
  assert.equal(String(savedGuest[0].id), guestId);
  assert.equal(savedUnassigned[0].id, undefined);
  assert.deepEqual(writes.map(write => write.key), [key('scope-a', 'measurements'), key('guest', 'measurements'), key('scope-b', 'measurements')], 'Migration writes are limited to the currently active owner namespace.');
}

async function verifyAppointments() {
  const appointment = { id: 'fictional-appointment-1', title: 'Review "questions" <one>', provider: 'Fictional & clinic', date: '2026-10-20', time: '09:15', location: 'Room <two>', notes: '</textarea><script>fictional-marker</script>', status: 'upcoming', opaqueMetadata: { retained: 'private opaque value' }, createdAt: 12345 };
  const earlierHistory = [{ id: 'old-appointment-event', type: 'appointment', appointmentId: appointment.id, date: '2026-10-01', title: 'Original appointment added', description: 'Original event' }, { id: 'other-note', type: 'medication', title: 'Unrelated note' }];
  const f = fixture({ appointments: [appointment], timeline: earlierHistory });
  f.context.renderAppointments();
  assert.ok(f.context.els.upcomingAppointments.innerHTML.includes(`data-edit-appointment="${appointment.id}"`), 'Rendered Edit identifies the existing appointment.');
  assert.doesNotMatch(f.context.els.upcomingAppointments.innerHTML, /data-modal="appointment"[^>]*>Edit details/, 'Rendered Edit must not invoke the add action.');
  await click(f.context, 'data-edit-appointment', appointment.id);
  assert.match(f.modal().title, /Edit/);
  const edit = prefilledForm(f.modal().html);
  assert.equal(edit.dataset.editAppointmentId, appointment.id);
  for (const name of ['title', 'provider', 'date', 'time', 'location']) assert.equal(edit.values[name], appointment[name], `Edit prefills ${name}.`);
  assert.equal(edit.values.note, appointment.notes, 'Legacy notes prefill the editable note.');
  for (const raw of [appointment.title, appointment.provider, appointment.location, appointment.notes]) assert.ok(f.modal().html.includes(escaped(raw)), 'Saved prefill is HTML escaped.');
  assert.doesNotMatch(f.modal().html, /<script>/, 'Saved note cannot escape its textarea.');
  const beforeCancel = clone(f.state);
  await click(f.context, 'data-close-modal');
  assert.deepEqual(clone(f.state), beforeCancel, 'Cancel leaves the saved appointment and history unchanged.');
  assert.equal(f.observed.saves.length, 0, 'Opening or cancelling an edit does not save.');
  assert.equal(f.observed.closes, 1);

  const editedValues = { title: 'Follow-up questions', provider: 'Fictional second clinic', date: '2026-11-02', time: '14:30', location: 'Room three', note: 'Updated questions' };
  submit(f.context, appointmentForm(editedValues, appointment.id));
  assert.equal(f.state.appointments.length, 1, 'Editing updates one record without adding a duplicate.');
  const updated = f.state.appointments[0];
  for (const [name, value] of Object.entries(editedValues)) assert.equal(updated[name], value, `Editing saves ${name}.`);
  assert.equal(updated.id, appointment.id);
  assert.equal(updated.status, appointment.status);
  assert.equal(updated.createdAt, appointment.createdAt);
  assert.deepEqual(updated.opaqueMetadata, appointment.opaqueMetadata, 'Editing retains unknown stored metadata.');
  assert.equal(updated.notes, editedValues.note, 'Existing legacy notes do not resurrect obsolete text.');
  assert.equal(f.state.timeline.length, earlierHistory.length + 1);
  assert.deepEqual(clone(f.state.timeline.slice(1)), earlierHistory, 'Earlier history events remain unchanged.');
  const event = f.state.timeline[0];
  assert.equal(event.title, `${editedValues.title} updated`, 'History distinguishes an update from a new appointment.');
  assert.equal(event.appointmentId, appointment.id, 'The update event links to the exact appointment.');
  assert.equal(event.date, new FixtureDate().toLocaleDateString('en-CA'), 'Update history records the local edit day, not the future visit day.');
  assert.ok(event.description.includes(editedValues.provider) && event.description.includes(editedValues.date));
  assert.equal(f.observed.saves.length, 1);
  assert.deepEqual(f.observed.saves[0].appointments, clone(f.state.appointments), 'The edited record reaches the persistence boundary.');
  assert.equal(f.observed.closes, 2);
  assert.equal(f.observed.routes.at(-1)[0], 'appointments');

  const beforeStale = clone(f.state), savesBeforeStale = f.observed.saves.length, closesBeforeStale = f.observed.closes;
  submit(f.context, appointmentForm(editedValues, 'missing-fictional-id'));
  assert.deepEqual(clone(f.state), beforeStale, 'A stale edit ID cannot create or change any record.');
  assert.equal(f.observed.saves.length, savesBeforeStale);
  assert.equal(f.observed.closes, closesBeforeStale, 'A rejected stale edit remains open.');
  assert.match(f.observed.toasts.at(-1), /no longer/i);
  const modalCount = f.observed.modals.length;
  await click(f.context, 'data-edit-appointment', 'missing-fictional-id');
  assert.equal(f.observed.modals.length, modalCount, 'A stale Edit button cannot silently open an add form.');

  for (const [name, value] of [['title', ' '], ['date', '2026-02-30'], ['time', '25:60']]) {
    const invalid = appointmentForm({ ...editedValues, [name]: value }, appointment.id);
    submit(f.context, invalid);
    assert.deepEqual(clone(f.state), beforeStale, `Invalid ${name} leaves saved records intact.`);
    assert.ok(invalid.elements[name].focused, `Invalid ${name} receives focus.`);
  }

  await click(f.context, 'data-modal', 'appointment');
  const add = prefilledForm(f.modal().html);
  assert.equal(add.dataset.editAppointmentId, '', 'Add opens without an edit identity.');
  assert.ok(Object.values(add.values).every(value => value === ''), 'Add starts with blank fields.');
  submit(f.context, appointmentForm({ ...editedValues, title: 'New fictional visit', provider: '', location: '', note: '' }));
  assert.equal(f.state.appointments.length, 2, 'Adding retains the existing appointment and creates one new record.');
  const added = f.state.appointments[1];
  assert.notEqual(added.id, appointment.id);
  assert.equal(added.status, 'upcoming');
  assert.equal(added.provider, 'Provider to confirm');
  assert.equal(added.location, 'Location to confirm');
  assert.equal(f.state.timeline[0].title, 'New fictional visit added');
  assert.equal(f.state.timeline[0].appointmentId, added.id);
  assert.equal(f.state.timeline[0].date, editedValues.date);
  assert.equal(f.observed.forbiddenCalls, 0);

  const past = fixture({ appointments: [{ ...appointment, status: 'past', note: '', notes: 'Old legacy note' }] });
  past.context.openAppointmentModal(past.state.appointments[0]);
  assert.equal(prefilledForm(past.modal().html).values.note, '', 'An explicit empty note takes precedence over legacy notes.');
  submit(past.context, appointmentForm(editedValues, appointment.id));
  assert.equal(past.state.appointments[0].status, 'past', 'Editing a past appointment preserves its status.');

  const sameTitle = { id: 'fictional-appointment-2', title: appointment.title, date: '2026-10-22', time: '10:00', status: 'upcoming' };
  const events = [
    { id: 'linked-one', type: 'appointment', appointmentId: appointment.id, title: 'First linked event' },
    { id: 'linked-two', type: 'appointment', appointmentId: sameTitle.id, title: 'Second linked event' },
    { id: 'ambiguous-legacy', type: 'appointment', title: `${appointment.title} added` },
    { id: 'unrelated-type', type: 'medication', appointmentId: appointment.id, title: 'Unrelated event' }
  ];
  const deletion = fixture({ appointments: [appointment, sameTitle], timeline: events });
  deletion.observed.confirm = false;
  await click(deletion.context, 'data-delete-appointment', appointment.id);
  assert.deepEqual(clone(deletion.state.appointments), [appointment, sameTitle], 'Cancelled deletion retains both appointments.');
  assert.deepEqual(clone(deletion.state.timeline), events);
  deletion.observed.confirm = true;
  await click(deletion.context, 'data-delete-appointment', appointment.id);
  assert.deepEqual(clone(deletion.state.appointments), [sameTitle], 'Delete removes only the chosen appointment.');
  assert.deepEqual(clone(deletion.state.timeline), events.slice(1), 'Delete retains other links, ambiguous legacy events and unrelated event types.');
  assert.equal(deletion.observed.saves.length, 1);
  assert.equal(deletion.observed.forbiddenCalls, 0);
}

async function verifyLegacyNumericIDActions() {
  const symptom = { id: 17, type: 'symptom', name: 'Fictional numeric-ID symptom', date: '2026-10-13' };
  const firstAppointment = { id: 21, title: 'First fictional appointment', date: '2026-10-18', time: '08:00', status: 'upcoming' };
  const selectedAppointment = { id: 22, title: 'Selected fictional appointment', date: '2026-10-20', time: '09:00', status: 'upcoming' };
  const linkedAppointmentEvent = { id: 'numeric-appointment-event', type: 'appointment', appointmentId: 22, title: 'Fictional appointment event' };
  const f = fixture({ timeline: [symptom, linkedAppointmentEvent], appointments: [firstAppointment, selectedAppointment] });
  const openedSymptoms = [], preparedAppointments = [], symptomPrompts = [];
  f.context.openSymptomModal = entry => openedSymptoms.push(entry);
  f.context.prepareAppointment = appointment => preparedAppointments.push(appointment);
  f.context.fillChat = prompt => symptomPrompts.push(prompt);
  f.context.clearMedicationSafetyResults = () => {};

  await click(f.context, 'data-edit-symptom', '17');
  assert.equal(openedSymptoms[0]?.id, 17, 'A stringified symptom button ID finds the stored numeric ID for editing.');
  await click(f.context, 'data-prepare-symptom', '17');
  assert.match(symptomPrompts[0] || '', /Fictional numeric-ID symptom/, 'A stringified symptom button ID prepares the chosen numeric-ID diary entry.');
  await click(f.context, 'data-delete-symptom', '17');
  assert.deepEqual(clone(f.state.timeline), [linkedAppointmentEvent], 'Deleting a numeric-ID symptom removes only that selected entry.');

  f.context.renderAppointments();
  assert.ok(f.context.els.upcomingAppointments.innerHTML.includes('data-prepare-appointment="22"'), 'The selected numeric-ID appointment renders a prepare action.');
  await click(f.context, 'data-prepare-appointment', '22');
  assert.equal(preparedAppointments.at(-1)?.title, selectedAppointment.title, 'Prepare targets the chosen numeric-ID appointment, not an earlier one.');
  const preparedCount = preparedAppointments.length;
  await click(f.context, 'data-prepare-appointment', 'missing-fictional-appointment');
  assert.equal(preparedAppointments.length, preparedCount, 'A stale prepare action does not fall back to a different upcoming appointment.');

  await click(f.context, 'data-delete-appointment', '22');
  assert.deepEqual(clone(f.state.appointments), [firstAppointment], 'A stringified appointment button ID deletes only the selected numeric-ID record.');
  assert.deepEqual(clone(f.state.timeline), [], 'Deleting a numeric-ID appointment removes only its linked event.');
  assert.equal(f.observed.forbiddenCalls, 0);
}

async function verifyMedicationSummary() {
  const f = fixture({
    profile: {
      conditions: "Private unrelated condition",
      allergyEntries: [{ substance: "Fictional cream", reaction: "Uncertain <itch>", certainty: "suspected" }]
    },
    medications: [{ id: "a", name: "Fictional medicine", dose: "10 mg" }],
    timeline: [
      { id: "note", type: "medication", source: "medication-observation", date: "2026-10-13", title: "Fictional medicine", description: "An observation" },
      { id: "other", type: "symptom", name: "Private unrelated symptom" }
    ]
  });
  f.context.openCareSummary();
  const form = f.brief();
  assert.equal(f.observed.reviewFocus, 1);
  assert.equal(form.choices.length, 3);
  assert.ok(form.choices.every(choice => !choice.querySelector("input").checked));
  form.choices[1].querySelector("input").checked = true;
  form.values.questions = "A question for my pharmacist";
  submit(f.context, form);
  const review = f.modal().html;
  assert.match(review, /Fictional cream · Uncertain &lt;itch&gt; · Possible reaction/);
  assert.match(review, /A question for my pharmacist/);
  assert.doesNotMatch(review, /Private unrelated|Fictional medicine|An observation/);
  assert.equal(f.observed.reviewFocus, 2);
  assert.equal(f.observed.saves.length, 0);
  await click(f.context, "data-edit-care-summary");
  assert.equal(f.observed.returnedForm, form);
  assert.equal(form.querySelector('[name="questions"]').focused, true);
  assert.equal(form.choices[1].querySelector("input").checked, true);
  f.observed.printRoot = { remove: () => f.observed.printRemoved++ };
  f.context.discardPreparationDrafts(true);
  assert.equal(vm.runInContext("careSummaryDraft", f.context), null);
  assert.equal(f.observed.printRemoved, 1);
  assert.equal(f.observed.closes, 1);
  assert.equal(f.observed.forbiddenCalls, 0);
}

async function verifyAppointmentRequestDraft() {
  const f = fixture({ profile: { name: 'Fictional person' }, appointments: [{ id: 'fictional-visit', title: 'Existing fictional visit' }] });
  const before = clone(f.state);
  f.context.openAppointmentRequest();
  assert.equal(f.observed.reviewFocus, 1, 'Opening the request focuses its current dialog title.');
  assert.match(f.modal().html, /does not send this draft, contact a clinic or book an appointment/i);
  assert.match(f.modal().html, /data-appointment-request-form/);
  const empty = appointmentRequestForm({ reason: '  ' });
  submit(f.context, empty);
  assert.ok(empty.elements.reason.focused, 'A blank reason returns focus to its field.');
  assert.match(f.observed.toasts.at(-1), /reason/i);
  assert.deepEqual(clone(f.state), before, 'Opening and validating a request changes no saved records.');
  const values = { clinic: 'Fictional clinic <script>', reason: 'Discuss my fictional concern & question', preferred: 'Tuesday afternoon', questions: 'What should I prepare?\nNo real patient data.' };
  const form = appointmentRequestForm(values);
  submit(f.context, form);
  assert.match(f.modal().html, /No appointment has been requested or booked/);
  assert.equal(f.observed.reviewFocus, 2, 'Request review moves focus to the updated dialog heading.');
  assert.ok(f.modal().html.includes(escaped(values.clinic)) && !f.modal().html.includes('<script>'), 'Review escapes clinic supplied text.');
  const copied = [];
  f.context.navigator = { clipboard: { writeText: async text => { copied.push(text); } } };
  await click(f.context, 'data-copy-appointment-request');
  assert.equal(copied.length, 1, 'Copy runs only after the explicit button action.');
  assert.ok(copied[0].includes(values.reason) && copied[0].includes('No appointment is booked.'));
  assert.ok(!copied[0].includes('Fictional person') && !copied[0].includes('Existing fictional visit'), 'Unselected saved details are excluded.');
  await click(f.context, 'data-edit-appointment-request');
  assert.equal(f.observed.returnedForm, form, 'Back to edit restores the draft form without saving it.');
  assert.equal(form.elements.reason.focused, true, 'Back to edit returns keyboard focus to the request reason.');
  f.context.discardPreparationDrafts(true);
  assert.equal(vm.runInContext('appointmentRequestDraft', f.context), null, 'Cancel clears the unsent draft from memory.');
  f.context.openAppointmentRequest();
  assert.ok(!f.modal().html.includes(values.reason), 'Opening a later request starts blank after cancel.');
  assert.deepEqual(clone(f.state), before);
  assert.equal(f.observed.saves.length, 0);
  assert.equal(f.observed.forbiddenCalls, 0, 'Request preparation has no network or browser storage calls.');
}

function verifyPreparationOwnerTransition() {
  const observed = { closed: 0, rendered: 0, printRemoved: 0, printClassRemoved: 0 };
  const script = [
    'let careSummaryDraft = { html: "fictional owner A brief" };',
    'let appointmentRequestDraft = { text: "fictional owner A request" };',
    'let preparationReturnFocus = true;',
    'let authUser = { email: "owner-a@example.invalid" };',
    'let medicationAccountDataReady = true; let medicationLoginId = "";',
    between('  function discardPreparationDrafts(', '  function focusPreparationTitle('),
    between('  function renderAccountSession(', '  function renderEntitlementStatus('),
    'renderAccountSession(null); ({ careSummaryDraft, appointmentRequestDraft, preparationReturnFocus });'
  ].join('\n');
  const context = {
    observed, els: { modalBody: { innerHTML: 'fictional owner A hidden modal content' } }, document: { querySelectorAll: () => [], body: { dataset: {}, classList: { remove: () => observed.printClassRemoved++ } } },
    $: selector => selector === '#care-summary-print' ? { remove: () => observed.printRemoved++ } : null,
    currentHealthOwnerReady: () => false, renderTodayPersonalization(ready) { assert.equal(ready, false, 'Personalization remains unavailable during owner transition.'); },
    activateHealthDataOwner: () => true, closeModal: () => observed.closed++, renderAll: () => observed.rendered++, renderAuthStatus() {},
    medicationScanController: null, closeMedicationScanner() {},
    clearChat() {}, refreshMedicationCheckContext: () => Promise.resolve(), renderEntitlementStatus() {}, applyBrandTheme() {}, renderStorageStatus() {}, setAccountSyncState() {},
    setSyncStatus() {}, deviceStorageStatus: () => 'Session only', setAvatar() {}, loadCloudState() {},
    Date: FixtureDate
  };
  const result = vm.runInNewContext(script, context, { timeout: 1000, filename: 'health-hub-preparation-owner-transition.js' });
  assert.equal(result.careSummaryDraft, null, 'Switching away from an account clears its selected brief.');
  assert.equal(result.appointmentRequestDraft, null, 'Switching away from an account clears its unsent request.');
  assert.equal(result.preparationReturnFocus, false, 'Account switching drops any focus return to a prior owner.');
  assert.equal(context.els.modalBody.innerHTML, '', 'Account switching removes hidden modal content from the previous owner.');
  assert.deepEqual(observed, { closed: 1, rendered: 1, printRemoved: 1, printClassRemoved: 1 }, 'Account transition closes the modal and removes the temporary print copy before rendering the next owner.');
}

function verifyPreparationCloseFocus() {
  const observed = { focused: 0, printClassRemoved: 0, onClose: null };
  const heading = { closest: () => null, setAttribute() {}, focus: () => observed.focused++ };
  const context = vm.createContext({
    observed,
    els: { modal: { open: false, addEventListener: (_type, listener) => { observed.onClose = listener; } }, modalBody: { innerHTML: 'fictional reviewed brief' } },
    document: { body: { classList: { remove: () => observed.printClassRemoved++ } } },
    $: selector => selector === '#visit-prep-title' ? heading : null,
    requestAnimationFrame: callback => callback(), closeModal() {}, focusCurrentViewHeading() {}
  });
  vm.runInContext([
    'let careSummaryDraft = { html: "fictional reviewed brief" };',
    'let appointmentRequestDraft = null; let preparationReturnFocus = true; let modalReturnFocus = null;',
    between('  function discardPreparationDrafts(', '  function focusPreparationTitle('),
    between("  els.modal.addEventListener('close',", "  els.medicationScannerModal?.addEventListener('click',")
  ].join('\n'), context, { timeout: 1000, filename: 'health-hub-preparation-close-focus.js' });
  assert.equal(typeof observed.onClose, 'function', 'The production modal close handler is registered.');
  observed.onClose();
  const result = vm.runInContext('({ careSummaryDraft, appointmentRequestDraft, preparationReturnFocus })', context);
  assert.equal(result.careSummaryDraft, null, 'Closing removes the reviewed brief from memory.');
  assert.equal(context.els.modalBody.innerHTML, '', 'Closing removes private review text from the hidden dialog.');
  assert.equal(result.preparationReturnFocus, false, 'The focus fallback does not persist beyond the close.');
  assert.equal(observed.focused, 1, 'Closing after navigation focuses the visible Visit prep heading.');
}

async function verifyMedicineHistoryDeletion() {
  const legacy = { id: 'legacy-medicine-history', type: 'medication', date: '2026-10-10', title: 'Fictional new medicine added', description: 'Legacy saved-list event with unknown provenance' };
  const unrelated = { id: 'other-medicine-change', source: 'medication-list-change', medicationId: 'other-medicine', type: 'medication', date: '2026-10-12', title: 'Other medicine added', description: 'Other saved-list event' };
  const f = fixture({ medications: [{ id: 'other-medicine', name: 'Other medicine', dose: '2 mg' }], timeline: [legacy, unrelated] });
  const medication = appointmentForm({ name: 'Fictional new medicine', dose: '10 mg', frequency: 'Once daily', startDate: '2020-01-01' });
  medication.dataset.modalForm = 'medication';
  submit(f.context, medication);
  const saved = f.state.medications.find(item => item.name === 'Fictional new medicine');
  assert.ok(saved, 'The actual submit handler saves the fictional medicine to the current list.');
  const generated = f.state.timeline[0];
  assert.equal(generated.source, 'medication-list-change', 'Automatically saved list changes have explicit provenance.');
  assert.equal(generated.medicationId, saved.id, 'The generated event links to its medicine by ID.');
  const localDay = new FixtureDate();
  assert.equal(generated.date, `${localDay.getFullYear()}-${String(localDay.getMonth() + 1).padStart(2, '0')}-${String(localDay.getDate()).padStart(2, '0')}`, 'The change event records the local day it was saved, not a historical medicine start date.');

  const note = appointmentForm({ type: 'medication', date: '2026-10-11', title: 'My own medicine note', description: 'A separate note I wrote' });
  note.dataset.modalForm = 'timeline';
  submit(f.context, note);
  const authored = f.state.timeline[0];
  assert.equal(authored.source, 'user', 'A manually written history entry remains distinguishable from generated list changes.');
  const synced = await healthStateApiRoundTrip(serializeHealthState(f.state));
  assert.ok(synced.timeline.some(item => item.source === 'medication-list-change' && item.medicationId === saved.id), 'The linked generated event survives the actual browser serializer and account API roundtrip.');
  assert.ok(synced.timeline.some(item => item.source === 'user' && item.title === authored.title), 'User-authored provenance survives the same account roundtrip.');
  f.context.renderTimeline();
  assert.match(f.context.els.timelineList.innerHTML, /History only[^<]*Not your current medicine list/, 'Every medicine timeline entry is visibly historical.');
  assert.match(f.context.els.timelineList.innerHTML, /Your note[^<]*History only/, 'A user-authored entry is labelled as the user\'s note.');
  assert.match(f.context.els.timelineList.innerHTML, /Older entry[^<]*origin unconfirmed/, 'An unlinked legacy entry does not falsely claim a known source.');
  assert.match(f.context.els.timelineList.innerHTML, /data-delete-medication-history="\d+"/, 'Medicine history has a separate explicit delete control.');
  f.context.renderMedicationHistory();
  assert.match(f.context.els.medicationHistory.innerHTML, /Saved-list change[^<]*History only/, 'The medicine archive distinguishes automatic saved-list changes.');
  f.context.openCareSummary();
  assert.match(f.modal().html, /Medication observations/, 'Visit Prep distinguishes past medicine events from the current list.');
  assert.doesNotMatch(f.modal().html, /Legacy saved-list event with unknown provenance/, 'Unconfirmed historical origin stays outside the medication summary.');

  f.observed.confirm = false;
  await click(f.context, 'data-delete-medication', saved.id);
  assert.ok(f.state.medications.some(item => item.id === saved.id), 'Cancelling the confirmation keeps the saved medicine.');
  f.observed.confirm = true;
  await click(f.context, 'data-delete-medication', saved.id);
  assert.ok(!f.state.medications.some(item => item.id === saved.id), 'Single-medicine deletion removes only that current medicine.');
  assert.ok(!f.state.timeline.includes(generated), 'Its linked automatic list-change event is removed.');
  assert.ok(f.state.timeline.includes(authored), 'A user-authored medicine note remains intact.');
  assert.ok(f.state.timeline.some(item => item.id === legacy.id), 'An old unlinked event is preserved because its provenance is unknown.');
  assert.ok(f.state.timeline.some(item => item.id === unrelated.id), 'Another medicine\'s generated history remains intact.');
  assert.match(f.observed.confirmations.at(-1), /Notes you added to History will remain/, 'The deletion confirmation explains the different data effects.');
  f.context.openCareSummary();
  assert.doesNotMatch(f.modal().html, /10 mg/, 'A deleted current medicine and its linked generated event cannot reappear in Visit Prep.');
  assert.doesNotMatch(f.modal().html, /Legacy saved-list event with unknown provenance/, 'Unlinked historical events stay available in legacy records.');
  assert.match(f.modal().html, /Other medicine/, 'The unrelated current medicine remains available.');

  const legacyIndex = f.state.timeline.findIndex(item => item.id === legacy.id);
  await click(f.context, 'data-delete-medication-history', String(legacyIndex));
  assert.ok(!f.state.timeline.some(item => item.id === legacy.id), 'The user can explicitly remove an unlinked legacy medicine event.');
  assert.ok(f.state.timeline.includes(authored), 'Removing one history event does not erase a separate user note.');
  assert.equal(f.state.medications.length, 1, 'Deleting a history event does not change the current medicine list.');
  assert.equal(f.observed.forbiddenCalls, 0);

  const numeric = fixture({ medications: [{ id: 42, name: 'Legacy numeric medicine', dose: '1 mg' }], timeline: [
    { id: 'linked-numeric-event', source: 'medication-list-change', medicationId: 42, type: 'medication', title: 'Legacy numeric medicine added' }
  ] });
  await click(numeric.context, 'data-delete-medication', '42');
  assert.equal(numeric.state.medications.length, 0, 'An older numeric medicine ID can still be deleted through the string-valued browser control.');
  assert.equal(numeric.state.timeline.length, 0, 'Its linked generated event is removed using the same normalized ID.');
}

(async () => {
  verifyAppointmentDayRefresh();
  await verifyAppointmentDateGroups();
  await verifyMeasurementHistory();
  verifyMeasurementOwnerScopedMigration();
  await verifyAppointments();
  await verifyLegacyNumericIDActions();
  await verifyMedicationSummary();
  await verifyAppointmentRequestDraft();
  verifyPreparationOwnerTransition();
  verifyPreparationCloseFocus();
  await verifyMedicineHistoryDeletion();
  console.log('Record preparation passed: appointment and measurement flows; owner-scoped measurement IDs; per-entry medication summary selection, review/back focus, hidden-dialog cleanup and owner-switch isolation; medicine history provenance and deletion; unsent appointment request drafts; and browser serializer/API state roundtrip. Fictional data only; no browser, real storage or network.');
})().catch(error => { console.error(error); process.exitCode = 1; });

