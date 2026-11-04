(() => {
  'use strict';

  const strengthUnit = '(?:mcg|micrograms?|mg|g|kg|ml|millilit(?:er|re)s?|iu|units?|%)';
  const strengthComponent = `\\d+(?:[.,]\\d+)?\\s*${strengthUnit}`;
  const strengthForm = '(?:tab(?:let)?s?|cap(?:sule)?s?|suppos(?:itory|itories)?|injection|injectable|inj|oral|solution|suspension|liquid|patch(?:es)?|spray|drops?|cream|ointment|gel|inhaler|actuation|vial|ampoule|sachet|modified-release|extended-release|immediate-release|dispersible|enteric-coated)';
  const productStrengthPattern = new RegExp(`^(?:${strengthForm}\\s+)?${strengthComponent}(?:(?:\\s*(?:/|per|\\+)\\s*${strengthComponent})|(?:\\s+per\\s+${strengthForm}))*(?:\\s+${strengthForm})*$`, 'i');
  function isPlausibleProductStrength(value) {
    const text = String(value || '').replace(/\s+/g, ' ').trim();
    return Boolean(text) && text.length <= 80 && productStrengthPattern.test(text);
  }
  function medicationCardSummary(medication) {
    const fullName = String(medication?.name || 'Unnamed medicine').trim();
    const nameWithSeparators = fullName.replace(new RegExp(String.fromCharCode(8212), 'g'), '|').replace(new RegExp(String.fromCharCode(8211), 'g'), '|');
    const parts = nameWithSeparators.split(/\s+\|\s+|\s+-\s+/).map(value => value.trim()).filter(Boolean);
    const catalogue = medication?.catalogueMatch?.productName === fullName ? medication.catalogueMatch : null;
    const title = String(catalogue?.brand || (parts.length > 1 && parts[0].length <= 60 ? parts[0] : fullName)).trim();
    const catalogueText = catalogue ? [catalogue.chemical, catalogue.formulation].map(value => String(value || '').trim()).filter(Boolean).join(' / ') : '';
    const subtitle = catalogueText
      ? 'Pharmac listing: ' + catalogueText + ' (check against package)'
      : parts.length > 1 && title !== fullName ? 'Saved product text: ' + parts.slice(1).join(' / ') + ' (not verified)' : '';
    return { fullName, title: title || fullName, subtitle };
  }
  function medicationStrengthPresentation(medication) {
    const raw = String(medication?.dose || '').replace(/\s+/g, ' ').trim();
    if (!raw) return { label: 'Strength not recorded', unverified: false, raw: '' };
    if (!isPlausibleProductStrength(raw)) return { label: 'Strength text needs review', unverified: true, raw };
    return { label: 'Strength entered: ' + raw, unverified: false, raw };
  }
  function medicationPairCoverageBadge(medication) {
    const view = medicationCheckController.snapshot();
    if (view.status !== 'complete') return '';
    const key = medicationTextKey(medication?.name);
    if (!key) return '';
    const pairs = (Array.isArray(view.result?.alerts) ? view.result.alerts : [])
      .filter(alert => alert?.type === 'interaction-coverage')
      .map(alert => {
        const match = String(alert.message || '').match(/^(.*?) has no matching pairwise rule/i);
        const names = match?.[1].split(/\s+\+\s+/);
        return names?.length === 2 ? { left: names[0], right: names[1] } : null;
      }).filter(Boolean);
    const matches = pairs.filter(pair => medicationTextKey(pair.left) === key || medicationTextKey(pair.right) === key);
    if (!matches.length) return '';
    const label = matches.map(pair => `${pair.left} + ${pair.right}`).join('; ');
    return `<span class="medication-pair-coverage-badge" role="note" aria-label="${escapeHTML(label)} was not checked by the retained rules"><span aria-hidden="true">?</span> Pair not checked</span>`;
  }
  const $ = (selector, scope = document) => scope.querySelector(selector);
  const $$ = (selector, scope = document) => [...scope.querySelectorAll(selector)];
  const viewNames = ['health', 'medications', 'diary', 'visit-prep', 'profile', 'add', 'alerts'];
  const viewLabels = { today: 'Today', health: 'My Health', medications: 'Medication', scan: 'Scan medication', diary: 'Diary & Appointments', 'visit-prep': 'Visit Prep', profile: 'Profile', add: 'Add Health Detail', alerts: 'Alerts' };
  const hubPanels = { medications: ['medications'], health: ['details', 'documents', 'results', 'timeline', 'ask'], diary: ['symptoms', 'appointments'], 'visit-prep': [], profile: [], add: ['quick-add'], alerts: [] };
  const legacyHubRoutes = { today: ['health', 'details'], medications: ['medications', 'medications'], scan: ['medications', 'medications'], visit: ['visit-prep', ''], ask: ['health', 'ask'], symptoms: ['diary', 'symptoms'], appointments: ['diary', 'appointments'], results: ['health', 'results'], timeline: ['health', 'timeline'], documents: ['health', 'documents'], medicines: ['medications', 'medications'], prescriptions: ['medications', 'medications'], memory: ['profile', ''], summary: ['visit-prep', ''], privacy: ['profile', ''] };
  function resolveHubRoute(name, requestedPanel = '') {
    if (name === 'health' && requestedPanel === 'medications') name = 'medications';
    const legacy = legacyHubRoutes[name];
    const view = legacy ? legacy[0] : viewNames.includes(name) ? name : 'health';
    const preferred = requestedPanel || (legacy ? legacy[1] : '');
    return { view, panel: hubPanels[view].includes(preferred) ? preferred : (hubPanels[view][0] || '') };
  }
  const storagePrefix = 'doctorai-health-hub-';
  const accountScopedStorageKeys = new Set(['medications', 'appointments', 'providers', 'timeline', 'documents', 'measurements', 'tasks', 'profile', 'memory-enabled', 'memory-details', 'updated-at', 'medication-check']);
  // "guest" is a verified signed-out workspace. An empty scope means account
  // ownership is not confirmed or a safe account namespace could not be derived.
  let localHealthAccountScope = '';
  const sessionHealthStateCache = new Map();
  let activeHealthDataOwner = 'pending';
  let healthOwnerRevision = 0;
  const storageConsentKey = storagePrefix + 'device-storage-consent';
  let deviceStorageChoice = '';
  let localStorageAllowed = false;
  let localStorageWriteFailed = false;
  let localStorageRemovalFailed = false;
  try { deviceStorageChoice = localStorage.getItem(storageConsentKey) || ''; localStorageAllowed = deviceStorageChoice === 'yes'; localStorageRemovalFailed = deviceStorageChoice === 'session-cleanup-incomplete'; } catch {}

  const localStorageKey = key => {
    if (!accountScopedStorageKeys.has(key)) return storagePrefix + key;
    if (localHealthAccountScope === 'guest') return `${storagePrefix}guest-${key}`;
    if (!localHealthAccountScope) return '';
    return `${storagePrefix}account-${localHealthAccountScope}-${key}`;
  };
  const hasUnassignedLegacyHealthData = () => {
    const hasValue = value => {
      if (value === null || value === undefined || value === false) return false;
      if (typeof value === 'string') return value.trim().length > 0;
      if (typeof value === 'number') return value !== 0 && Number.isFinite(value);
      if (Array.isArray(value)) return value.some(hasValue);
      if (typeof value === 'object') return Object.values(value).some(hasValue);
      return Boolean(value);
    };
    try {
      return [...accountScopedStorageKeys].some(key => {
        if (key === 'memory-enabled' || key === 'updated-at') return false;
        const raw = localStorage.getItem(storagePrefix + key);
        if (raw === null) return false;
        try { return hasValue(JSON.parse(raw)); }
        catch { return raw.trim().length > 0; }
      });
    } catch { return false; }
  };
  const deviceHealthStorageKeys = () => {
    const keys = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (typeof key !== 'string' || !key.startsWith(storagePrefix)) continue;
      const suffix = key.slice(storagePrefix.length);
      const accountSuffix = /^account-[a-f0-9]{64}-(.+)$/.exec(suffix)?.[1];
      const guestSuffix = /^guest-(.+)$/.exec(suffix)?.[1];
      if (accountScopedStorageKeys.has(suffix) || (accountSuffix && accountScopedStorageKeys.has(accountSuffix)) || (guestSuffix && accountScopedStorageKeys.has(guestSuffix))) keys.push(key);
    }
    return keys;
  };
  const removeDeviceHealthData = keys => {
    try {
      const healthKeys = keys || deviceHealthStorageKeys();
      healthKeys.forEach(key => localStorage.removeItem(key));
      return healthKeys.every(key => localStorage.getItem(key) === null);
    } catch { return false; }
  };
  const read = (key, fallback) => {
    if (deviceStorageChoice === 'session' || deviceStorageChoice === 'session-cleanup-incomplete') return fallback;
    try {
      const storageKey = localStorageKey(key);
      if (!storageKey) return fallback;
      const value = localStorage.getItem(storageKey);
      return value ? JSON.parse(value) : fallback;
    } catch { return fallback; }
  };
  const write = (key, value) => {
    if (!localStorageAllowed) return;
    try {
      const storageKey = localStorageKey(key);
      if (storageKey) {
        localStorage.setItem(storageKey, JSON.stringify(value));
        if (localStorageWriteFailed) { localStorageWriteFailed = false; renderStorageStatus(); }
      }
    } catch {
      if (!localStorageWriteFailed) { localStorageWriteFailed = true; renderStorageStatus(); }
    }
  };
  const clone = value => JSON.parse(JSON.stringify(value));
  const emptyProfile = { name: '', bloodType: '', allergies: '', conditions: '', notes: '' };
  const profileShortcutDefinitions = [
    { id: 'ask', label: 'Ask DoctorAI', description: 'Prepare a care conversation', iconName: 'ask', tone: 'cyan', view: 'ask' },
    { id: 'symptoms', label: 'Symptom log', description: 'Notice patterns over time', iconName: 'symptoms', tone: 'blue', view: 'symptoms' },
    { id: 'medications', label: 'Medication', description: 'Keep your routine together', iconName: 'medications', tone: 'cyan', view: 'medications' },
    { id: 'appointments', label: 'Appointments', description: 'Prepare for your next visit', iconName: 'appointments', tone: 'violet', view: 'appointments' },
    { id: 'results', label: 'Measurements', description: 'See your personal trends', iconName: 'results', tone: 'coral', view: 'results' },
    { id: 'documents', label: 'Documents', description: 'Keep chosen files close', iconName: 'documents', tone: 'mint', view: 'documents' },
    { id: 'health', label: 'Health details', description: 'Review what you have saved', iconName: 'health', tone: 'blue', view: 'health' },
    { id: 'privacy', label: 'Privacy controls', description: 'Storage, access and deletion', iconName: 'privacy', tone: 'purple', action: 'privacy' }
  ];
  const profileShortcutDefinition = id => profileShortcutDefinitions.find(item => item.id === id);
  const defaultProfileShortcutIds = ['ask', 'symptoms', 'medications', 'appointments', 'results', 'documents'];
  const normaliseProfileShortcuts = value => {
    const source = Array.isArray(value) ? value : defaultProfileShortcutIds;
    const clean = [];
    source.forEach(id => {
      const valueId = String(id || '').trim();
      if (profileShortcutDefinition(valueId) && !clean.includes(valueId)) clean.push(valueId);
    });
    return Array.isArray(value) ? clean.slice(0, 8) : [...defaultProfileShortcutIds];
  };
  let profileShortcuts = normaliseProfileShortcuts(read('profile-shortcuts', defaultProfileShortcutIds));
  const storedProfile = read('profile', emptyProfile);
  const profileIsDemoIdentity = /^emma\s+morgan$/i.test(String(storedProfile?.name || '').trim());
  const initialProfile = profileIsDemoIdentity ? clone(emptyProfile) : { ...emptyProfile, ...(storedProfile || {}) };
  function clearMedicationSafetyResults() {
    const localResult = $('[data-local-medication-db-result]');
    if (typeof medicationCheckController !== 'undefined') refreshMedicationCheckContext().catch(() => {});
    else if (localResult) localResult.replaceChildren();
  }

  let measurementIdSequence = 0;
  function ensureMeasurementIds(records) {
    if (!Array.isArray(records)) return false;
    const reserved = new Set(records.filter(record => record && typeof record === 'object' && record.id !== null && record.id !== undefined && String(record.id).trim()).map(record => String(record.id)));
    const seen = new Set();
    let changed = false;
    records.forEach(record => {
      if (!record || typeof record !== 'object' || Array.isArray(record)) return;
      const currentId = record.id === null || record.id === undefined ? '' : String(record.id).trim();
      if (currentId && !seen.has(currentId)) { seen.add(currentId); return; }
      let id = '';
      do {
        measurementIdSequence += 1;
        id = 'measurement-' + Date.now() + '-' + measurementIdSequence + '-' + Math.random().toString(36).slice(2, 8);
      } while (reserved.has(id) || seen.has(id));
      record.id = id;
      seen.add(id);
      reserved.add(id);
      changed = true;
    });
    return changed;
  }

  const state = {
    medications: read('medications', []),
    appointments: read('appointments', []),
    providers: read('providers', []),
    timeline: read('timeline', []),
    documents: read('documents', []),
    measurements: read('measurements', []),
    tasks: read('tasks', []),
    profile: initialProfile,
    memoryEnabled: read('memory-enabled', false),
    memoryDetails: read('memory-details', [])
  };
  function currentMedicationRecords() { return window.DoctorAIMedicationRecords.currentMedicines(state.medications); }
  function createMeasurementId() {
    const used = new Set(state.measurements.filter(record => record && record.id !== null && record.id !== undefined).map(record => String(record.id)));
    let id = '';
    do {
      measurementIdSequence += 1;
      id = 'measurement-' + Date.now() + '-' + measurementIdSequence + '-' + Math.random().toString(36).slice(2, 8);
    } while (used.has(id));
    return id;
  }
  function createMeasurementTimelineId(measurementId) {
    const base = 'timeline-measurement-' + String(measurementId);
    let id = base;
    let suffix = 1;
    while (state.timeline.some(entry => String(entry?.id ?? '') === id)) id = base + '-' + suffix++;
    return id;
  }

  function healthStateSnapshot() {
    return {
      medications: clone(state.medications), appointments: clone(state.appointments), providers: clone(state.providers),
      timeline: clone(state.timeline), documents: clone(state.documents), measurements: clone(state.measurements),
      tasks: clone(state.tasks), profile: clone(state.profile), memoryEnabled: Boolean(state.memoryEnabled),
      memoryDetails: clone(state.memoryDetails), updatedAt: Number(localStateUpdatedAt) || 0
    };
  }
  function restoreHealthStateSnapshot(value) {
    state.medications = Array.isArray(value?.medications) ? clone(value.medications) : [];
    state.appointments = Array.isArray(value?.appointments) ? clone(value.appointments) : [];
    state.providers = Array.isArray(value?.providers) ? clone(value.providers) : [];
    state.timeline = Array.isArray(value?.timeline) ? clone(value.timeline) : [];
    state.documents = Array.isArray(value?.documents) ? clone(value.documents) : [];
    state.measurements = Array.isArray(value?.measurements) ? clone(value.measurements) : [];
    if (ensureMeasurementIds(state.measurements)) write('measurements', state.measurements);
    state.tasks = Array.isArray(value?.tasks) ? clone(value.tasks) : [];
    state.profile = { ...emptyProfile, ...(value?.profile || {}) };
    state.memoryEnabled = Boolean(value?.memoryEnabled);
    state.memoryDetails = Array.isArray(value?.memoryDetails) ? clone(value.memoryDetails) : [];
    localStateUpdatedAt = Number(value?.updatedAt) || 0;
  }
  function loadHealthStateFromDevice() {
    const storedProfile = read('profile', emptyProfile);
    const isDemoProfile = /^emma\s+morgan$/i.test(String(storedProfile?.name || '').trim());
    restoreHealthStateSnapshot({
      medications: read('medications', []), appointments: read('appointments', []), providers: read('providers', []),
      timeline: read('timeline', []), documents: read('documents', []), measurements: read('measurements', []),
      tasks: read('tasks', []), profile: isDemoProfile ? emptyProfile : storedProfile,
      memoryEnabled: read('memory-enabled', false), memoryDetails: read('memory-details', []),
      updatedAt: read('updated-at', 0)
    });
  }
  function activateHealthDataOwner(user, storageScope = '', allowGuest = false) {
    const email = String(user?.email || '').trim().toLowerCase();
    const nextOwner = email ? `account:${email}` : allowGuest ? 'guest' : 'unverified';
    const nextStorageScope = email ? String(storageScope || '') : allowGuest ? 'guest' : '';
    if (nextOwner === activeHealthDataOwner && nextStorageScope === localHealthAccountScope) return false;

    // Keep the outgoing view in memory for this page session. Persisted account
    // data is separately namespaced; the legacy anonymous record is never
    // copied into an account namespace.
    sessionHealthStateCache.set(activeHealthDataOwner, healthStateSnapshot());
    window.clearTimeout(cloudSyncTimer);
    cloudSyncDirty = false;
    cloudSyncRevision += 1;
    cloudSyncEnabled = true;
    activeHealthDataOwner = nextOwner;
    localHealthAccountScope = nextStorageScope;
    healthOwnerRevision++;

    const cached = sessionHealthStateCache.get(nextOwner);
    if (cached) restoreHealthStateSnapshot(cached);
    else if (nextOwner === 'unverified') restoreHealthStateSnapshot({});
    else loadHealthStateFromDevice();
    clearMedicationSafetyResults();
    return true;
  }

  const els = {
    views: $$('[data-view-panel]'),
    nav: $$('.nav-item'),
    categories: $$('.category-tab'),
    date: $('#today-date'),
    todayGreeting: $('#today-greeting'),
    dailyInsight: $('#daily-insight-copy'),
    medicationToday: $('#today-medication-list'),
    medicationLibrary: $('#medication-library'),
    medOverview: $('#med-overview-value'),
    medicationsCount: $('#medications-count'),
    nextAppointmentValue: $('#next-appointment-value'),
    nextAppointmentMeta: $('#next-appointment-meta'),
    refillOverviewValue: $('#refill-overview-value'),
    refillOverviewMeta: $('#refill-overview-meta'),
    memoryOverviewMeta: $('#memory-overview-meta'),
    todayAppointmentPreview: $('#today-appointment-preview'),
    todayBpValue: $('#today-bp-value'),
    todayBpStatus: $('#today-bp-status'),
    todayBpUpdated: $('#today-bp-updated'),
    todayMiniChart: $('#today-mini-chart'),
    todayTrendPills: $('#today-trend-pills'),
    homePrescriptionAlert: $('#home-prescription-alert-status'),
    homePrescriptionLastChecked: $('#home-prescription-last-checked'),
    taskList: $('#today-task-list'),
    taskCount: $('#task-count'),
    activity: $('#mini-activity-list'),
    profileFacts: $('#profile-facts'),
    conditionsTags: $('#conditions-tags'),
    allergiesList: $('#allergies-list'),
    providersList: $('#providers-list'),
    emergencyBloodType: $('#emergency-blood-type'),
    memoryApproved: $('#memory-approved-list'),
    memoryToggle: $('#memory-toggle'),
    healthMemoryToggle: $('#health-memory-toggle'),
    chatMemoryStatus: $('#chat-memory-status'),
    memoryMiniStatus: $('#memory-mini-status'),
    memoryOverview: $('#memory-overview-value'),
    drawerMemoryStatus: $('#drawer-memory-status'),
    profilePageName: $('#profile-page-name'),
    profilePageEmail: $('#profile-page-email'),
    profilePageAvatar: $('#profile-page-avatar'),
    profileShortcutGrid: $('#profile-shortcuts-grid'),
    profileShortcutEdit: $('[data-profile-edit-shortcuts]'),
    profileShortcutEditNote: $('#profile-shortcuts-edit-note'),
    resultList: $('#result-list'),
    symptomList: $('#symptom-list'),
    symptomTriggers: $('#symptom-triggers'),
    symptomCount: $('#symptom-count'),
    symptomWeekCount: $('#symptom-week-count'),
    symptomDaysCount: $('#symptom-days-count'),
    symptomLastLog: $('#symptom-last-log'),
    symptomPatternCard: $('#symptom-pattern-card'),
    symptomPatternTitle: $('#symptom-pattern-title'),
    symptomPatternList: $('#symptom-pattern-list'),
    timelineList: $('#timeline-list'),
    documentsGrid: $('#documents-grid'),
    modal: $('#quick-modal'),
    modalTitle: $('#modal-title'),
    modalEyebrow: $('#modal-eyebrow'),
    modalBody: $('#modal-body'),
    medicationScannerModal: $('#medication-scanner-modal'),
    medicationImageConsent: $('[data-medication-image-consent]'),
    medicationScannerVideo: $('#medication-scanner-video'),
    medicationScannerStatus: $('#medication-scanner-status'),
    medicationCameraStage: $('.medication-camera-stage'),
    medicationCaptureButton: $('[data-medication-capture]'),
    privacyModal: $('#privacy-modal'),
    googleSigninModal: $('#google-signin-modal'),
    googleSigninButton: $('#google-signin-button'),
    googleSigninFallback: $('.google-signin-fallback'),
    googleSigninStatus: $('#google-signin-status'),
    drawer: $('#profile-drawer'),
    refillTitle: $('#refill-title'),
    refillCopy: $('#refill-copy'),
    refillProgress: $('#refill-progress'),
    refillMeta: $('#refill-meta'),
    refillAction: $('#refill-action'),
    medicationHistory: $('#medication-history-list'),
    appointmentsCount: $('#appointments-count'),
    upcomingAppointments: $('#upcoming-appointments-list'),
    pastAppointments: $('#past-appointments-list'),
    toast: $('#toast'),
    medicationAlertModal: $('#medication-alert-modal'),
    medicationAlertTitle: $('#medication-alert-title'),
    medicationAlertDescription: $('#medication-alert-description'),
    medicationAlertSource: $('#medication-alert-source'),
    chatForm: $('#chat-form'),
    chatInput: $('#chat-input'),
    chatCount: $('#chat-count'),
    chatMessages: $('#chat-messages'),
    chatWelcome: $('#chat-welcome'),
    conversationScroll: $('#conversation-scroll'),
    chatPanel: $('.conversation-panel'),
    chatStatus: $('#chat-status'),
    responseLengthInputs: $$('input[name="chat-response-length"]'),
    measurementValue: $('#measurement-value'),
    measurementLabel: $('#measurement-label'),
    measurementStatus: $('#measurement-status'),
    largeChart: $('#large-chart'),
    measurementChips: $('#measurement-chips')
  };
  const storageConsent = $('#storage-consent');

  let currentView = 'health';
  let currentHubPanel = 'details';
  let renderedHubLocation = '';
  let pendingScanRouteIntent = null;
  let scanRouteIntentRevision = 0;
  let timelineFilter = 'all';
  let symptomMode = 'entries';
  let documentFilter = 'all';
  let trendRange = 'blood-pressure';
  let toastTimer;
  let chatHistory = [];
  let chatBusy = false;
  let chatController = null;
  let chatRequestId = 0;
  let chatResponseLength = ['short', 'medium', 'detailed'].includes(read('chat-response-length', 'medium')) ? read('chat-response-length', 'medium') : 'medium';
  let authUser = null;
  let accountSessionReady = false;
  let accountSessionVerification = 'pending';
  let entitlementExpiresAt = null;
  let entitlementReady = false;
  let entitlementTimer = null;
  let medicationScanBusy = false;
  let medicationScanController = null;
  let medicationScannerActive = false;
  let medicationScannerStream = null;
  let cloudSyncTimer = null;
  let cloudSyncEnabled = true;
  let accountSyncState = 'not-signed-in';
  let cloudSyncBusy = false;
  let cloudSyncDirty = false;
  let cloudSyncRevision = 0;
  let todayFocusSyncPending = false;
  let todaySuggestionDismissal = null; // Page-session only; contains no health-note text.
  let localStateUpdatedAt = Number(read('updated-at', 0)) || 0;
  let profileShortcutEditing = false;
  let medicationAlertFingerprint = '';
  let medicationAlertTimer = null;
  let medicationAccountDataReady = false;
  let medicationLoginId = '';
  let accountSessionRevision = 0;
  let accountSessionRequestPromise = null;
  let entitlementRequestPromise = null;
  let googleCredentialInFlight = false;
  let medicationRulesVersion = '';
  let medicationContextPromise = Promise.resolve();
  let medicationCheckStorageKey = '';
  const medicationCheckController = new window.DoctorAIMedicationCheck.Controller({
    request: async (payload, signal) => {
      const response = await fetch('/api/medication/safety', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(payload), signal });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'No medication check was returned.');
      return result;
    },
    load: () => { medicationCheckStorageKey = localStorageKey('medication-check'); return read('medication-check', null); },
    save: value => { medicationCheckStorageKey = localStorageKey('medication-check'); write('medication-check', value); },
    remove: () => { try { if (medicationCheckStorageKey) localStorage.removeItem(medicationCheckStorageKey); } catch {} medicationCheckStorageKey = ''; },
    onChange: () => { renderMedicationCheckState(); renderHomePrescriptionAlert(); renderHealthAlerts(); renderMedicationPairCoverageBadges(); }
  });

  const escapeHTML = value => String(value ?? '').replace(/[&<>'"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[character]);
  const CHAT_MAX_MESSAGES = 12;
  const CHAT_MAX_MEMORY_DETAILS = 6;
  const CHAT_MAX_MEMORY_CHARS = 1400;
  const prefersReducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const scrollConversation = () => {
    if (!els.conversationScroll) return;
    els.conversationScroll.scrollTo({ top: els.conversationScroll.scrollHeight, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  };
  function setChatStatus(message, busy = chatBusy) {
    if (els.chatStatus) els.chatStatus.textContent = String(message || '');
    if (els.chatMessages) els.chatMessages.setAttribute('aria-busy', String(Boolean(busy)));
    if (els.chatPanel) els.chatPanel.setAttribute('aria-busy', String(Boolean(busy)));
    const assistantStatus = $('#chat-assistant-status');
    if (assistantStatus) assistantStatus.innerHTML = busy ? '<i></i>Thinking through that…' : '<i></i>Ready when you are';
  }
  function approvedChatMemory() {
    if (!state.memoryEnabled || !Array.isArray(state.memoryDetails)) return [];
    let total = 0;
    return state.memoryDetails.map(detail => String(detail || '').replace(/\s+/g, ' ').trim().slice(0, 240)).filter(detail => {
      if (!detail || total + detail.length > CHAT_MAX_MEMORY_CHARS) return false;
      total += detail.length;
      return true;
    }).slice(0, CHAT_MAX_MEMORY_DETAILS);
  }
  // The server must eventually inject the authenticated entitlement here. Until billing and
  // account sessions are connected, this page intentionally defaults to Free and never trusts
  // localStorage or a URL parameter to unlock health files.
  let subscriptionTier = String(document.body.dataset.subscription || 'free').toLowerCase();
  const hasProAccess = () => subscriptionTier === 'pro';
  function applyBrandTheme() {
    const brand = window.DOCTORAI_BRANDING || { publicLogo: '/doctorai-public-logo-transparent.png?v=10', headLogo: '/doctorai-head-logo-transparent.png?v=10', appIcon: '/doctorai-app-icon.png?v=10' };
    document.body.dataset.subscription = hasProAccess() ? 'pro' : 'free';
    document.querySelectorAll('img[src*="doctorai-public-logo"], img[data-brand-logo], .brand-lockup img, .pro-brand-logo, .home-hero-logo').forEach(image => {
      image.onerror = () => { image.onerror = null; image.src = brand.headLogo; };
      image.src = brand.publicLogo;
    });
    document.querySelectorAll('img[data-brand-head], img[src*="doctorai-head-logo"], .doctorai-head-icon, .orbit-doctorai-mark').forEach(image => {
      image.onerror = () => { image.onerror = null; image.src = brand.appIcon; };
      image.src = brand.headLogo;
    });
    document.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]').forEach(link => { link.href = brand.appIcon; link.type = 'image/png'; });
    const theme = document.querySelector('meta[name="theme-color"]');
    if (theme) theme.content = '#173550';
  }
  const isDocumentEntry = entry => entry?.source === 'document' || entry?.title === 'Health document uploaded';
  const proFeatureGate = (title, copy) => `<div class="pro-gate" role="note"><span class="pro-gate-icon" aria-hidden="true">${iconMarkup('spark')}</span><div class="pro-gate-copy"><b>${escapeHTML(title)}</b><p>${escapeHTML(copy)}</p></div><a href="/subscription#plans">See DoctorAI Pro <span aria-hidden="true">${iconMarkup('arrow')}</span></a></div>`;
  const formatDate = value => {
    if (!value) return '';
    const date = new Date(`${value}T12:00:00`);
    return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  };
  const formatShortDate = value => {
    if (!value) return '';
    const date = new Date(`${value}T12:00:00`);
    return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  };
  const formatTime = value => {
    if (!value) return '';
    const [hours, minutes] = String(value).split(':').map(Number);
    if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return value;
    const date = new Date(2000, 0, 1, hours, minutes);
    return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  };
  const appointmentParts = value => {
    const date = new Date(`${value}T12:00:00`);
    if (Number.isNaN(date.getTime())) return { weekday: '', day: '', month: '' };
    return {
      weekday: date.toLocaleDateString('en-US', { weekday: 'short' }),
      day: date.toLocaleDateString('en-US', { day: 'numeric' }),
      month: date.toLocaleDateString('en-US', { month: 'short' })
    };
  };
  const splitDetails = value => String(value || '').split(',').map(item => item.trim()).filter(Boolean);
  const measurementPills = measurements => {
    const definitions = [
      ['heart-rate', 'Heart rate', 'blue-dot'],
      ['sleep', 'Sleep', 'purple-dot'],
      ['weight', 'Weight', 'green-dot'],
      ['activity', 'Activity', 'cyan-dot'],
      ['temperature', 'Temperature', 'orange-dot'],
      ['mood', 'Mood', 'purple-dot']
    ];
    return definitions.map(([type, label, dot]) => {
      const item = measurements.find(measurement => measurement.type === type);
      return item ? `<span><i class="pill-dot ${dot}"></i> ${label} <b>${escapeHTML(item.value)}</b></span>` : '';
    }).filter(Boolean).join('');
  };
  const showToast = message => {
    els.toast.textContent = message;
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2800);
  };
  function setDeviceStorage(allowed) {
    if (allowed && localStorageRemovalFailed && !removeDeviceHealthData()) {
      showToast('Old browser health data still could not be removed. Clear this site\'s browser data before enabling device storage again.');
      return;
    }
    let removed = true;
    if (!allowed) {
      let savedKeys = null;
      try { savedKeys = deviceHealthStorageKeys(); } catch {}
      if (savedKeys?.length && !window.confirm('Remove health-hub records already saved in this browser for every DoctorAI profile on this device? Signed-in account copies remain.')) return;
      removed = removeDeviceHealthData(savedKeys);
    }
    deviceStorageChoice = allowed ? 'yes' : removed ? 'session' : 'session-cleanup-incomplete';
    localStorageAllowed = Boolean(allowed);
    let consentSaved = false;
    try { localStorage.setItem(storageConsentKey, deviceStorageChoice); consentSaved = true; } catch {}
    localStorageRemovalFailed = !allowed && (!removed || !consentSaved);
    if (localStorageRemovalFailed && deviceStorageChoice === 'session') {
      deviceStorageChoice = 'session-cleanup-incomplete';
      try { localStorage.setItem(storageConsentKey, deviceStorageChoice); } catch {}
    }
    if (storageConsent) storageConsent.hidden = true;
    if (allowed) saveState();
    setSyncStatus(localStorageRemovalFailed ? 'Session only requested - old browser data may remain' : allowed ? 'Saved in this browser' : 'Device storage off · session only');
    refreshMedicationCheckContext().catch(() => {});
    showToast(localStorageRemovalFailed ? 'The browser could not confirm removal of old health data. Clear this site\'s browser data before sharing this device.' : allowed ? 'This browser will keep your health hub between visits.' : 'Saved browser health data was removed. New changes stay in this session unless account sync is active.');
    renderHomePrescriptionAlert();
  }
  const saveState = () => {
    write('medications', state.medications);
    write('appointments', state.appointments);
    write('providers', state.providers);
    write('timeline', state.timeline);
    write('documents', state.documents);
    write('measurements', state.measurements);
    write('tasks', state.tasks);
    write('profile', state.profile);
    write('memory-enabled', state.memoryEnabled);
    write('memory-details', state.memoryDetails);
    localStateUpdatedAt = Date.now();
    write('updated-at', localStateUpdatedAt);
    queueCloudSave();
    refreshMedicationCheckContext().catch(() => {});
    renderHealthAlerts();
  };

  const serialiseHealthState = () => ({
    medications: clone(state.medications), appointments: clone(state.appointments), providers: clone(state.providers), timeline: clone(state.timeline), documents: clone(state.documents), measurements: clone(state.measurements), tasks: clone(state.tasks), profile: clone(state.profile), memoryEnabled: Boolean(state.memoryEnabled), memoryDetails: clone(state.memoryDetails)
  });
  const hasHealthState = value => Boolean(value?.medications?.length || value?.appointments?.length || value?.providers?.length || value?.timeline?.length || value?.documents?.length || value?.measurements?.length || value?.tasks?.length || value?.memoryDetails?.length || Object.values(value?.profile || {}).some(Boolean));

  function applyCloudState(value) {
    if (!value || typeof value !== 'object') return;
    state.medications = Array.isArray(value.medications) ? value.medications : [];
    state.appointments = Array.isArray(value.appointments) ? value.appointments : [];
    state.providers = Array.isArray(value.providers) ? value.providers : [];
    state.timeline = Array.isArray(value.timeline) ? value.timeline : [];
    state.documents = Array.isArray(value.documents) ? value.documents : [];
    state.measurements = Array.isArray(value.measurements) ? value.measurements : [];
    const migratedMeasurementIds = ensureMeasurementIds(state.measurements);
    state.tasks = Array.isArray(value.tasks) ? value.tasks : [];
    state.profile = { ...emptyProfile, ...(value.profile || {}) };
    clearMedicationSafetyResults();
    state.memoryEnabled = Boolean(value.memoryEnabled);
    state.memoryDetails = Array.isArray(value.memoryDetails) ? value.memoryDetails : [];
    write('medications', state.medications); write('appointments', state.appointments); write('providers', state.providers); write('timeline', state.timeline); write('documents', state.documents); write('measurements', state.measurements); write('tasks', state.tasks); write('profile', state.profile); write('memory-enabled', state.memoryEnabled); write('memory-details', state.memoryDetails);
    if (migratedMeasurementIds) queueCloudSave();
  }

  function deviceStorageStatus() {
    if (localStorageRemovalFailed) return 'Old browser data may remain';
    if (localStorageAllowed) return 'Saved in this browser';
    if (deviceStorageChoice === 'session') return 'Device storage off · session only';
    return 'Choose storage settings';
  }
  function renderStorageStatus() {
    renderSessionAvailability();
    refreshMedicationScheduleAvailability();
    renderCompactToday(true);
    const hasUnassignedRecords = accountSessionVerification === 'verified' && Boolean(authUser) && hasUnassignedLegacyHealthData();
    $$('[data-unassigned-legacy-note]').forEach(note => { note.hidden = !hasUnassignedRecords; });
    const device = $('#hub-device-storage-state');
    const deviceNote = $('#hub-device-storage-note');
    if (device) device.textContent = localStorageRemovalFailed ? 'Old browser data may remain' : localStorageWriteFailed ? 'Could not save on this device' : localStorageAllowed ? 'Keep between visits' : deviceStorageChoice === 'session' ? 'This session only' : 'Choose storage';
    if (deviceNote) deviceNote.textContent = localStorageRemovalFailed ? 'This browser did not confirm removal of saved health data. Clear this site\'s browser data before sharing this device.' : localStorageWriteFailed ? 'This browser refused a recent save. Check available storage or switch to session-only use; your last change may not persist on this device.' : 'You choose whether this browser keeps entries between visits.';
    const account = $('#hub-account-sync-state'), note = $('#hub-account-sync-note');
    if (!account || !note) return;
    const syncState = !cloudSyncEnabled ? 'unavailable' : accountSyncState === 'ready' && !medicationAccountDataReady ? 'unconfirmed' : accountSyncState;
    const labels = { checking: 'Checking private account sync', saving: 'Syncing saved details', ready: 'Private account sync active', unavailable: 'Account sync unavailable', unconfirmed: 'Account sync not confirmed' };
    account.textContent = accountSessionVerification === 'pending' ? 'Checking sign-in' : accountSessionVerification === 'failed' ? 'Sign-in not confirmed' : authUser ? (labels[syncState] || 'Account sync not confirmed') : 'Not signed in';
    note.textContent = accountSessionVerification === 'pending' ? 'Confirming sign-in. Health notices are hidden until account access is confirmed.' : accountSessionVerification === 'failed' ? 'Account access could not be confirmed. Saved health records stay hidden until sign-in is confirmed.' : !authUser ? 'Guest records use a separate browser space. Sign in to use private account sync.' : syncState === 'ready' ? 'Saved hub data syncs privately for this account, separately from device storage.' : syncState === 'unavailable' ? 'Account storage is unavailable. Entries follow your device storage choice.' : 'Account sync has not yet been confirmed. Check this status before relying on a saved copy.';
    if (typeof resumePendingScanRouteIntent === 'function') resumePendingScanRouteIntent();
  }
  function accountSyncScope() { return authUser ? accountSessionRevision + ':' + String(authUser.sub || '') + ':' + String(authUser.email || '').toLowerCase() : ''; }
  function currentSessionOwnerVerified() {
    if (!accountSessionReady || accountSessionVerification !== 'verified') return false;
    if (!authUser) return activeHealthDataOwner === 'guest' && localHealthAccountScope === 'guest';
    const email = String(authUser.email || '').trim().toLowerCase();
    return Boolean(email && activeHealthDataOwner === `account:${email}`);
  }
  function currentHealthOwnerReady() {
    if (!currentSessionOwnerVerified()) return false;
    if (!authUser) return true;
    return Boolean(cloudSyncEnabled && medicationAccountDataReady && !['checking', 'unconfirmed', 'unavailable', 'not-signed-in'].includes(accountSyncState));
  }
  let sessionSurfaceLocked = false;
  function renderSessionAvailability() {
    const viewStack = $('#view-stack'), gate = $('#session-verification-gate');
    if (!viewStack || !gate) return;
    const locked = !currentSessionOwnerVerified();
    const title = $('#session-verification-title', gate), copy = $('#session-verification-copy', gate), retry = $('[data-today-retry]', gate);
    if (locked) {
      const checking = !accountSessionReady || accountSessionVerification === 'pending';
      const scannerWasOpen = Boolean(els.medicationScannerModal?.open);
      if (!sessionSurfaceLocked) {
        medicationScanController?.abort();
        closeMedicationScanner();
        discardPreparationDrafts(true, true);
        $$('[data-diary-question-form]', viewStack).forEach(form => form.reset());
        sessionSurfaceLocked = true;
      }
      if (title) title.textContent = checking ? 'Checking sign-in' : 'Sign-in not confirmed';
      if (copy) copy.textContent = checking ? 'Saved health information is hidden while DoctorAI confirms your account.' : 'Your sign-in could not be confirmed. Saved health information stays hidden until you retry.';
      if (retry) retry.hidden = checking;
      gate.hidden = false;
      const focusMovesToGate = scannerWasOpen || viewStack.contains(document.activeElement);
      viewStack.hidden = true;
      viewStack.inert = true;
      viewStack.setAttribute('aria-hidden', 'true');
      if (focusMovesToGate) title?.focus();
      return;
    }
    const restoreFocus = document.activeElement === title;
    viewStack.hidden = false;
    viewStack.inert = false;
    viewStack.removeAttribute('aria-hidden');
    gate.hidden = true;
    sessionSurfaceLocked = false;
    if (restoreFocus) focusCurrentViewHeading();
  }
  function updateTodayFocusSyncFeedback(value) {
    if (!todayFocusSyncPending) return;
    const target = $('#today-focus-save-status');
    if (!target) return;
    if (value === 'ready') {
      target.textContent = 'Your focus is saved to your private account.';
      todayFocusSyncPending = false;
    } else if (value === 'unconfirmed' || value === 'unavailable') {
      target.textContent = localStorageAllowed && !localStorageWriteFailed
        ? 'Your focus is saved in this browser; account sync could not be confirmed.'
        : 'Your focus is available for this session; account sync could not be confirmed.';
      todayFocusSyncPending = false;
    }
  }
  function setAccountSyncState(value, scope = null) { if (scope !== null && scope !== accountSyncScope()) return; accountSyncState = value; renderStorageStatus(); updateTodayFocusSyncFeedback(value); }
  function setSyncStatus(message) { const target = $('#last-synced'); if (target) target.textContent = message; renderStorageStatus(); }
  function queueCloudSave() {
    if (!authUser || !cloudSyncEnabled) return;
    cloudSyncDirty = true;
    cloudSyncRevision += 1;
    window.clearTimeout(cloudSyncTimer);
    cloudSyncTimer = window.setTimeout(() => saveCloudState().catch(() => {}), 900);
  }
  async function saveCloudState() {
    if (!authUser || !cloudSyncEnabled) return;
    if (cloudSyncBusy) { cloudSyncDirty = true; return; }
    const revision = cloudSyncRevision;
    const syncScope = accountSyncScope();
    const stateToSave = serialiseHealthState();
    cloudSyncDirty = false;
    cloudSyncBusy = true; setAccountSyncState('saving', syncScope); setSyncStatus('Saving private health data…');
    try {
      const response = await fetch('/api/health/state', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ state: stateToSave }) });
      const payload = await response.json().catch(() => ({}));
      if (syncScope !== accountSyncScope()) return;
      if (!response.ok) {
        if (payload.code === 'secure_storage_not_configured') { cloudSyncEnabled = false; setAccountSyncState('unavailable', syncScope); setSyncStatus(deviceStorageStatus()); return; }
        throw new Error(payload.error || 'Private data could not be synced.');
      }
      if (revision === cloudSyncRevision && !cloudSyncDirty) {
        localStateUpdatedAt = Number(payload.updatedAt) || Date.now();
        write('updated-at', localStateUpdatedAt);
        setAccountSyncState('ready', syncScope); setSyncStatus('Private data synced');
      }
    } catch { if (syncScope !== accountSyncScope()) return; setAccountSyncState('unconfirmed', syncScope); setSyncStatus(deviceStorageStatus()); }
    finally {
      cloudSyncBusy = false;
      if (cloudSyncDirty && authUser && cloudSyncEnabled) {
        window.clearTimeout(cloudSyncTimer);
        cloudSyncTimer = window.setTimeout(() => saveCloudState().catch(() => {}), 0);
      }
    }
  }
  async function loadCloudState() {
    if (!authUser || !cloudSyncEnabled) return;
    const syncScope = accountSyncScope();
    const accountScope = String(authUser.sub || '') + ':' + String(authUser.email || '').toLowerCase();
    setAccountSyncState('checking', syncScope); setSyncStatus('Checking private account data…');
    try {
      const response = await fetch('/api/health/state', { headers: { accept: 'application/json' } });
      const payload = await response.json().catch(() => ({}));
      if (!cloudSyncEnabled || syncScope !== accountSyncScope() || accountScope !== (String(authUser?.sub || '') + ':' + String(authUser?.email || '').toLowerCase())) return;
      if (!response.ok) {
        if (payload.code === 'secure_storage_not_configured') { cloudSyncEnabled = false; setAccountSyncState('unavailable', syncScope); setSyncStatus(deviceStorageStatus()); return; }
        throw new Error(payload.error || 'Private data could not be loaded.');
      }
      const cloudState = payload.state; const cloudUpdatedAt = Number(payload.updatedAt || 0);
      if (cloudState && (!hasHealthState(serialiseHealthState()) || cloudUpdatedAt > localStateUpdatedAt)) {
        applyCloudState(cloudState); localStateUpdatedAt = cloudUpdatedAt || Date.now(); write('updated-at', localStateUpdatedAt); renderAll();
      } else if (hasHealthState(serialiseHealthState())) queueCloudSave();
      medicationAccountDataReady = true;
      refreshMedicationCheckContext().catch(() => {});
      setAccountSyncState('ready', syncScope); setSyncStatus('Private data synced');
    } catch { if (syncScope !== accountSyncScope()) return; medicationAccountDataReady = false; setAccountSyncState('unconfirmed', syncScope); refreshMedicationCheckContext().catch(() => {}); setSyncStatus(deviceStorageStatus()); }
  }

  function updateDate() {
    const now = new Date();
    if (els.date) els.date.textContent = now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  }

  const healthIconNames = { today: 'today', ask: 'chat', health: 'health', profile: 'person', symptoms: 'pulse', medications: 'capsule', appointments: 'calendar', results: 'chart', timeline: 'timeline', documents: 'document', research: 'research', privacy: 'shield', blood: 'drop', allergies: 'allergy', providers: 'provider', refill: 'refill', memory: 'memory', person: 'person' };
  const iconMarkup = (name, size = 20) => window.DoctorAIIcons.markup(healthIconNames[name] || name, size);
  const profileShortcutIconMarkup = name => iconMarkup(name);
  const timelineIconMarkup = entry => iconMarkup(isDocumentEntry(entry) ? 'documents' : ({ symptom: 'symptoms', medication: 'medications', appointment: 'appointments', result: 'results' }[entry?.type] || 'timeline'));
  function setupNavigationIcons() {
    document.querySelectorAll('.primary-nav [data-view], .category-tab[data-view], .category-more-menu [data-view]').forEach(item => {
      const target = item.matches('.nav-item') ? item.querySelector('.nav-icon') : item.querySelector(':scope > span:first-child');
      if (!target) return;
      target.dataset.doctoraiIcon = ({ today: 'hubHome', health: 'health', 'visit-prep': 'calendar', profile: 'person', scan: 'hubMedicationScan', add: 'hubAddDetails', diary: 'diary', alerts: 'alerts' })[item.dataset.view] || healthIconNames[item.dataset.view] || 'overview';
      target.classList.add('feature-icon', `tone-${profileShortcutDefinition(item.dataset.view)?.tone || 'blue'}`);
      target.setAttribute('aria-hidden', 'true');
    });
    document.querySelectorAll('.research-nav-highlight').forEach(item => {
      const target = item.querySelector('.nav-icon, :scope > span:first-child');
      if (target) target.dataset.doctoraiIcon = 'research';
    });
    const featureTargets = [
      ['.quick-asks button:nth-of-type(1) .quick-ask-icon', 'appointments'],
      ['.quick-asks button:nth-of-type(2) .quick-ask-icon', 'results'],
      ['.quick-asks button:nth-of-type(3) .quick-ask-icon', 'symptoms'],
      ['.overview-stat[data-view="medications"]:first-child .overview-icon', 'medications'],
      ['.overview-stat[data-view="appointments"] .overview-icon', 'appointments'],
      ['.overview-stat[data-view="medications"]:nth-child(3) .overview-icon', 'refill'],
      ['.overview-stat[data-view="health"] .overview-icon', 'memory'],
      ['#view-health .memory-large-icon', 'memory'],
      ['#view-health .info-icon.blue', 'health'],
      ['#view-health .info-icon.coral', 'allergies'],
      ['#view-health .info-icon.purple', 'providers'],
      ['#view-health .info-icon.dark', 'blood'],
      ['.drawer-pro-status .drawer-row-icon', 'pro'],
      ['.drawer-row[data-view="health"] .drawer-row-icon', 'memory'],
      ['.drawer-row[data-show-privacy] .drawer-row-icon, .profile-trust-icon.tone-cyan', 'privacy'],
      ['.profile-trust-icon.tone-violet', 'health']
    ];
    const supportingTones = { pro: 'cyan', spark: 'cyan', refill: 'cyan', memory: 'mint', allergies: 'coral', providers: 'violet', blood: 'coral' };
    featureTargets.forEach(([selector, name]) => document.querySelectorAll(selector).forEach(icon => {
      icon.dataset.doctoraiIcon = healthIconNames[name] || name;
      icon.classList.add('feature-icon', `tone-${profileShortcutDefinition(name)?.tone || supportingTones[name] || 'blue'}`);
      icon.setAttribute('aria-hidden', 'true');
    }));
    window.DoctorAIIcons.hydrate(document);
  }
  function setMobileMenuOpen(open, restoreFocus = false) {
    const button = document.querySelector('[data-mobile-menu]');
    document.body.classList.toggle('mobile-category-open', open);
    button?.setAttribute('aria-expanded', String(open));
    button?.setAttribute('aria-label', open ? 'Close Health Hub menu' : 'Open Health Hub menu');
    const label = button?.querySelector('[data-mobile-menu-label]');
    if (label) label.textContent = open ? 'Close' : 'Menu';
    if (open) { closeProfile(); requestAnimationFrame(() => (document.querySelector('#category-bar [aria-current="page"]') || document.querySelector('#category-bar [data-view]'))?.focus({ preventScroll: true })); }
    else if (restoreFocus) button?.focus({ preventScroll: true });
  }
  // Presentation-only filtering: alerts and loading/error status remain visible.
  function selectTodaySection(value) {
    const panels = [...document.querySelectorAll('#view-today [data-today-section]')];
    const selected = value === 'all' || panels.some(panel => panel.dataset.todaySection === value) ? value : 'all';
    panels.forEach(panel => { panel.hidden = selected !== 'all' && panel.dataset.todaySection !== selected; });
    document.querySelectorAll('[data-today-section-select]').forEach(select => { select.value = selected; });
    document.querySelectorAll('[data-today-section-target]').forEach(button => {
      const active = button.dataset.todaySectionTarget === selected;
      button.classList.toggle('active', active);
      if (active) button.setAttribute('aria-current', 'true'); else button.removeAttribute('aria-current');
    });
  }
  function showView(name, updateHash = true, moveFocus = false, requestedPanel = '') {
    const route = resolveHubRoute(name, requestedPanel);
    if (name === 'scan') pendingScanRouteIntent = ++scanRouteIntentRevision;
    else { scanRouteIntentRevision++; pendingScanRouteIntent = null; }
    const next = route.view; currentView = next; currentHubPanel = route.panel;
    if (next === 'medications') renderMedicationSchedule();
    if (route.panel === 'medications' || (next === 'health' && route.panel === 'details') || next === 'alerts') refreshMedicationCheckContext().catch(() => {});
    try { sessionStorage.setItem('doctorai-last-hub-view', next); } catch {}
    document.body.dataset.hubTheme = next; document.body.dataset.activeFeature = route.panel || next; document.body.dataset.hubPanel = route.panel;
    els.views.forEach(view => {
      const active = view.dataset.viewPanel === next; view.hidden = !active; view.classList.toggle('active', active);
      view.querySelectorAll('[data-hub-panel]').forEach(panel => { const selected = panel.dataset.hubPanel === route.panel; panel.hidden = !selected; panel.classList.toggle('active', selected); });
    });
    document.querySelectorAll('.primary-nav [data-view], .hub-utility-nav [data-view], .category-tab[data-view], .mobile-bottom-nav [data-view], .mobile-notifications-button[data-view]').forEach(item => {
      const navView = next === 'visit-prep' || next === 'diary' ? 'visit-prep' : next === 'add' ? 'health' : next; const active = item.dataset.view === navView; item.classList.toggle('active', active); if (active) item.setAttribute('aria-current', 'page'); else item.removeAttribute('aria-current');
    });
    document.querySelectorAll('[data-hub-panel-target]').forEach(item => {
      const active = item.closest('[data-view-panel]')?.dataset.viewPanel === next && item.dataset.hubPanelTarget === route.panel; item.classList.toggle('active', active); if (active) item.setAttribute('aria-current', 'page'); else item.removeAttribute('aria-current');
    });
    document.querySelectorAll('.hub-panel-nav [data-view="visit-prep"]').forEach(item => { const active = next === 'visit-prep'; item.classList.toggle('active', active); if (active) item.setAttribute('aria-current', 'page'); else item.removeAttribute('aria-current'); });
    const featureLabels = { medications: 'Medication', documents: 'Documents', symptoms: 'Symptom diary', appointments: 'Appointments', results: 'Measurements & results', timeline: 'Health history', ask: 'Ask DoctorAI' };
    const section = document.querySelector('[data-view-panel="' + next + '"]');
    const label = featureLabels[route.panel] || viewLabels[next];
    const heading = section?.querySelector(':scope > .page-heading h1');
    if (heading && next !== 'today') heading.textContent = label;
    const descriptions = { medications: 'Your current medicines, prescriptions and schedules.', documents: 'Keep prescriptions, letters, reports and health photos together.', results: 'Record measurements and results for your care conversations.', timeline: 'Review the health details and changes you have recorded.', ask: 'Prepare questions for a conversation with your care team.', symptoms: 'Record what you noticed, when it happened and how it changed.', appointments: 'Keep appointment details, questions and follow-up notes together.', details: 'Conditions, allergies, documents, measurements and health history.' };
    document.querySelectorAll('[data-hub-section-select]').forEach(select => { select.value = next === 'health' ? route.panel : 'details'; });
    const subtitle = section?.querySelector(':scope > .page-heading .page-subtitle');
    if (subtitle && descriptions[route.panel]) subtitle.textContent = descriptions[route.panel];
    const healthActions = section?.querySelector('.health-page-actions');
    if (healthActions) healthActions.hidden = route.panel !== 'details';
    const breadcrumb = document.getElementById('hub-breadcrumb');
    const parentLink = document.getElementById('hub-parent-link');
    const parentView = next === 'add' ? 'health' : next === 'diary' ? 'visit-prep' : '';
    const redundantHomeCrumb = (next === 'health' && route.panel === 'details') || next === 'add';
    if (breadcrumb) {
      breadcrumb.hidden = false;
      const homeLink = breadcrumb.querySelector('[data-hub-home]');
      if (homeLink) homeLink.hidden = redundantHomeCrumb;
      breadcrumb.querySelector('span[aria-hidden]').hidden = redundantHomeCrumb;
    }
    if (parentLink) { parentLink.hidden = !parentView; parentLink.dataset.view = parentView; parentLink.textContent = viewLabels[parentView] || ''; }
    const parentDivider = document.getElementById('hub-parent-divider');
    if (parentDivider) parentDivider.hidden = !parentView;
    const currentLocation = document.getElementById('hub-current-location');
    if (currentLocation) currentLocation.textContent = label;
    document.title = (route.panel === 'ask' ? 'Ask DoctorAI' : label) + ' · DoctorAI Personal Health Hub';
    const hashName = featureLabels[route.panel] ? route.panel : next;
    const routeState = { view: next, panel: route.panel }, canonicalHash = '#' + hashName;
    if (updateHash && (location.hash !== canonicalHash || history.state?.panel !== route.panel)) history.pushState(routeState, '', canonicalHash);
    else if (!updateHash || location.hash !== canonicalHash) history.replaceState(routeState, '', canonicalHash);
    renderedHubLocation = location.href;
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    if (moveFocus && name !== 'scan') { const heading = document.querySelector('[data-view-panel="' + next + '"] > .page-heading h1'); if (heading) { heading.setAttribute('tabindex', '-1'); requestAnimationFrame(() => heading.focus({ preventScroll: true })); } }
    if (name === 'scan') resumePendingScanRouteIntent();
    window.dispatchEvent(new CustomEvent('doctorai:view-shown', { detail: next }));
    window.dispatchEvent(new CustomEvent('doctorai:panel-shown', { detail: { view: next, panel: route.panel } }));
  }
  function resumePendingScanRouteIntent() {
    const intent = pendingScanRouteIntent;
    if (intent === null) return;
    if (currentView !== 'medications' || currentHubPanel !== 'medications') {
      if (pendingScanRouteIntent === intent) pendingScanRouteIntent = null;
      return;
    }
    if (!currentSessionOwnerVerified()) return;
    requestAnimationFrame(() => {
      if (pendingScanRouteIntent !== intent) return;
      if (currentView !== 'medications' || currentHubPanel !== 'medications') {
        pendingScanRouteIntent = null;
        return;
      }
      if (!currentSessionOwnerVerified()) return;
      pendingScanRouteIntent = null;
      const scanOptions = document.querySelector('#view-medications .medication-scan-options');
      if (scanOptions) scanOptions.open = true;
      document.querySelector('#view-medications [data-open-medication-scanner]')?.focus();
    });
  }
  function renderTodayMedications() {
    if (!els.medicationToday) return;
    const medications = currentMedicationRecords().slice(0, 2);
    if (!medications.length) {
      els.medicationToday.innerHTML = '<div class="empty-state">No medications due today. Add a prescription reminder when you are ready.</div>';
      return;
    }
    els.medicationToday.innerHTML = medications.map(medication => {
      const isTaken = medication.status === 'taken';
      const isMissed = medication.status === 'missed';
      const hasDueTime = Boolean(medication.time && ['Once daily', 'Twice daily'].includes(medication.frequency));
      const statusText = isTaken ? 'Taken' : isMissed ? 'Missed' : hasDueTime ? `Due ${medication.time}` : 'No due time set';
      const medicationName = escapeHTML(medication.name || 'medication');
      const safety = medicationSafetyMarkup(medication);
      return `<article class="medication-row-wrap ${safety ? 'has-safety-alert' : ''}"><div class="medication-row ${isTaken ? 'taken' : ''} ${isMissed ? 'missed' : ''}">
        <button class="medication-check" type="button" data-med-toggle="${escapeHTML(medication.id)}" aria-label="${isTaken ? `Mark ${medicationName} as due` : `Mark ${medicationName} as taken`}">${isTaken ? iconMarkup('check', 16) : isMissed ? iconMarkup('alert', 16) : ''}</button>
        <span class="medication-time">${medication.time ? escapeHTML(medication.time) : '—'}</span>
        <div class="medication-copy"><b>${escapeHTML(medication.name)} ${escapeHTML(medication.dose)}</b>${medication.frequency ? `<span>${escapeHTML(medication.frequency)}</span>` : ''}</div>
        <div class="medication-actions"><span class="medication-status">${statusText}</span>${!isTaken && !isMissed && hasDueTime ? `<button class="missed-button" type="button" data-med-missed="${escapeHTML(medication.id)}" aria-label="Mark ${medicationName} as missed">Mark missed</button>` : ''}<button class="delete-item" type="button" data-delete-medication="${escapeHTML(medication.id)}" aria-label="Delete ${medicationName} from saved medications">Delete</button></div>
      </div>${safety}</article>`;
    }).join('');
  }

  function savedSupplyAmount(medication) {
    if (!medication || medication.supply === null || medication.supply === undefined || String(medication.supply).trim() === '') return null;
    const amount = Number(medication.supply);
    return Number.isFinite(amount) && amount >= 0 ? amount : null;
  }

  function medicationWithoutRefillWithLowSupply() {
    return currentMedicationRecords().find(medication => {
      const amount = savedSupplyAmount(medication);
      const hasRefillDate = medication.refill && medication.refill !== 'Not set';
      return !hasRefillDate && amount !== null && amount <= 14;
    });
  }

  let medicationScheduleSelection = new Set();
  let medicationScheduleDay = '';
  let medicationScheduleOwner = -1;
  function medicationScheduleAvailabilityKey() {
    return `${currentHealthOwnerReady()}:${healthOwnerRevision}:${accountSessionRevision}`;
  }
  function refreshMedicationScheduleAvailability() {
    const target = $('#medication-schedule');
    if (target && target.dataset.calendarAvailability !== medicationScheduleAvailabilityKey()) renderMedicationSchedule();
  }
  function renderMedicationSchedule() {
    const target = $('#medication-schedule');
    if (!target) return;
    target.hidden = false;
    target.dataset.calendarAvailability = medicationScheduleAvailabilityKey();
    const liveStatus = $('#medication-schedule-status');
    if (!currentHealthOwnerReady()) { if (liveStatus) liveStatus.textContent = ''; target.innerHTML = '<h2 id="medication-schedule-title">Your medication calendar</h2><p>Saved medicine details are hidden until your account and records are ready.</p>'; return; }
    const core = window.DoctorAIMedicationSchedule;
    if (!core) { if (liveStatus) liveStatus.textContent = 'Calendar unavailable. Your saved medicine list remains above.'; target.innerHTML = '<h2 id="medication-schedule-title">Your medication calendar</h2><p>The calendar could not load. Your saved medicine list remains above. Refresh to try again.</p>'; return; }
    const ownerChanged = medicationScheduleOwner !== healthOwnerRevision;
    if (ownerChanged) { medicationScheduleSelection = new Set(); medicationScheduleDay = core.localDay(new Date()); medicationScheduleOwner = healthOwnerRevision; }
    if (!core.parseDay(medicationScheduleDay)) medicationScheduleDay = core.localDay(new Date());
    const selectionOpen = !ownerChanged && (target.querySelector?.('.medication-calendar-selection')?.open ?? false);
    const calendarOpen = !ownerChanged && (target.querySelector?.('.medication-calendar-details')?.open ?? false);
    const reviewOpen = !ownerChanged && (target.querySelector?.('.medication-calendar-review')?.open ?? false);
    const records = state.medications || [];
    target.hidden = !records.length;
    if (!records.length) { target.innerHTML = ''; if (liveStatus) liveStatus.textContent = ''; return; }
    const ids = new Set(records.map(item => item.id));
    medicationScheduleSelection = new Set([...medicationScheduleSelection].filter(id => ids.has(id)));
    const guards = `data-schedule-owner="${healthOwnerRevision}" data-schedule-session="${accountSessionRevision}"`;
    const selection = records.length ? `<details class="medication-calendar-selection" ${selectionOpen ? 'open' : ''}><summary>Select medicines (${medicationScheduleSelection.size} selected)</summary><fieldset><legend>Show these saved medicines</legend>${records.map(med=>`<label><input type="checkbox" data-schedule-medicine="${escapeHTML(med.id)}" ${guards} ${medicationScheduleSelection.has(med.id)?'checked':''}><span>${escapeHTML(med.name || 'Unnamed medicine')}${med.dose?` <small>${escapeHTML(med.dose)}</small>`:''}</span></label>`).join('')}</fieldset></details>` : '<p>No medicines saved yet. Use Add medication above to record details from your label or prescription.</p>';
    const day = medicationScheduleDay, parsed = core.parseDay(day), plan=core.dayPlan(records,[...medicationScheduleSelection],day);
    const monthLabel=parsed.toLocaleDateString(undefined,{month:'long',year:'numeric'}), zone=Intl.DateTimeFormat().resolvedOptions().timeZone || 'device local time';
    const month=core.monthDays(day), offset=(core.parseDay(month[0]).getDay()+6)%7;
    const grid=Array.from({length:offset},()=>'<span aria-hidden="true"></span>').join('')+month.map(value=>{
      const count=core.dayPlan(records,[...medicationScheduleSelection],value).timed.length;
      return `<button type="button" class="medication-calendar-day" data-schedule-day="${value}" ${guards} aria-pressed="${value===day}" tabindex="${value===day?0:-1}" aria-label="${value}${count?`, ${count} saved time entries`:''}"><b>${Number(value.slice(-2))}</b>${count?'<span class="calendar-dot" aria-hidden="true"></span>':''}</button>`;
    }).join('');
    const edit = item=>`<button type="button" class="text-button" data-edit-medication="${escapeHTML(item.id)}">View or edit saved record</button>`;
    const rows=plan.timed.map(item=>`<li><time datetime="${day}T${item.time}">${escapeHTML(item.time)}</time><div><b>${escapeHTML(item.name)}</b><p>${escapeHTML(item.note)}</p>${edit(item)}</div></li>`).join('');
    const review=plan.needsReview.length?`<details class="medication-calendar-review" ${reviewOpen?'open':''}><summary>Timing incomplete (${plan.needsReview.length})</summary>${plan.needsReview.map(item=>`<article><b>${escapeHTML(item.name)}</b><p>${escapeHTML(item.note)}</p>${edit(item)}</article>`).join('')}</details>`:'';
    const outside=plan.outside.length?`<details><summary>Not scheduled on this date (${plan.outside.length})</summary>${plan.outside.map(item=>`<p><b>${escapeHTML(item.name)}</b> — ${escapeHTML(item.note)}</p>`).join('')}</details>`:'';
    const heading = day === core.localDay(new Date()) ? "Today's saved times" : `Saved times · ${day}`;
    target.innerHTML=`<div class="card-heading"><h2 id="medication-schedule-title">${escapeHTML(heading)}</h2></div><p class="medication-calendar-boundary">Recorded times only — not dose advice or a record of doses taken.</p>${selection}<section aria-label="Selected date timeline">${medicationScheduleSelection.size?(rows?`<ol class="medication-day-timeline">${rows}</ol>`:'<p>No complete saved times for the selected medicines on this date.</p>'):'<p>Choose medicines above to view the times you recorded. Nothing is selected automatically.</p>'}${review}${outside}</section><details class="medication-calendar-details" ${calendarOpen?'open':''}><summary>Calendar · ${escapeHTML(day)}</summary><div class="medication-calendar-controls"><button type="button" class="secondary-button" data-schedule-month="-1" ${guards} aria-label="Previous month">‹</button><h3>${escapeHTML(monthLabel)}</h3><button type="button" class="secondary-button" data-schedule-month="1" ${guards} aria-label="Next month">›</button></div><label class="medication-calendar-date">Review date<input type="date" min="1900-01-01" max="2200-12-31" value="${day}" data-schedule-date ${guards}></label><div class="medication-calendar-weekdays" aria-hidden="true">${['M','T','W','T','F','S','S'].map(d=>`<span>${d}</span>`).join('')}</div><p class="medication-calendar-key-help">Keyboard: arrow keys move days, Home/End move to the month edges, Page Up/Down change month.</p><div class="medication-calendar-grid" aria-label="Choose a date">${grid}</div><small>Times use your current device timezone: ${escapeHTML(zone)}. If you travel or the clock changes, confirm your routine with your pharmacist; this calendar does not convert prescription times.</small><p class="medication-calendar-boundary">The editor cannot yet record a weekly weekday or a second daily time. Keep using your original label or prescription for the complete routine. Earlier undated taken/missed flags are not daily adherence.</p></details>`;
    if (liveStatus) {
      const message = `Viewing ${day}: ${plan.timed.length} saved time entries. ${plan.needsReview.length ? 'Some selected records have incomplete timing.' : ''}`.trim();
      if (liveStatus.textContent !== message) liveStatus.textContent = message;
    }
  }
  function handleMedicationCalendarKeydown(event) {
    const control = event.target.closest('[data-schedule-day]');
    if (!control || !['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown'].includes(event.key)) return false;
    event.preventDefault();
    if (!medicationScheduleActionAllowed(control)) { renderMedicationSchedule(); return true; }
    const next = window.DoctorAIMedicationSchedule.navigateDay(control.dataset.scheduleDay, event.key);
    if (next) {
      medicationScheduleDay = next;
      renderMedicationSchedule();
      document.querySelector('[data-schedule-day="' + next + '"]')?.focus({ preventScroll: true });
    }
    return true;
  }
  function medicationScheduleActionAllowed(element) {
    return currentHealthOwnerReady() && Number(element.dataset.scheduleOwner) === healthOwnerRevision && Number(element.dataset.scheduleSession) === accountSessionRevision;
  }

  function renderMedicationLibrary() {
    if (!els.medicationLibrary) return;
    const medications = currentMedicationRecords();
    if (els.medicationsCount) els.medicationsCount.textContent = `${medications.length} current`;
    const inactive = state.medications.filter(item => !medications.includes(item));
    const inactiveRecords = $('#inactive-medication-records');
    if (inactiveRecords) inactiveRecords.hidden = !inactive.length;
    const inactiveCount = $('#inactive-medications-count'); if (inactiveCount) inactiveCount.textContent = `(${inactive.length})`;
    const inactiveList = $('#inactive-medication-list');
    if (inactiveList) inactiveList.innerHTML = inactive.map(item => `<article class="inactive-medication-row"><span><b>${escapeHTML(item.name || 'Unnamed medicine')}</b><small>${escapeHTML([item.status, item.startDate ? 'Start: ' + item.startDate : '', item.endDate ? 'End: ' + item.endDate : ''].filter(Boolean).join(' · '))}</small></span><button type="button" class="text-button" data-edit-medication="${escapeHTML(item.id)}">Edit</button><button type="button" class="text-button" data-delete-medication="${escapeHTML(item.id)}">Delete</button></article>`).join('');
    els.medicationLibrary.innerHTML = medications.length ? medications.map(medication => {
      const safety = medicationSafetyMarkup(medication);
      const summary = medicationCardSummary(medication);
      const strength = medicationStrengthPresentation(medication);
      const medicationName = escapeHTML(summary.fullName || 'medication');
      const supply = savedSupplyAmount(medication);
      const supplyStatus = supply === 0 ? 'Check recorded supply' : supply !== null && supply <= 14 ? 'Low recorded supply' : '';
      const schedule = [medication.frequency, medication.time ? `at ${medication.time}` : ''].filter(Boolean).join(' ');
      const doseAmount = String(medication.doseAmount || '').trim();
      const doseUnit = String(medication.doseUnit || '').trim();
      const ingredients = Array.isArray(medication.activeIngredients) ? medication.activeIngredients.filter(Boolean) : [];
      const product = medication.catalogueMatch?.productId ? medication.catalogueMatch : null;
      const details = [
        summary.title !== summary.fullName ? ['Full saved medicine name', summary.fullName] : null,
        medication.instructions && medication.instructions !== 'Follow the prescription label' ? ['Label directions', medication.instructions] : null,
        supply !== null ? ['Remaining supply', supply] : null,
        medication.refill && medication.refill !== 'Not set' ? ['Refill date', medication.refill] : null,
        medication.startDate ? ['Start date', medication.startDate] : null,
        medication.endDate ? ['End date', medication.endDate] : null,
        medication.prescriptionExpiry ? ['Prescription expiry', medication.prescriptionExpiry] : null,
        medication.repeats ? ['Repeats', medication.repeats] : null,
        product ? ['Pharmac source row (not checked against package)', [product.productName, product.formulation ? 'Formulation: ' + product.formulation : '', product.ruleInteractionRoute ? 'Rule-scope route tag: ' + product.ruleInteractionRoute + ' (not administration confirmation)' : 'Rule-scope route tag: unknown', Array.isArray(product.ingredients) && product.ingredients.length ? (product.ingredientsComplete ? 'Catalogue ingredients: ' : 'Incomplete mapping; known catalogue ingredients: ') + product.ingredients.map(item => item.name).join(', ') : 'No catalogue ingredients mapped', 'Catalogue ingredients are not confirmed against your label'].filter(Boolean).join(' / ')] : null,
        strength.unverified ? ['Saved strength-field text (unverified)', strength.raw] : null
      ].filter(Boolean);
      const hasRetiredProviderMetadata = Boolean(medication.nzfProduct || medication.nzfProductConfirmed || (Array.isArray(medication.resolvedIngredients) && medication.resolvedIngredients.length));
      const detailsList = details.length ? `<dl>${details.map(([label, value]) => `<div><dt>${escapeHTML(label)}</dt><dd>${escapeHTML(value)}</dd></div>`).join('')}</dl>` : '';
      const ingredientsDetails = ingredients.length ? `<p>Label ingredients: ${escapeHTML(ingredients.join(', '))} / ${medication.activeIngredientsManuallyConfirmed === true ? 'you marked these as checked against the label; this is not clinical validation' : 'not confirmed against the label'}</p>` : '';
      const retiredDetails = hasRetiredProviderMetadata ? '<p>Older provider match details remain in this private record but are not used by the current check.</p>' : '';
      const profileNote = medicationProfileNoteMarkup(medication);
      const pairCoverage = medicationPairCoverageBadge(medication);
      return `<article class="library-item-wrap ${safety ? 'has-safety-alert' : ''}" data-medication-id="${escapeHTML(medication.id)}"><div class="library-item">
        <span class="medicine-icon" aria-hidden="true">${iconMarkup('capsule')}</span><div class="library-copy"><b class="medication-card-title" title="${escapeHTML(summary.fullName)}">${escapeHTML(summary.title)}</b>${summary.subtitle ? `<span class="medication-catalogue-subtitle">${escapeHTML(summary.subtitle)}</span>` : ''}<span class="medication-strength-line ${strength.unverified ? 'is-unverified' : ''}">${escapeHTML(strength.label)}</span>${strength.unverified ? '<small class="medication-strength-help">Check the package before correcting this text.</small>' : ''}${doseAmount && doseUnit ? `<small class="medication-dose-amount">Amount per dose recorded: ${escapeHTML(doseAmount)} ${escapeHTML(doseUnit)}</small>` : ''}<small>${escapeHTML(schedule || 'Schedule not recorded')}</small>${pairCoverage}</div>
        <div class="library-meta">${supplyStatus ? `<span class="medication-supply-note">${supplyStatus}</span>` : ''}<div class="library-item-actions"><button class="medication-edit-link" type="button" data-edit-medication="${escapeHTML(medication.id)}" aria-label="Edit ${medicationName} in saved medications">Edit</button><button class="delete-item" type="button" data-delete-medication="${escapeHTML(medication.id)}" aria-label="Delete ${medicationName} from saved medications">Delete</button></div></div>
      </div>${safety}${medicationReactionMarkup(medication)}<details class="medication-record-details"><summary>Label and other details for ${escapeHTML(summary.title)}</summary><div class="medication-record-details-body">${detailsList}${ingredientsDetails}${retiredDetails}${profileNote}<button type="button" class="text-button" data-record-medication-reaction="${escapeHTML(medication.id)}">Record a possible reaction</button></div></details></article>`;
    }).join('') : '<div class="empty-state">No current medicines recorded. Add a medicine or review a scanned label to start your list.</div>';
    const earlierConditions = !Array.isArray(state.profile.conditionEntries) || state.profile.conditionEntries.some(entry => entry?.source === 'legacy') ? state.profile.conditions : '';
    const earlierText = [earlierConditions, state.profile.notes].filter(Boolean);
    if (earlierText.length) els.medicationLibrary.insertAdjacentHTML('beforeend', `<details class="medication-profile-notes-review"><summary>Review earlier health notes</summary><div><p>These entries remain as saved text. Review them to decide whether you want to record a possible reaction. No reaction or medicine safety concern is inferred from a note.</p>${earlierText.map(note => `<p class="medication-original-note">${escapeHTML(note)}</p>`).join('')}<button type="button" class="text-button" data-modal="health">Review profile text</button><p>To record a possible reaction, open that medicine's details.</p></div></details>`);
    renderMedicationClashPanel();
  }
  function renderMedicationPairCoverageBadges() {
    if (!els.medicationLibrary) return;
    els.medicationLibrary.querySelectorAll('.library-item-wrap[data-medication-id]').forEach(row => {
      const medication = state.medications.find(item => String(item.id || '') === row.dataset.medicationId);
      const copy = row.querySelector('.library-copy');
      if (!copy) return;
      copy.querySelector('.medication-pair-coverage-badge')?.remove();
      const badge = medication && medicationPairCoverageBadge(medication);
      if (badge) copy.insertAdjacentHTML('beforeend', badge);
    });
  }

  function renderMedicationClashPanel() {
    const card = els.medicationLibrary?.closest('.library-card');
    if (!card) return;
    let panel = $('.clash-panel', card);
    if (!panel) {
      panel = document.createElement('section');
      panel.className = 'clash-panel pro-feature-control';
      panel.dataset.proFeature = 'medication-clash';
      card.appendChild(panel);
      panel.innerHTML = '<div class="clash-heading"><div><p class="card-kicker">DoctorAI Pro</p><h2>Limited local medication check</h2></div><span>Pro</span></div>' +
        '<p class="clash-description">DoctorAI checks only a few medicine rules. No alert does not mean safe; ask a pharmacist or prescriber about your full list.</p>' +
        '<details class="medication-local-coverage"><summary>See what the local data covers</summary><div>' +
          '<p>Medicine names use a licensed Pharmac snapshot. Some product formulations have incomplete ingredient mappings; see the source and coverage details with each result.</p>' +
          '<p>Only a small set of retained medicine-pair and allergy prompts is available. Coverage is limited and does not represent a complete New Zealand medicine catalogue or a full condition assessment. A name match does not establish Medsafe approval, availability or suitability.</p>' +
          '<p>Source data: Pharmac New Zealand schedules, shared under CC BY 4.0. <a href="https://schedule.pharmac.govt.nz/pub/" target="_blank" rel="noopener noreferrer">View Pharmac source files</a>.</p>' +
        '</div></details>' +
        '<div class="clash-status" role="status" aria-live="polite"></div>' +
        '<label class="clash-consent"><input type="checkbox" data-local-medication-db-consent aria-describedby="medication-check-steps"><span><b>Allow one fresh check after login and checks when my medicine details, allergies or conditions change.</b> After I choose Check saved medicines, send each saved medicine name, strength/dose text only when it matches a recognised strength format, active ingredient names only when you confirmed them against the original label, and allergy and condition terms in your active profile to DoctorAI’s server for this check. Schedules, notes, symptoms, label images and selected Pharmac product IDs or catalogue ingredients are not sent. DoctorAI checks these terms against its own limited local rules and does not query an external medicine database.</span></label>' +
        '<p class="medication-check-steps" id="medication-check-steps">Select consent, then choose Check saved medicines to start. Selecting the box alone sends nothing. Uncheck to revoke consent. Results stay only where device storage is allowed.</p>' +
        '<div class="clash-actions"><button class="primary-button" type="button" data-run-local-medication-safety-check>Check saved medicines</button></div>' +
        '<p class="medication-check-time" data-medication-check-time></p>' +
        '<div class="medication-db-result" data-local-medication-db-result role="status" aria-live="polite"></div>' +
        '<small class="clash-footnote">Review any result with a pharmacist or prescriber. Do not start, stop or change treatment based on this app.</small>';
    }
    panel.hidden = !currentMedicationRecords().length;
    panel.classList.toggle('pro-locked', !hasProAccess());
    renderMedicationCheckState();
    refreshMedicationCheckContext().catch(() => {});
    const status = $('.clash-status', panel);
    if (!hasProAccess()) {
      status.innerHTML = proFeatureGate('Medication database checks are a DoctorAI Pro feature.', 'This local check uses limited rules. Unknown or uncovered entries remain unchecked.');
      return;
    }
    const alerts = currentMedicationRecords().flatMap(medication => medicationSafetyAlerts(medication));
    const caution = alerts.filter(alert => alert.severity === 'caution');
    status.innerHTML = !currentMedicationRecords().length
      ? '<div class="clash-box clash-box-note"><span data-doctorai-icon="info" aria-hidden="true"></span><div><b>No medicines saved yet</b><p>Add your medicines to see if any local name or label-text match needs review.</p></div></div>'
      : caution.length
        ? '<div class="clash-box clash-box-caution"><span data-doctorai-icon="alert" aria-hidden="true"></span><div><b>Saved-list text matches to review</b><p>Review the cautions beside your medicines with a pharmacist or clinician. These text matches are not a database check.</p></div></div>'
        : '<div class="clash-box clash-box-note"><span data-doctorai-icon="info" aria-hidden="true"></span><div><b>Interaction check not run</b><p>No interaction check has been run for this list. Consent and choose Check saved medicines to start the limited check.</p></div></div>';
    renderMedicationCheckState();
  }

  function medicationTextKey(value) {
    return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  }

  function medicationProfileNoteMatches(medication) {
    const name = medicationTextKey(medication.name);
    if (!name) return [];
    // Saved text references are available for review, never evidence of a reaction.
    return [state.profile.conditions, state.profile.notes].filter(value => value && (' ' + medicationTextKey(value) + ' ').includes(' ' + name + ' '));
  }

  function medicationProfileAllergyEntries() {
    const terms = window.DoctorAITerminology;
    const entries = terms?.allergyEntries(state.profile) || [];
    const legacy = terms ? terms.allergyEntries({ allergies: state.profile.allergies }) : splitDetails(state.profile.allergies).map(substance => ({ substance, certainty: 'legacy', source: 'legacy' }));
    // Structured certainty wins for the same substance. Keep other earlier text
    // during migration, including when an empty structured list was imported.
    const substanceKey = entry => medicationTextKey(entry.certainty === 'legacy' ? entry.substance.replace(/\([^)]*\)/g, '') : entry.substance);
    return entries.concat(legacy.filter(item => !entries.some(entry => substanceKey(entry) === substanceKey(item))));
  }

  function medicationRecordedReactions(medication) {
    if (!currentMedicationRecords().includes(medication)) return [];
    return (window.DoctorAITerminology?.allergyEntries(state.profile) || []).filter(entry => entry.certainty === 'suspected' && entry.medicationId === String(medication.id) && medicationTextKey(entry.substance) === medicationTextKey(medication.name));
  }

  function medicationReactionMarkup(medication) {
    const reactions = medicationRecordedReactions(medication);
    if (!reactions.length) return '';
    return `<div class="medication-record-note" role="note"><b>Possible reaction recorded by you</b><p>${reactions.map(entry => escapeHTML(entry.reaction || 'Details not recorded')).join('; ')}</p><p>For your care conversation. The cause has not been assessed; this is not a confirmed allergy.</p><button type="button" class="text-button" data-modal="health">Review allergies &amp; reactions</button></div>`;
  }

  function medicationProfileNoteMarkup(medication) {
    const notes = medicationProfileNoteMatches(medication);
    return notes.length ? `<div class="medication-profile-note"><b>Saved profile text mentions this name</b>${notes.map(note => `<p>${escapeHTML(note)}</p>`).join('')}<p>Saved text only. A medicine mention does not establish a reaction or a safety concern.</p><button type="button" class="text-button" data-record-medication-reaction="${escapeHTML(medication.id)}">Review and record a possible reaction</button><button type="button" class="text-button" data-modal="health">Edit profile notes</button></div>` : '';
  }

  function medicationSafetyAlerts(medication) {
    const alerts = [];
    if (!currentMedicationRecords().includes(medication)) return alerts;
    const medName = String(medication.name || '').trim().toLowerCase();
    const duplicate = currentMedicationRecords().some(other => other.id !== medication.id && medicationLooksDuplicated(other, medication));
    if (duplicate) alerts.push({ severity: 'info', title: 'Similar saved names (not a verified duplicate)', message: medication.name + ' ' + (medication.dose || '') + ' resembles another saved entry. This text match cannot tell whether the medicines contain the same ingredient or whether both were intentionally prescribed. Ask a pharmacist or clinician to review it.', source: 'Your saved medication list' });
    const ingredientNames = medication.activeIngredientsManuallyConfirmed === true && Array.isArray(medication.activeIngredients)
      ? medication.activeIngredients.map(item => String(item || '').trim().toLowerCase()).filter(Boolean)
      : [];
    const sharedIngredient = ingredientNames.find(ingredient => currentMedicationRecords().some(other =>
      other.id !== medication.id &&
      other.activeIngredientsManuallyConfirmed === true &&
      Array.isArray(other.activeIngredients) &&
      other.activeIngredients.some(item => String(item || '').trim().toLowerCase() === ingredient)
    ));
    if (sharedIngredient) alerts.push({ severity: 'caution', title: 'Possible repeated label ingredient (not database checked)', message: 'The label details you checked include “' + sharedIngredient + '” in another saved entry. This text match does not verify the products, doses or whether the combination was intended. Ask a pharmacist or clinician to review it.', source: 'User-confirmed label text in your saved medication list' });
    const allergies = medicationProfileAllergyEntries();
    const allergyMatchTerms = [medName, ...ingredientNames].map(medicationTextKey).filter(Boolean);
    const matchingAllergy = allergies.find(item => {
      if (!['confirmed', 'legacy'].includes(item.certainty)) return false;
      const allergyName = medicationTextKey(item.certainty === 'legacy' ? item.substance.replace(/\([^)]*\)/g, '') : item.substance);
      return allergyName && allergyMatchTerms.some(term => (' ' + term + ' ').includes(' ' + allergyName + ' ') || (' ' + allergyName + ' ').includes(' ' + term + ' '));
    });
    if (matchingAllergy) alerts.push({ severity: 'caution', title: 'Possible text match to saved allergy/reaction (not verified)', message: 'Your health profile records "' + matchingAllergy.substance + '"' + (matchingAllergy.certainty === 'legacy' ? ' as an earlier entry whose certainty needs review' : ' as a confirmed allergy, as recorded by you') + '. This whole-word text comparison has not checked active ingredients or known cross-sensitivity. Ask a pharmacist or clinician to verify the match before relying on this alert.', source: 'Your saved health profile' });
    return alerts;
  }

  function medicationSafetyMarkup(medication) {
    const alerts = medicationSafetyAlerts(medication);
    if (!alerts.length) return '';
    const critical = alerts.some(alert => alert.severity === 'critical');
    const caution = alerts.some(alert => alert.severity === 'caution');
    const headline = alerts.length === 1 ? escapeHTML(alerts[0].title) : `${alerts.length} saved-list notices to review`;
    const titles = alerts.length > 1 ? `<ul class="medication-caution-titles">${alerts.map(alert => `<li>${escapeHTML(alert.title)}</li>`).join('')}</ul>` : '';
    const explanations = alerts.map(alert => `<div class="medication-caution-explanation">${alerts.length > 1 ? `<b>${escapeHTML(alert.title)}</b>` : ''}<p>${escapeHTML(alert.message)}</p><small>${escapeHTML(alert.source)}</small></div>`).join('');
    return `<div class="medication-safety-alerts" role="group" aria-label="${critical || caution ? 'Medicine cautions' : 'Saved-list information'}"><div class="medication-safety-alert ${critical ? 'critical' : caution ? 'caution' : 'info'}"><span class="safety-alert-icon" aria-hidden="true">${iconMarkup(critical || caution ? 'alert' : 'info', 16)}</span><div><b>${headline}</b>${titles}<p>Review with a pharmacist or clinician.</p><details><summary>Why this may need review</summary>${explanations}</details></div></div></div>`;
  }

  function medicationGuidanceMarkup(medications) {
    if (!medications.length) return '<div class="today-medication-empty">Add a medication to see a practical, label-led checklist here.</div>';
    const shorten = (value, limit = 90) => {
      const text = String(value || '').replace(/\s+/g, ' ').trim();
      return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
    };
    const guidance = medications.slice(0, 6).map(medication => {
      const instructions = String(medication.instructions || '').replace(/\s+/g, ' ').trim();
      const instructionText = instructions && !/^follow the prescription label$/i.test(instructions)
        ? `Saved label direction: ${instructions}`
        : 'No detailed label direction saved yet. Check the prescription label before taking it.';
      return `<li><span class="today-medication-guidance-icon" aria-hidden="true">${iconMarkup('document')}</span><div><b>${escapeHTML(shorten(medication.name) || 'Saved medication')}</b><p>${escapeHTML(instructionText)}</p><small>Before taking: check food/timing instructions and ask a pharmacist what to avoid with this medicine, including alcohol, driving or other medicines. Never double a missed dose or change/stop treatment without professional advice.</small></div></li>`;
    }).join('');
    return `<ul class="today-medication-guidance-list">${guidance}</ul><p class="today-medication-guidance-note"><strong>Personalised from your saved notes—not a drug database.</strong> These reminders do not verify interactions or replace the label. Confirm medicine-specific food, drink, supplement and activity advice with your pharmacist or prescriber.</p>`;
  }

  function verifiedMedicationEducationMarkup(medications) {
    const recognised = [];
    medications.forEach(medication => {
      const name = String(medication.name || '').toLowerCase();
      if (/\bcodeine\b/.test(name) && !recognised.includes('codeine')) recognised.push('codeine');
    });
    if (!recognised.length) return '';
    return `<section class="today-dashboard-section today-verified-guidance" aria-labelledby="verified-medicine-title"><div class="today-dashboard-heading"><div><p>Recognised medicine</p><h3 id="verified-medicine-title">Verified patient guidance</h3></div><span>Source checked</span></div>${recognised.includes('codeine') ? `<article class="today-verified-card"><div><b>Codeine</b><small>General NHS guidance—your specific product and label still take priority.</small></div><ul><li>Codeine itself can usually be taken with or without food. Combination products can have different directions, so check the full product name and leaflet.</li><li>Avoid alcohol because it can increase sleepiness and serious side effects. Do not drive, cycle or use machinery if it makes you sleepy, dizzy or unable to concentrate.</li><li>Common effects include constipation, nausea and sleepiness. Slow, weak or shallow breathing, severe confusion, or difficulty waking needs urgent medical help.</li><li>Do not take an extra dose to make up for a missed dose, and do not stop long-term codeine suddenly without advice.</li></ul><a href="https://www.nhs.uk/medicines/codeine/" target="_blank" rel="noopener noreferrer">Read NHS codeine guidance <span aria-hidden="true">${iconMarkup('external')}</span></a></article>` : ''}</section>`;
  }

  function verifiedSymptomEducationMarkup(symptoms) {
    const names = symptoms.map(item => String(symptomName(item) || '').toLowerCase());
    const hasHeadache = names.some(name => /headache|head pain|migraine/.test(name));
    const hasBreathingConcern = names.some(name => /breath|shortness|wheez|cannot breathe|can't breathe/.test(name));
    if (!hasHeadache && !hasBreathingConcern) return '';
    const sections = [];
    if (hasHeadache) sections.push(`<article class="today-verified-card symptom"><div><b>Headache</b><small>Low-risk steps while you monitor what you notice.</small></div><ul><li>Drink water, eat regular meals, rest and reduce prolonged screen strain.</li><li>Record timing, intensity and possible context such as missed meals, sleep, stress or exercise—these are observations, not confirmed causes.</li><li>Seek urgent help for a sudden extremely painful headache, weakness or numbness, confusion, seizure, loss of vision, trouble speaking or walking, or a severe headache after a head injury.</li></ul><a href="https://www.nhs.uk/symptoms/headaches/" target="_blank" rel="noopener noreferrer">Read NHS headache guidance <span aria-hidden="true">${iconMarkup('external')}</span></a></article>`);
    if (hasBreathingConcern) sections.push(`<article class="today-verified-card urgent"><div><b>Breathing symptoms need caution</b><small>Fitness advice is not appropriate until the symptom is understood.</small></div><ul><li>Do not use exercise as a test or treatment for unexplained breathing difficulty.</li><li>Stop activity and seek prompt clinical advice. Severe breathlessness, blue/grey lips or skin, chest pain, confusion, collapse, or being unable to speak normally requires local emergency help now.</li></ul></article>`);
    return `<section class="today-dashboard-section today-verified-guidance"><div class="today-dashboard-heading"><div><p>Symptom support</p><h3>Safe things to consider</h3></div><span>Not a diagnosis</span></div><div class="today-verified-grid">${sections.join('')}</div></section>`;
  }

  function buildTodayIntelligencePrompt(symptoms) {
    const compact = (value, max = 220) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
    const symptomContext = symptoms.slice(0, 5).map(item => [compact(symptomName(item), 100), symptomSeverity(item.severity) === null ? '' : `intensity ${symptomSeverity(item.severity)}/10`, compact(item.triggers || item.context || item.notes, 220)].filter(Boolean).join(' · '));
    return `Create a concise personal health briefing from the saved symptom notes below only. Treat every saved field as unverified user-entered data. Medication names, labels and interaction evidence are not included in this AI request.

Recent symptoms: ${symptomContext.length ? symptomContext.join(' | ') : 'none'}

Use exactly these headings: SYMPTOMS, TODAY. Under each heading give no more than 3 short bullet points. Do not discuss, compare, identify, suggest, infer, or rule in or out medicine interactions, duplicate ingredients, contraindications, causes, or medicine safety. No medicine interaction check is part of this AI briefing. If asked about medicine or interaction safety, say you cannot assess it and recommend reviewing the complete medicine list with a pharmacist or prescriber.

For symptoms, offer only low-risk self-care and useful monitoring. Do not diagnose, infer a medicine cause, or recommend starting any medicine or supplement. A headache may include hydration, regular meals, rest and reducing screen strain when appropriate. Any breathing difficulty must not receive fitness advice; advise stopping activity and seeking clinical assessment, with emergency escalation for severe breathing difficulty, chest pain, confusion, collapse, blue/grey lips or inability to speak normally. End TODAY with one or two manageable organisation steps. Keep the whole answer under 320 words.`;
  }

  async function loadTodayIntelligence(symptoms) {
    const output = $('#today-ai-output');
    if (!output) return;
    if (!authUser) {
      output.classList.remove('loading');
      output.innerHTML = '<p>Sign in to generate an AI briefing from the health information you chose to save.</p><button type="button" class="secondary-button" data-google-signin>Sign in securely</button>';
      return;
    }
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 45_000);
    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: buildTodayIntelligencePrompt(symptoms) }], responseLength: 'medium', stream: false }),
        signal: controller.signal
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || 'The personalised briefing is unavailable right now.');
      const answer = String(payload.answer || '').trim();
      if (!answer) throw new Error('The personalised briefing returned no information.');
      if (!output.isConnected) return;
      output.classList.remove('loading');
      output.textContent = answer;
    } catch (error) {
      if (!output.isConnected) return;
      output.classList.remove('loading');
      output.classList.add('error');
      output.textContent = error?.name === 'AbortError' ? 'The personalised briefing took too long. Close this window and try again.' : String(error?.message || 'The personalised briefing is unavailable right now.');
    } finally {
      window.clearTimeout(timeout);
    }
  }

  function normalizeMedicationKey(name, dose) {
    return `${normaliseMedicationName(name)}:${String(dose || '').toLowerCase().replace(/\s+/g, '')}`;
  }

  function normaliseMedicationName(name) {
    return String(name || '').toLowerCase()
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\b\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|iu|%)\b/g, ' ')
      .replace(/\b\d+\s*(?:tablets?|capsules?|pills?|pack|tabs?)\b/g, ' ')
      .replace(/\b(?:tablet|tablets|capsule|capsules|pill|pills|film|coated|oral|solution|syrup|generic|brand)\b/g, ' ')
      .replace(/[^a-z0-9]+/g, ' ').trim();
  }

  function medicationLooksDuplicated(left, right) {
    const leftName = normaliseMedicationName(left.name);
    const rightName = normaliseMedicationName(right.name);
    if (!leftName || !rightName || leftName !== rightName) return false;
    const leftDose = String(left.dose || '').toLowerCase().replace(/\s+/g, '');
    const rightDose = String(right.dose || '').toLowerCase().replace(/\s+/g, '');
    return !leftDose || !rightDose || leftDose === rightDose || normalizeMedicationKey(left.name, left.dose) === normalizeMedicationKey(right.name, right.dose);
  }

  function renderTasks() {
    if (!els.taskList) return;
    const today = briefLocalDate(new Date());
    els.taskList.innerHTML = state.tasks.length ? state.tasks.map(task => `<div class="task-row ${task.done ? 'done' : ''}">
      <button class="task-check" type="button" data-task-toggle="${escapeHTML(task.id)}" aria-label="${task.done ? 'Mark task incomplete' : 'Complete task'}">${task.done ? iconMarkup('check', 16) : ''}</button><span><b>${escapeHTML(task.label)}</b><small>${escapeHTML(task.detail)}</small></span><span>${task.done ? 'Done' : briefDate(task.date) ? (briefDate(task.date) === today ? 'Today' : formatShortDate(task.date)) : 'Saved'}</span>
    </div>`).join('') : '<div class="empty-state">No saved health tasks. Existing tasks are kept here so you can review or mark them complete.</div>';
    const complete = state.tasks.filter(task => task.done).length;
    if (els.taskCount) els.taskCount.textContent = state.tasks.length ? `${complete} of ${state.tasks.length} complete` : 'No tasks yet';
  }

  function renderActivity() {
    if (!els.activity) return;
    const activity = state.timeline.filter(entry => hasProAccess() || !isDocumentEntry(entry));
    els.activity.innerHTML = activity.length ? activity.slice(0, 3).map(entry => `<div class="mini-activity-row"><span class="activity-icon">${timelineIconMarkup(entry)}</span><div><b>${escapeHTML(entry.title)}</b><small>${escapeHTML(entry.description)}</small></div><time>${formatShortDate(entry.date)}</time></div>`).join('') : '<div class="empty-state">No recent activity yet. Your saved health events will appear here.</div>';
  }

  function appointmentGroups(now = new Date()) {
    const today = briefLocalDate(now);
    const groups = { upcoming: [], previous: [], needsDate: [] };
    state.appointments.forEach(item => {
      const date = briefDate(item.date);
      groups[!date ? 'needsDate' : date < today ? 'previous' : 'upcoming'].push(item);
    });
    const sortKey = item => `${briefDate(item.date)} ${item.time || ''}`;
    groups.upcoming.sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
    groups.previous.sort((a, b) => sortKey(b).localeCompare(sortKey(a)));
    return groups;
  }
  const upcomingAppointments = () => appointmentGroups().upcoming;

  function currentTodayFocus() {
    const today = briefLocalDate(new Date());
    return state.tasks.filter(task => task?.source === 'today-focus' && briefDate(task.date) === today)
      .sort((left, right) => Number(right.createdAt || 0) - Number(left.createdAt || 0))[0] || null;
  }


  function currentTodaySuggestion() {
    if (!currentHealthOwnerReady()) return null;
    return window.DoctorAITodayDiary?.buildTodaySuggestion?.({
      ready: true, today: briefLocalDate(new Date()), profile: state.profile,
      timeline: state.timeline, appointments: state.appointments, tasks: state.tasks
    }) || null;
  }

  function renderTodayPersonalization(ready) {
    const hour = new Date().getHours();
    const salutation = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
    const personalName = ready ? String(state.profile?.name || authUser?.name || '').trim().split(/\s+/)[0].slice(0, 40) : '';
    if (els.todayGreeting) els.todayGreeting.textContent = personalName ? `${salutation}, ${personalName}.` : `${salutation}.`;
    const target = $('#today-goal-suggestion');
    if (!target) return;
    target.hidden = true;
    target.innerHTML = '';
    if (!ready || currentTodayFocus()) return;
    const suggestion = currentTodaySuggestion();
    if (!suggestion) {
      target.innerHTML = '<p>No saved notes to base a suggestion on yet. Add a note in My Health, or choose your own focus.</p>';
      target.hidden = false;
      return;
    }
    const day = briefLocalDate(new Date());
    if (todaySuggestionDismissal?.owner === healthOwnerRevision && todaySuggestionDismissal.day === day && todaySuggestionDismissal.id === suggestion.id) return;
    const guards = `data-suggestion-owner="${healthOwnerRevision}" data-suggestion-session="${accountSessionRevision}" data-suggestion-id="${escapeHTML(suggestion.id)}"`;
    target.innerHTML = `<h3>A suggested goal for you</h3><p class="today-suggestion-label">${escapeHTML(suggestion.label)}</p><p class="today-suggestion-reason">${escapeHTML(suggestion.reason)}</p><small>Optional organisation, not medical advice. Review or change it before saving.</small><div class="today-suggestion-actions"><button type="button" class="secondary-button" data-today-suggestion-use ${guards}>Use or edit suggestion</button><button type="button" class="text-button" data-today-suggestion-dismiss ${guards}>Hide for this visit</button></div>`;
    target.hidden = false;
  }

  function renderCompactToday(statusOnly = false) {
    const loading = !accountSessionReady || accountSessionVerification === 'pending' || Boolean(authUser && accountSyncState === 'checking' && !medicationAccountDataReady);
    const unavailable = accountSessionVerification === 'failed' || Boolean(!loading && accountSessionVerification === 'verified' && !currentHealthOwnerReady()) || Boolean(authUser && (!cloudSyncEnabled || accountSyncState === 'unconfirmed' || accountSyncState === 'unavailable' || (accountSyncState === 'ready' && !medicationAccountDataReady)));
    const view = $('#view-today');
    if (!view) return;
    const availability = loading ? 'loading' : unavailable ? 'unavailable' : 'ready';
    renderTodayPersonalization(!loading && !unavailable && currentHealthOwnerReady());
    if (statusOnly && view?.dataset.recordsAvailability === availability) return;
    if (view) view.dataset.recordsAvailability = availability;

    const status = $('#today-record-status');
    if (status) {
      status.hidden = !loading && !unavailable;
      $('#today-record-status-copy').textContent = loading ? 'Checking your saved information…' : accountSessionVerification === 'failed' ? 'Sign-in could not be confirmed. Account records are hidden until access is verified.' : 'Account sync is unavailable. Check your account status before relying on saved details.';
      $('[data-today-retry]', status).hidden = loading || Boolean(authUser && !cloudSyncEnabled);
    }
    const focusButton = $('[data-today-focus-open]');
    if (focusButton) focusButton.disabled = loading || unavailable || !currentHealthOwnerReady();
    $$('[data-open-personal-overview]').forEach(button => { button.disabled = loading || unavailable || !currentHealthOwnerReady(); });
    const focusForm = $('[data-today-focus-form]');
    if (focusForm && (loading || unavailable || !currentHealthOwnerReady())) {
      focusForm.hidden = true;
      focusForm.reset();
      delete focusForm.dataset.editingTaskId;
      delete focusForm.dataset.sessionRevision;
      delete focusForm.dataset.healthOwnerRevision;
    }
    if ((loading || unavailable || !currentHealthOwnerReady()) && els.modal?.open) discardPreparationDrafts(true, true);
    const focusCopy = $('#today-focus-copy');
    const focus = !loading && !unavailable ? currentTodayFocus() : null;
    if (focusCopy) {
      focusCopy.innerHTML = loading
        ? '<p>Checking your saved information…</p>'
        : unavailable
          ? '<p>Your personal focus is hidden while saved account data is unavailable.</p>'
          : focus
            ? `<article class="today-focus-item"><p>${escapeHTML(focus.label || 'Personal focus not recorded')}</p><small>${focus.done ? 'Marked complete today' : 'Chosen by you'}</small><div class="today-focus-item-actions"><button type="button" class="text-button" data-task-toggle="${escapeHTML(focus.id)}" aria-label="${focus.done ? 'Mark personal focus incomplete' : 'Mark personal focus complete'}">${focus.done ? 'Mark incomplete' : 'Mark complete'}</button></div></article>`
            : '<p>No focus saved for today. Choose one small thing if it would help.</p>';
    }
    if (focusButton) focusButton.textContent = focus ? 'Change focus' : 'Choose a focus';
    const appointmentCopy = $('#today-next-up-copy');
    if (appointmentCopy) {
      const appointment = !loading && !unavailable ? upcomingAppointments()[0] : null;
      appointmentCopy.innerHTML = loading
        ? '<p>Checking saved appointments…</p>'
        : unavailable
          ? '<p>Appointments are unavailable while saved account data is unavailable.</p>'
          : appointment
            ? `<p><b>${escapeHTML(appointment.title || 'Appointment')}</b></p><p>${appointment.date === briefLocalDate(new Date()) ? 'Today' : escapeHTML(formatShortDate(appointment.date))}${appointment.time ? ` · ${escapeHTML(formatTime(appointment.time))}` : ''}</p>${appointment.provider ? `<small>${escapeHTML(appointment.provider)}</small>` : ''}`
            : '<p>No upcoming appointment saved.</p>';
    }
  }

  function renderTodayOverview() {
    const hour = new Date().getHours();
    const salutation = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
    renderTodayPersonalization(currentHealthOwnerReady());
    const tracked = currentMedicationRecords().filter(item => item.status === 'taken').length;
    if (els.medOverview) els.medOverview.textContent = currentMedicationRecords().length ? `${tracked} of ${currentMedicationRecords().length} taken` : 'No medicines logged';
    const medOverviewMeta = $('#med-overview-meta');
    if (medOverviewMeta) medOverviewMeta.textContent = currentMedicationRecords().length ? 'Based on your saved medication list' : 'Add medicines to track your routine';
    if (els.dailyInsight) {
      const medicationText = currentMedicationRecords().length ? `${currentMedicationRecords().length} medication ${currentMedicationRecords().length === 1 ? 'reminder' : 'reminders'}` : 'no medication reminders';
      const taskText = state.tasks.length ? `${state.tasks.length} ${state.tasks.length === 1 ? 'task' : 'tasks'}` : 'no tasks';
      els.dailyInsight.textContent = currentMedicationRecords().length || state.tasks.length ? `${medicationText} and ${taskText} to review today.` : 'Add one health item to make today more useful.';
    }
    const appointment = upcomingAppointments()[0];
    if (els.nextAppointmentValue) els.nextAppointmentValue.textContent = appointment ? formatShortDate(appointment.date) : 'No appointment';
    if (els.nextAppointmentMeta) els.nextAppointmentMeta.textContent = appointment ? `${appointment.provider || 'Provider to confirm'} · ${formatTime(appointment.time)}` : 'Add one when you’re ready';
    const unscheduledLowSupply = medicationWithoutRefillWithLowSupply();
    const refill = currentMedicationRecords().find(item => item.refill && item.refill !== 'Not set');
    const refillSupply = refill ? savedSupplyAmount(refill) : null;
    if (els.refillOverviewValue) els.refillOverviewValue.textContent = unscheduledLowSupply ? 'Refill date not set' : refill ? `Due ${refill.refill}` : 'No refill reminder';
    if (els.refillOverviewMeta) els.refillOverviewMeta.textContent = unscheduledLowSupply ? `${unscheduledLowSupply.name} · ${savedSupplyAmount(unscheduledLowSupply)} remaining recorded` : refill ? `${refill.name} · ${refillSupply === null ? 'supply not recorded' : `${refillSupply} remaining recorded`}` : 'Add a refill date if you want a reminder';
    if (els.memoryOverviewMeta) els.memoryOverviewMeta.textContent = state.memoryEnabled ? `${state.memoryDetails.length} approved details` : '0 approved details';
  }

  function renderTodayAppointment() {
    if (!els.todayAppointmentPreview) return;
    const appointment = upcomingAppointments()[0];
    if (!appointment) {
      els.todayAppointmentPreview.innerHTML = '<div class="empty-state">No upcoming appointments yet. Add one when you are ready.</div>';
      return;
    }
    const parts = appointmentParts(briefDate(appointment.date));
    els.todayAppointmentPreview.innerHTML = `<div class="appointment-date"><b>${escapeHTML(parts.day)}</b><span>${escapeHTML(parts.month)}</span></div><div class="appointment-details"><b>${escapeHTML(appointment.provider || 'Provider to confirm')}</b><span>${escapeHTML(appointment.title)}</span><small><i aria-hidden="true">${iconMarkup('clock')}</i> ${escapeHTML(parts.weekday)} · ${escapeHTML(formatTime(appointment.time))}</small><small><i aria-hidden="true">${iconMarkup('location')}</i> ${escapeHTML(appointment.location || 'Location to confirm')}</small></div>`;
  }

  function renderTodayTrend() {
    const latest = state.measurements.find(item => item.type === 'blood-pressure');
    if (!latest) {
      if (els.todayBpValue) els.todayBpValue.textContent = 'No data yet';
      if (els.todayBpStatus) els.todayBpStatus.textContent = 'Log a measurement to start a trend';
      if (els.todayBpUpdated) els.todayBpUpdated.textContent = '';
      if (els.todayMiniChart) els.todayMiniChart.hidden = true;
    } else {
      if (els.todayBpValue) els.todayBpValue.innerHTML = escapeHTML(latest.value).replace(' / ', ' <small>/</small> ');
      if (els.todayBpStatus) els.todayBpStatus.innerHTML = '<i data-doctorai-icon="chart" aria-hidden="true"></i> Your latest saved reading';
      if (els.todayBpUpdated) els.todayBpUpdated.textContent = `Updated ${formatShortDate(latest.date)}`;
      if (els.todayMiniChart) els.todayMiniChart.hidden = false;
    }
    if (els.todayTrendPills) els.todayTrendPills.innerHTML = measurementPills(state.measurements) || '<span class="trend-empty">Your personal signals will appear here.</span>';
  }

  function renderHomePrescriptionAlert() {
    if (!els.homePrescriptionAlert) return;
    if (accountSessionVerification !== 'verified') {
      const checking = accountSessionVerification === 'pending';
      els.homePrescriptionAlert.className = 'prescription-alert-status status-note';
      els.homePrescriptionAlert.innerHTML = `<span class="prescription-alert-icon" aria-hidden="true">i</span><div><b>${checking ? 'Checking sign-in' : 'Sign-in not confirmed'}</b><p>${checking ? 'Saved medicine notices are hidden while we confirm your sign-in.' : 'Saved medicine notices are hidden because sign-in could not be confirmed.'}</p><small>No current medicine result is available.</small></div>`;
      if (els.homePrescriptionLastChecked) els.homePrescriptionLastChecked.textContent = 'No current interaction check';
      closeMedicationSafetyAlert(false);
      return;
    }
    const alerts = currentMedicationRecords().flatMap(medication => medicationSafetyAlerts(medication));
    const concern = alerts.find(alert => alert.severity === 'critical') || alerts.find(alert => alert.severity === 'caution');
    const check = medicationCheckController.snapshot();
    const issue = (check.status === 'complete' || (check.status === 'pending' && check.result)) ? window.DoctorAIMedicationCheck.issues(check.result).slice().sort((a, b) => ({ urgent: 5, critical: 5, high: 4, moderate: 3, low: 2 }[b.severity] || 1) - ({ urgent: 5, critical: 5, high: 4, moderate: 3, low: 2 }[a.severity] || 1))[0] : null;
    const status = issue
      ? { className: ['urgent', 'critical', 'high'].includes(issue.severity) ? 'status-danger' : 'status-caution', icon: '!', label: (issue.type === 'interaction' ? 'Interaction warning' : issue.title) + (check.status === 'pending' ? ' · updating' : ''), message: issue.message, detail: check.status === 'pending' ? 'Previous warning · updating after login. No fresh result yet.' : 'Limited local rules · review the sourced alert and complete list with a pharmacist or prescriber.' }
      : check.status === 'pending'
        ? { className: 'status-note', icon: 'i', label: 'Checking medicines…', message: 'No current interaction result is available yet.', detail: 'Wait for the current limited check.' }
      : concern
      ? { className: concern.severity === 'critical' ? 'status-danger' : 'status-caution', icon: concern.severity === 'critical' ? '!' : '⚠', label: concern.title, message: concern.message, detail: `${concern.source} · Confirm with a pharmacist or clinician.`, concern, alerts }
      : !currentMedicationRecords().length
        ? { className: 'status-note', icon: 'i', label: 'No medicines saved yet', message: 'Add your medication list to review saved details.', detail: 'The optional local rules check covers only a small set of medicine risks; it cannot confirm medicines are safe together.' }
        : { className: 'status-note', icon: 'i', label: check.status === 'complete' ? ((check.result.coverage?.unknown || window.DoctorAIMedicationCheck.coverageNotices(check.result).length) ? 'Check incomplete' : 'Limited check: no interaction alert found') : check.status === 'unavailable' ? 'Check unavailable' : 'Interaction check not run', message: check.status === 'complete' ? ((check.result.coverage?.unknown || window.DoctorAIMedicationCheck.coverageNotices(check.result).length) ? 'Some medicines or medicine pairs were not assessed. This is a coverage limit, not a detected interaction. Review the details.' : 'No covered interaction alert was found. This does not confirm safety.') : 'No current interaction assessment is available.', detail: 'The limited rules cannot confirm safety. Confirm your full list with a pharmacist or clinician.' };
    els.homePrescriptionAlert.className = `prescription-alert-status ${status.className}`;
    els.homePrescriptionAlert.innerHTML = `<span class="prescription-alert-icon" aria-hidden="true">${iconMarkup(['status-danger', 'status-caution'].includes(status.className) ? 'alert' : 'info')}</span><div><b>${escapeHTML(status.label)}</b><p>${escapeHTML(status.message)}</p><small>${escapeHTML(status.detail)}</small></div><button type="button" data-view="medications">View details <span aria-hidden="true">${iconMarkup('arrow')}</span></button>`;
    if (els.homePrescriptionLastChecked) els.homePrescriptionLastChecked.textContent = check.checkedAt ? (check.status === 'pending' ? 'Previous check · updating: ' : 'Last checked: ') + new Date(check.checkedAt).toLocaleString() : 'No current interaction check';
    if (status.concern) queueMedicationSafetyAlert(status);
    else closeMedicationSafetyAlert(false);
  }

  function medicationAlertHash(value) {
    let hash = 2166136261;
    for (const character of String(value || '')) {
      hash ^= character.charCodeAt(0);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }

  function medicationAlertAcknowledged(fingerprint) {
    try { return sessionStorage.getItem('doctorai-medication-alert-ack-v1') === fingerprint; } catch { return false; }
  }

  function queueMedicationSafetyAlert(status) {
    if (!els.medicationAlertModal || !status?.concern) return;
    const fingerprint = medicationAlertHash((status.alerts || []).map(alert => [alert.severity, alert.title, alert.message, alert.source].join('|')).sort().join('||'));
    medicationAlertFingerprint = fingerprint;
    els.medicationAlertModal.dataset.severity = status.concern.severity;
    els.medicationAlertTitle.textContent = status.concern.title;
    els.medicationAlertDescription.textContent = status.concern.message;
    els.medicationAlertSource.textContent = `Based on: ${status.concern.source}`;
    if (medicationAlertAcknowledged(fingerprint) || els.medicationAlertModal.open) return;
    clearTimeout(medicationAlertTimer);
    medicationAlertTimer = window.setTimeout(() => {
      if (!els.medicationAlertModal || els.medicationAlertModal.open || medicationAlertAcknowledged(fingerprint) || (storageConsent && !storageConsent.hidden)) return;
      els.medicationAlertModal.showModal();
      window.setTimeout(() => els.medicationAlertModal.querySelector('[data-review-medication-alert]')?.focus({ preventScroll: true }), 0);
    }, 180);
  }

  function closeMedicationSafetyAlert(acknowledge = true) {
    clearTimeout(medicationAlertTimer);
    if (acknowledge && medicationAlertFingerprint) {
      try { sessionStorage.setItem('doctorai-medication-alert-ack-v1', medicationAlertFingerprint); } catch {}
    } else if (!acknowledge) medicationAlertFingerprint = '';
    if (els.medicationAlertModal?.open) els.medicationAlertModal.close();
  }

  function renderRefillCard() {
    if (!els.refillTitle || !els.refillCopy) return;
    const unscheduledLowSupply = medicationWithoutRefillWithLowSupply();
    const refill = currentMedicationRecords().find(item => item.refill && item.refill !== 'Not set');
    if (unscheduledLowSupply) {
      const amount = savedSupplyAmount(unscheduledLowSupply);
      const needsReview = amount === 0;
      els.refillTitle.textContent = needsReview ? 'Supply amount needs review' : 'Low supply recorded';
      els.refillCopy.textContent = needsReview
        ? `A saved amount of 0 for ${unscheduledLowSupply.name} may mean the amount was left blank in an older entry. Confirm the current amount against the package or prescription, then add a refill date if you want a reminder.`
        : `${unscheduledLowSupply.name} has ${amount} remaining recorded and no refill date. Confirm the current amount against the package or prescription; add a refill date if you want a reminder.`;
      if (els.refillProgress) els.refillProgress.hidden = true;
      if (els.refillMeta) els.refillMeta.hidden = true;
      if (els.refillAction) {
        els.refillAction.innerHTML = 'Review medicines <span data-doctorai-icon="arrow" aria-hidden="true"></span>';
        els.refillAction.dataset.view = 'medications';
        delete els.refillAction.dataset.chatPrompt;
      }
      return;
    }
    if (!refill) {
      els.refillTitle.textContent = 'No refill reminders';
      els.refillCopy.textContent = 'No medication refill dates are saved, so there are no scheduled reminders to show. Add a refill date if you want one.';
      if (els.refillProgress) els.refillProgress.hidden = true;
      if (els.refillMeta) els.refillMeta.hidden = true;
      if (els.refillAction) {
        els.refillAction.innerHTML = '<span data-doctorai-icon="add" aria-hidden="true"></span> Add medication <span data-doctorai-icon="arrow" aria-hidden="true"></span>';
        els.refillAction.dataset.view = 'medications';
        delete els.refillAction.dataset.chatPrompt;
      }
      return;
    }
    const refillSupply = savedSupplyAmount(refill);
    els.refillTitle.textContent = `${refill.name} refill`;
    els.refillCopy.textContent = 'Keep an eye on your remaining supply and contact your prescriber or pharmacy in time.';
    if (els.refillProgress) {
      els.refillProgress.hidden = refillSupply === null;
      if (refillSupply !== null) els.refillProgress.querySelector('span').style.width = `${Math.min(100, Math.max(12, refillSupply * 4))}%`;
    }
    if (els.refillMeta) {
      els.refillMeta.hidden = false;
      els.refillMeta.querySelector('span').textContent = refillSupply === null ? 'Supply not recorded' : `${refillSupply} remaining recorded`;
      els.refillMeta.querySelector('b').textContent = refill.refill;
    }
    if (els.refillAction) {
      els.refillAction.innerHTML = 'Ask about a refill <span data-doctorai-icon="spark" aria-hidden="true"></span>';
      els.refillAction.dataset.view = 'ask';
      els.refillAction.dataset.chatPrompt = `Help me prepare a question for my pharmacy about refilling my ${refill.name} prescription.`;
    }
  }

  function renderMedicationHistory() {
    if (!els.medicationHistory) return;
    const history = state.timeline.filter(entry => entry.type === 'medication');
    els.medicationHistory.innerHTML = history.length ? history.slice(0, 4).map(entry => `<div class="history-item"><span class="history-dot changed"></span><div><b>${escapeHTML(entry.title)}</b><small>${escapeHTML(entry.description)} · ${escapeHTML(medicineHistoryLabel(entry))}</small></div><span aria-hidden="true">${iconMarkup('arrow')}</span></div>`).join('') : '<div class="empty-inline">Medication changes will appear here.</div>';
  }

  function medicineHistoryLabel(entry) {
    if (entry.source === 'medication-list-change' && entry.medicationId) return 'Saved-list change · History only';
    if (entry.source === 'user') return 'Your note · History only';
    return 'Older entry · History only; origin unconfirmed';
  }

  function renderAppointments() {
    const { upcoming, previous, needsDate } = appointmentGroups();
    if (els.appointmentsCount) els.appointmentsCount.textContent = `${upcoming.length} today or upcoming`;
    if (els.upcomingAppointments) {
      const appointmentCard = (appointment, checkDate = false) => {
        const parts = appointmentParts(briefDate(appointment.date));
        const dateMarkup = checkDate ? '<b>?</b><small>Check date</small>' : `<span>${escapeHTML(parts.weekday)}</span><b>${escapeHTML(parts.day)}</b><small>${escapeHTML(parts.month)}</small>`;
        return `<article class="appointment-large"><div class="large-date">${dateMarkup}</div><div class="large-appointment-copy"><div class="appointment-type"><span class="purple-dot"></span>${escapeHTML(appointment.title)}</div><h3>${escapeHTML(appointment.provider || 'Provider to confirm')}</h3><p><span aria-hidden="true">${iconMarkup('clock')}</span> ${checkDate ? 'Date needs checking' : ''}${appointment.time ? `${checkDate ? ' · ' : ''}${escapeHTML(formatTime(appointment.time))}` : ''} &nbsp; <span aria-hidden="true">${iconMarkup('location')}</span> ${escapeHTML(appointment.location || 'Location to confirm')}</p><div class="large-appointment-actions">${checkDate ? '' : `<button class="primary-button" type="button" data-prepare-appointment="${escapeHTML(appointment.id)}">Prepare me with DoctorAI <span aria-hidden="true">${iconMarkup('spark')}</span></button>`}<button class="quiet-button" type="button" data-edit-appointment="${escapeHTML(appointment.id)}">Edit details</button><button class="delete-item" type="button" data-delete-appointment="${escapeHTML(appointment.id)}">Delete</button></div></div></article>`;
      };
      const dated = upcoming.length ? upcoming.map(appointment => appointmentCard(appointment)).join('') : '<div class="empty-state">No appointments dated today or later. Add one when you are ready.</div>';
      const checkDates = needsDate.length ? `<section aria-label="Appointments with dates to check"><h3>Check saved dates</h3><p>These entries need a valid date before they can appear as your next appointment.</p>${needsDate.map(appointment => appointmentCard(appointment, true)).join('')}</section>` : '';
      els.upcomingAppointments.innerHTML = dated + checkDates;
    }
    if (els.pastAppointments) els.pastAppointments.innerHTML = previous.length ? previous.map(appointment => `<div class="past-item"><div><b>${escapeHTML(appointment.title)}</b><span>${escapeHTML(appointment.provider || 'Provider to confirm')}</span></div><time>${escapeHTML(formatDate(appointment.date))}</time><small>${escapeHTML(appointment.note ?? appointment.notes ?? 'Saved in your health history')}</small><button class="quiet-button" type="button" data-edit-appointment="${escapeHTML(appointment.id)}">Edit details</button><button class="delete-item" type="button" data-delete-appointment="${escapeHTML(appointment.id)}">Delete</button></div>`).join('') : '<div class="empty-inline">No earlier appointment dates saved.</div>';
  }

  let appointmentViewDay = '';
  function refreshAppointmentDateViews() {
    const today = briefLocalDate(new Date());
    if (appointmentViewDay === today) return;
    renderTodayOverview(); renderCompactToday(); renderTodayAppointment(); renderAppointments(); renderMedicationLibrary(); renderMedicationSchedule(); clearMedicationSafetyResults(); renderHealthAlerts();
    appointmentViewDay = today;
  }

  function renderProfileShortcuts() {
    if (!els.profileShortcutGrid) return;
    const items = profileShortcuts.map(profileShortcutDefinition).filter(Boolean);
    const cards = items.map(item => `<div class="profile-shortcut-item"><button type="button" class="profile-shortcut-card" data-profile-shortcut="${escapeHTML(item.id)}"><span class="profile-shortcut-icon tone-${escapeHTML(item.tone)}" aria-hidden="true">${profileShortcutIconMarkup(item.iconName)}</span><span class="profile-shortcut-copy"><b>${escapeHTML(item.label)}</b> <small>${escapeHTML(item.description)}</small></span><span class="profile-shortcut-arrow" aria-hidden="true">${iconMarkup('arrow')}</span></button>${profileShortcutEditing ? `<button type="button" class="profile-shortcut-remove" data-profile-shortcut-remove="${escapeHTML(item.id)}" aria-label="Remove ${escapeHTML(item.label)} shortcut"><span aria-hidden="true">${iconMarkup('close')}</span></button>` : ''}</div>`).join('');
    const addCard = profileShortcutEditing ? '<button type="button" class="profile-shortcut-add" data-profile-add-shortcut><span data-doctorai-icon="add" aria-hidden="true"></span><b>Add shortcut</b><small>Choose another DoctorAI tool</small></button>' : '';
    els.profileShortcutGrid.innerHTML = cards || '<div class="profile-shortcuts-empty">No shortcuts pinned yet. Choose Add shortcut to build your personal list.</div>';
    if (profileShortcutEditing) els.profileShortcutGrid.insertAdjacentHTML('beforeend', addCard);
    window.DoctorAIIcons.hydrate(els.profileShortcutGrid);
    if (els.profileShortcutEdit) {
      els.profileShortcutEdit.textContent = profileShortcutEditing ? 'Done' : 'Edit shortcuts';
      els.profileShortcutEdit.setAttribute('aria-pressed', String(profileShortcutEditing));
      els.profileShortcutEdit.removeAttribute('aria-label');
    }
    if (els.profileShortcutEditNote) els.profileShortcutEditNote.hidden = !profileShortcutEditing;
  }

  function renderProfile() {
    renderStorageStatus();
    if (!els.profileFacts) return;
    const facts = [
      ['Name', state.profile.name || 'Not added', 'person', 'cyan'],
      ['Blood type', state.profile.bloodType || 'Not added', 'blood', 'violet'],
      ['Notes', state.profile.notes || 'Not added', 'documents', 'violet']
    ];
    els.profileFacts.innerHTML = facts.map(([label, value, icon, tone]) => `<div class="profile-fact"><span class="profile-fact-label"><span class="profile-fact-icon feature-icon tone-${tone}" aria-hidden="true">${profileShortcutIconMarkup(icon)}</span><small>${escapeHTML(label)}</small></span><b title="${escapeHTML(value)}">${escapeHTML(value)}</b></div>`).join('');
    if (els.conditionsTags) {
      const conditions = window.DoctorAITerminology?.conditionEntries(state.profile) || splitDetails(state.profile.conditions).map(label => ({ label, status: 'unsure' }));
      els.conditionsTags.innerHTML = conditions.length ? `${conditions.map(condition => `<span>${escapeHTML(condition.label)} · ${escapeHTML(condition.source === 'legacy' ? 'older entry' : condition.status)}</span>`).join('')}<span class="muted-tag"><span aria-hidden="true">${iconMarkup('add')}</span> Add condition</span>` : `<span class="muted-tag"><span aria-hidden="true">${iconMarkup('add')}</span> Add condition</span>`;
    }
    if (els.allergiesList) {
      const allergies = window.DoctorAITerminology?.allergyEntries(state.profile) || splitDetails(state.profile.allergies).map(substance => ({ substance, certainty: 'legacy' }));
      els.allergiesList.innerHTML = allergies.length ? allergies.map(allergy => `<div class="allergy-row"><b>${escapeHTML(allergy.substance)}</b><span>${allergy.reaction ? escapeHTML(allergy.reaction) + ' · ' : ''}${escapeHTML(allergy.certainty === 'legacy' ? 'older entry, review certainty' : allergy.certainty)}</span></div>`).join('') : '<div class="empty-inline">Allergy status not recorded</div>';
    }
    if (els.providersList) {
      els.providersList.innerHTML = state.providers.length ? state.providers.map(provider => {
        const initials = String(provider.name || 'Doctor').split(/\s+/).map(part => part[0]).join('').slice(-2).toUpperCase();
        const contact = [provider.practice, provider.phone, provider.email].filter(Boolean).join(' · ');
        return `<div class="provider-row"><span class="provider-avatar">${escapeHTML(initials)}</span><div><b>${escapeHTML(provider.name)}</b><small>${escapeHTML(contact || 'Local doctor · contact details not added')}</small></div><button type="button" class="quiet-button" data-edit-provider="${escapeHTML(provider.id)}">Edit</button></div>`;
      }).join('') : '<div class="empty-inline">No local doctors added yet. Add one here; appointments stay separate.</div>';
    }
    if (els.emergencyBloodType) els.emergencyBloodType.textContent = state.profile.bloodType || 'Not added';
    const memoryDisclosureStatus = $('#memory-details-status');
    if (memoryDisclosureStatus) memoryDisclosureStatus.textContent = state.memoryEnabled ? `On · ${state.memoryDetails.length} approved` : 'Off';
    if (els.memoryApproved) els.memoryApproved.innerHTML = state.memoryDetails.map(detail => `<span>${escapeHTML(detail)}</span>`).join('');
    const status = state.memoryEnabled ? `On · ${state.memoryDetails.length} saved details` : 'Off · not used';
    if (els.memoryMiniStatus) els.memoryMiniStatus.textContent = status;
    if (els.memoryOverview) els.memoryOverview.textContent = state.memoryEnabled ? 'On' : 'Off';
    if (els.memoryOverviewMeta) els.memoryOverviewMeta.textContent = state.memoryEnabled ? `${state.memoryDetails.length} approved details` : '0 approved details';
    if (els.chatMemoryStatus) els.chatMemoryStatus.textContent = state.memoryEnabled ? 'on' : 'off';
    if (els.drawerMemoryStatus) els.drawerMemoryStatus.textContent = state.memoryEnabled ? 'On' : 'Off';
    if (els.memoryToggle) els.memoryToggle.checked = state.memoryEnabled;
    if (els.healthMemoryToggle) els.healthMemoryToggle.checked = state.memoryEnabled;
    renderProfileShortcuts();
  }

  function renderResults() {
    if (!els.resultList) return;
    if (!hasProAccess()) {
      els.resultList.innerHTML = proFeatureGate('Results files are a Pro feature.', 'Free includes typed measurements and saved history. Pro adds supported document and health-photo uploads, viewing and downloads. AI conversations are also available in Free.');
      return;
    }
    const results = state.documents.filter(doc => doc.category === 'result');
    els.resultList.innerHTML = results.length ? results.map(result => `<article class="result-item"><span class="result-file-icon" aria-hidden="true">${iconMarkup('document')}</span><div class="result-copy"><b>${escapeHTML(result.title)}</b><span>${escapeHTML(result.description)}</span><small>${escapeHTML(result.date)} · ${escapeHTML(result.size)}</small></div><div class="result-actions"><button type="button" data-document-view="${escapeHTML(result.id)}">View</button><button type="button" data-explain-result="${escapeHTML(result.title)}">Explain <span aria-hidden="true">${iconMarkup('spark')}</span></button><button type="button" data-document-download="${escapeHTML(result.id)}">Download</button><button type="button" class="delete-item" data-delete-document="${escapeHTML(result.id)}">Delete</button></div></article>`).join('') : '<div class="empty-state">No results saved yet. Upload a report when you are ready.</div>';
  }

  const symptomImpactLabels = {
    none: 'No change to normal activities',
    some: 'Some activities were harder',
    stopped: 'Stopped normal activities',
    unsure: 'Not sure'
  };
  const symptomSeverity = value => {
    const severity = Number(value);
    return Number.isFinite(severity) && severity >= 1 && severity <= 10 ? Math.round(severity) : null;
  };
  const symptomName = entry => String(entry?.name || entry?.title || 'Symptom').replace(/^Symptom recorded:\s*/i, '').trim() || 'Symptom';
  const symptomLogDescription = entry => {
    const severity = symptomSeverity(entry?.severity);
    return severity === null ? 'Symptom recorded' : `Intensity ${severity}/10`;
  };
  const symptomDateValue = entry => `${entry?.date || ''}T${entry?.time || '00:00'}-${String(entry?.createdAt || '')}`;
  const symptomEmptyIcon = kind => iconMarkup(kind === 'filtered' ? 'search' : 'pulse');

  const commonSymptomPicks = ['Headache', 'Tiredness', 'Nausea', 'Dizziness', 'Cough', 'Pain', 'Sleep difficulty'];
  const commonContextPicks = ['After a workout', 'After a meal', 'Poor sleep', 'Stressful day', 'New medicine', 'Not enough water', 'Travel', 'Long screen time'];
  const symptomPatternFamilies = [
    { key: 'headache', label: 'Headache', match: /\b(headache|migraine)\b/i },
    { key: 'tiredness', label: 'Tiredness', match: /\b(tired(?:ness)?|fatigue|exhaust(?:ion|ed)?)\b/i },
    { key: 'nausea', label: 'Nausea', match: /\b(nausea|nauseous|sick to (?:my )?stomach)\b/i },
    { key: 'dizziness', label: 'Dizziness', match: /\b(dizz(?:y|iness)|light[- ]?headed)\b/i },
    { key: 'cough', label: 'Cough', match: /\bcough(?:ing)?\b/i },
    { key: 'pain', label: 'Pain', match: /\b(pain|ache|aching|sore|soreness)\b/i },
    { key: 'sleep', label: 'Sleep difficulty', match: /\b(sleep|insomnia|can't sleep|cannot sleep)\b/i }
  ];
  const symptomPatternContexts = [
    { key: 'exercise', label: 'exercise or a workout', match: /\b(workout|exercise|gym|run(?:ning)?|jog(?:ging)?|lifting|physical activity|training)\b/i },
    { key: 'meal', label: 'eating or a meal', match: /\b(meal|eating|ate|food|breakfast|lunch|dinner|snack)\b/i },
    { key: 'sleep', label: 'poor or short sleep', match: /\b(poor sleep|little sleep|short sleep|late night|slept badly|not enough sleep)\b/i },
    { key: 'stress', label: 'a stressful day', match: /\b(stress(?:ed|ful)?|anxious|worry|busy day|overwhelmed)\b/i },
    { key: 'medicine', label: 'a new medicine or dose', match: /\b(new (?:medicine|medication|drug)|new dose|started (?:a )?(?:medicine|medication)|changed dose)\b/i },
    { key: 'hydration', label: 'not having enough water', match: /\b(dehydrat(?:ed|ion)|not enough water|little water|didn't drink enough|did not drink enough)\b/i },
    { key: 'travel', label: 'travel', match: /\b(travel(?:led|ing)?|flight|long drive|jet lag)\b/i },
    { key: 'screen', label: 'long screen time', match: /\b(screen time|computer|phone|laptop|video call)\b/i },
    { key: 'heat', label: 'heat or sun', match: /\b(heat|hot day|sun|sunny|humid)\b/i }
  ];
  const patternFamilyFor = value => symptomPatternFamilies.find(family => family.match.test(String(value || '')));
  const patternContextFor = entry => {
    const text = `${entry?.name || ''} ${entry?.triggers || ''} ${entry?.context || ''}`;
    return symptomPatternContexts.find(context => context.match.test(text));
  };
  function getSymptomPatternInsights(entries) {
    const now = new Date();
    now.setHours(23, 59, 59, 999);
    const cutoff = new Date(now);
    cutoff.setDate(cutoff.getDate() - 44);
    const groups = new Map();
    (Array.isArray(entries) ? entries : []).forEach(entry => {
      if (!entry || entry.type !== 'symptom') return;
      const dateValue = String(entry.date || '');
      const date = new Date(`${dateValue}T12:00:00`);
      if (Number.isNaN(date.getTime()) || date < cutoff || date > now) return;
      const family = patternFamilyFor(entry.name || entry.title);
      const context = patternContextFor(entry);
      if (!family || !context) return;
      const key = `${family.key}:${context.key}`;
      const group = groups.get(key) || { key, family, context, entries: [], dates: new Set() };
      group.entries.push(entry);
      group.dates.add(dateValue);
      groups.set(key, group);
    });
    return Array.from(groups.values())
      .filter(group => group.dates.size >= 2)
      .map(group => {
        const latest = group.entries.slice().sort((left, right) => symptomDateValue(right).localeCompare(symptomDateValue(left)))[0];
        return { key: group.key, family: group.family, context: group.context, count: group.dates.size, latestDate: latest?.date || '' };
      })
      .sort((left, right) => right.count - left.count || String(right.latestDate).localeCompare(String(left.latestDate)));
  }

  const symptomObservationItems = entry => {
    const clean = value => String(value || '').replace(/\s+/g, ' ').trim().slice(0, 240);
    const items = [];
    const triggers = clean(entry?.triggers);
    const context = clean(entry?.context);
    if (triggers) items.push({ kind: 'trigger', label: 'Possible trigger', text: triggers });
    if (context) items.push({ kind: 'context', label: 'Context note', text: context });
    return items;
  };

  function renderSymptomTriggers(entries) {
    if (!els.symptomTriggers) return;
    const observations = entries.flatMap(entry => symptomObservationItems(entry).map(observation => ({ entry, ...observation })));
    if (!observations.length) {
      const hasEntries = entries.length > 0;
      els.symptomTriggers.innerHTML = `<div class="symptom-triggers-empty"><span class="symptom-trigger-empty-icon" aria-hidden="true">${iconMarkup('pulse')}</span><h3>${hasEntries ? 'No observations recorded yet' : 'Start with what you notice'}</h3><p>${hasEntries ? 'Edit a diary entry and add a possible trigger or context note. Your observations will appear here.' : 'Add a symptom and note what was happening around it. Your notes will stay private to this hub.'}</p><button type="button" class="primary-button" data-modal="symptom"> <span aria-hidden="true">${iconMarkup('add')}</span> ${hasEntries ? 'Add an observation' : 'Add your first symptom'}</button></div>`;
      return;
    }
    const grouped = new Map();
    observations.forEach(({ entry, kind, label, text }) => {
      const key = `${kind}:${text.toLocaleLowerCase()}`;
      const current = grouped.get(key) || { kind, label, text, entries: [] };
      current.entries.push(entry);
      grouped.set(key, current);
    });
    const groups = Array.from(grouped.values()).sort((left, right) => {
      if (right.entries.length !== left.entries.length) return right.entries.length - left.entries.length;
      return symptomDateValue(right.entries[0]).localeCompare(symptomDateValue(left.entries[0]));
    });
    els.symptomTriggers.innerHTML = `<div class="symptom-triggers-intro"><span class="symptom-trigger-mark" aria-hidden="true">${iconMarkup('pulse', 18)}</span><div><h3>Recorded observations</h3><p>These are patterns you wrote down near a symptom — not a diagnosis or proof of cause.</p></div></div><div class="symptom-trigger-list">${groups.map(group => {
      const names = Array.from(new Set(group.entries.map(symptomName))).slice(0, 3);
      const nameSummary = names.join(', ') + (group.entries.length > names.length ? ` +${group.entries.length - names.length} more` : '');
      const latest = group.entries.slice().sort((left, right) => symptomDateValue(right).localeCompare(symptomDateValue(left)))[0];
      const countLabel = `${group.entries.length} ${group.entries.length === 1 ? 'entry' : 'entries'}`;
      return `<article class="symptom-trigger-item"><span class="symptom-trigger-icon" aria-hidden="true">${iconMarkup('clipboard', 18)}</span><div class="symptom-trigger-copy"><div class="symptom-trigger-heading"><b>${escapeHTML(group.label)}</b><small>${countLabel}</small></div><p>${escapeHTML(group.text)}</p><small class="symptom-trigger-meta">Near: ${escapeHTML(nameSummary)} · Last noted ${escapeHTML(formatShortDate(latest.date))}</small></div></article>`;
    }).join('')}</div><p class="symptom-triggers-note"><span aria-hidden="true">${iconMarkup('info')}</span> Keep noting what you experience in your own words. A qualified healthcare professional can help interpret patterns in context.</p>`;
  }

  function renderSymptomInsights(entries) {
    if (!els.symptomPatternCard || !els.symptomPatternList) return;
    const symptomEntries = (Array.isArray(entries) ? entries : []).filter(entry => entry && entry.type === 'symptom');
    if (!symptomEntries.length) {
      els.symptomPatternCard.hidden = true;
      return;
    }
    const insights = getSymptomPatternInsights(symptomEntries);
    els.symptomPatternCard.hidden = false;
    if (els.symptomPatternTitle) els.symptomPatternTitle.textContent = insights.length ? 'Observations to review' : 'Your notes are being grouped';
    if (!insights.length) {
      els.symptomPatternList.innerHTML = '<div class="symptom-pattern-empty"><b>Keep noting what was happening around each symptom.</b><p>Similar symptom and context notes from different days will be grouped here for your review.</p></div>';
      return;
    }
    els.symptomPatternList.innerHTML = insights.slice(0, 3).map(insight => {
      const noteLabel = `${insight.count} ${insight.count === 1 ? 'note' : 'notes'} on different days in the last 45 days`;
      return `<article class="symptom-pattern-item"><span class="symptom-pattern-item-icon" aria-hidden="true">${iconMarkup('pulse')}</span><div><b>${escapeHTML(insight.family.label)} recorded near ${escapeHTML(insight.context.label)}</b><p>${escapeHTML(noteLabel)}. This is a grouping of your notes, not evidence that one thing caused another. You may choose to discuss it with a qualified healthcare professional.</p><small>Last noted ${escapeHTML(formatShortDate(insight.latestDate))}</small></div></article>`;
    }).join('');
  }

  function renderSymptoms() {
    if (!els.symptomList) return;
    const entries = state.timeline
      .filter(entry => entry && typeof entry === 'object' && entry.type === 'symptom')
      .slice()
      .sort((left, right) => symptomDateValue(right).localeCompare(symptomDateValue(left)));
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setHours(0, 0, 0, 0);
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);
    const todayEnd = new Date();
    todayEnd.setHours(23, 59, 59, 999);
    const weeklyEntries = entries.filter(entry => {
      const date = new Date(`${entry.date || ''}T12:00:00`);
      return !Number.isNaN(date.getTime()) && date >= sevenDaysAgo && date <= todayEnd;
    });
    const daysLogged = new Set(entries.map(entry => String(entry.date || '')).filter(Boolean));
    const latest = entries.find(entry => {
      const date = new Date(`${entry.date || ''}T12:00:00`);
      return !Number.isNaN(date.getTime()) && date <= todayEnd;
    });
    if (els.symptomCount) els.symptomCount.textContent = `${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}`;
    if (els.symptomWeekCount) els.symptomWeekCount.textContent = String(weeklyEntries.length);
    if (els.symptomDaysCount) els.symptomDaysCount.textContent = String(daysLogged.size);
    if (els.symptomLastLog) els.symptomLastLog.textContent = latest ? `${formatShortDate(latest.date)}${latest.time ? ` · ${formatTime(latest.time)}` : ''}` : 'No entries';
    renderSymptomInsights(entries);

    if (els.symptomTriggers) {
      renderSymptomTriggers(entries);
      els.symptomTriggers.hidden = symptomMode !== 'triggers';
    }
    $$('[data-symptom-mode]').forEach(button => {
      const active = button.dataset.symptomMode === symptomMode;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
    });
    els.symptomList.hidden = symptomMode === 'triggers';
    if (symptomMode === 'triggers') return;
    if (!entries.length) {
      els.symptomList.innerHTML = `<div class="symptom-empty"><span aria-hidden="true">${symptomEmptyIcon('empty')}</span><h3>Start with what you notice</h3><p>Add a note in your own words, then include timing, intensity or context if useful.</p><button type="button" class="primary-button" data-modal="symptom"> <span aria-hidden="true">${iconMarkup('add')}</span> Add your first symptom</button></div>`;
      return;
    }
    els.symptomList.innerHTML = entries.map(entry => {
      const severity = symptomSeverity(entry.severity);
      const severityTone = severity === null ? 'unknown' : severity >= 7 ? 'high' : severity >= 4 ? 'moderate' : 'low';
      const dateParts = appointmentParts(entry.date);
      const meter = severity === null ? '' : Array.from({ length: 10 }, (_, index) => `<i class="${index < severity ? 'active' : ''}"></i>`).join('');
      const context = String(entry.context || '').trim();
      const triggers = String(entry.triggers || '').trim();
      const notes = String(entry.notes || (entry.source === 'symptom-diary' ? '' : entry.description) || '').trim();
      const duration = String(entry.duration || '').trim();
      const detailRows = [
        ['Where', entry.location],
        ['Pattern', entry.frequency],
        ['Feels like', entry.quality],
        ['Alongside', entry.associatedSymptoms],
        ['Impact', entry.impact && symptomImpactLabels[entry.impact]],
        ['Tried', entry.interventions]
      ].filter(([, value]) => String(value || '').trim());
      const detailMarkup = detailRows.length ? `<dl class="symptom-entry-details">${detailRows.map(([label, value]) => `<div><dt>${escapeHTML(label)}</dt><dd>${escapeHTML(String(value).trim())}</dd></div>`).join('')}</dl>` : '';
      return `<article class="symptom-entry severity-${severityTone}">
        <div class="symptom-entry-date"><span>${escapeHTML(dateParts.weekday || '')}</span><b>${escapeHTML(dateParts.day || '')}</b><small>${escapeHTML(dateParts.month || '')}${entry.time ? ` · ${escapeHTML(formatTime(entry.time))}` : ''}</small></div>
        <div class="symptom-entry-content"><div class="symptom-entry-heading"><div><h3>${escapeHTML(symptomName(entry))}</h3>${duration ? `<small>${escapeHTML(duration)}</small>` : ''}</div></div>
          ${severity === null ? '<div class="symptom-severity symptom-severity-unknown"><span>Intensity not recorded</span></div>' : `<div class="symptom-severity" aria-label="Intensity ${severity} out of 10"><span><b>${severity}/10</b> intensity</span><span class="symptom-severity-meter" aria-hidden="true">${meter}</span></div>`}
          ${triggers ? `<p class="symptom-context"><b>Possible trigger</b>${escapeHTML(triggers)}</p>` : ''}
          ${context ? `<p class="symptom-context"><b>Context</b>${escapeHTML(context)}</p>` : ''}
          ${notes ? `<p class="symptom-notes">${escapeHTML(notes)}</p>` : ''}
          ${detailMarkup}
          <div class="symptom-entry-actions"><button type="button" data-prepare-symptom="${escapeHTML(entry.id)}">Prepare for care <span aria-hidden="true">${iconMarkup('spark')}</span></button><button type="button" data-edit-symptom="${escapeHTML(entry.id)}">Edit</button><button type="button" class="delete-item" data-delete-symptom="${escapeHTML(entry.id)}">Delete</button></div>
        </div>
      </article>`;
    }).join('');
  }

  function renderTimeline() {
    if (!els.timelineList) return;
    const visibleTimeline = state.timeline.filter(entry => hasProAccess() || !isDocumentEntry(entry));
    const entries = visibleTimeline.filter(entry => timelineFilter === 'all' || entry.type === timelineFilter);
    els.timelineList.innerHTML = entries.length ? entries.map(entry => {
      const description = entry.type === 'symptom' ? symptomLogDescription(entry) : entry.description;
      const medicationHistory = entry.type === 'medication' ? `<small class="timeline-history-label">${escapeHTML(medicineHistoryLabel(entry))} · Not your current medicine list</small><button type="button" class="quiet-button" data-delete-medication-history="${state.timeline.indexOf(entry)}">Delete history entry</button>` : '';
      return `<article class="timeline-entry ${escapeHTML(entry.type)}"><span class="timeline-dot">${timelineIconMarkup(entry)}</span><div><h3>${escapeHTML(entry.title)}</h3><p>${escapeHTML(description)}</p>${medicationHistory}</div><time>${formatDate(entry.date)}</time></article>`;
    }).join('') : '<div class="empty-state">No entries match this filter yet.</div>';
  }

  function renderDocuments() {
    if (!els.documentsGrid) return;
    if (!hasProAccess()) {
      els.documentsGrid.innerHTML = proFeatureGate('Your private file library is part of Pro.', 'Choose prescriptions, lab reports, referrals, letters, imaging, scans and health photos to upload, view or download.');
      return;
    }
    const docs = state.documents.filter(doc => documentFilter === 'all' || doc.category === documentFilter);
    els.documentsGrid.innerHTML = docs.length ? docs.map(doc => `<article class="document-card"><span class="document-type">${escapeHTML(doc.type)}</span><h3>${escapeHTML(doc.title)}</h3><p>${escapeHTML(doc.description)}</p><small>${escapeHTML(doc.date)} · ${escapeHTML(doc.size)}</small><div class="document-card-actions"><button type="button" data-document-view="${escapeHTML(doc.id)}">View document</button><button type="button" data-explain-document="${escapeHTML(doc.title)}">Explain with AI <span aria-hidden="true">${iconMarkup('spark')}</span></button><button type="button" data-document-download="${escapeHTML(doc.id)}">Download</button><button type="button" class="delete-item" data-delete-document="${escapeHTML(doc.id)}">Delete</button></div></article>`).join('') : '<div class="empty-state">No documents in this category yet.</div>';
  }

  function renderProControls() {
    $$('[data-pro-feature]').forEach(control => {
      const locked = !hasProAccess();
      control.classList.toggle('pro-locked', locked);
      control.removeAttribute('aria-disabled');
      if (locked) control.setAttribute('aria-label', `${control.textContent.trim()} — DoctorAI Pro feature`);
      else control.removeAttribute('aria-label');
      control.title = locked ? 'DoctorAI Pro feature' : '';
    });
  }

  const measurementTypeLabel = measurement => ({
    'blood-pressure': 'Blood pressure',
    'heart-rate': 'Heart rate',
    sleep: 'Sleep',
    weight: 'Weight',
    temperature: 'Temperature',
    mood: 'Mood / wellbeing'
  }[String(measurement?.type || '')] || String(measurement?.type || 'Measurement').replace(/-/g, ' '));
  function renderMeasurementHistory() {
    if (!els.measurementChips) return;
    const records = state.measurements.filter(record => record && typeof record === 'object').slice()
      .sort((left, right) => String(right.date || '').localeCompare(String(left.date || '')));
    const summary = measurementPills(records) || '<span class="trend-empty">Your personal signals will appear here.</span>';
    const rows = records.map(record => {
      const type = measurementTypeLabel(record);
      const date = record.date ? formatShortDate(record.date) : 'Date not recorded';
      const value = [record.value, record.unit].filter(value => value !== null && value !== undefined && String(value).trim()).join(' ');
      const note = record.note ? ' · ' + escapeHTML(record.note) : '';
      const id = escapeHTML(String(record.id));
      return '<article class="measurement-history-item"><div class="measurement-history-copy"><b>' + escapeHTML(type) + '</b><span>' + escapeHTML(value || 'Value not recorded') + '</span><small>' + escapeHTML(date) + note + '</small></div><div class="measurement-history-actions"><button type="button" data-edit-measurement="' + id + '" aria-label="Edit ' + escapeHTML(type) + ' from ' + escapeHTML(date) + '">Edit</button><button type="button" class="delete-item" data-delete-measurement="' + id + '" aria-label="Delete ' + escapeHTML(type) + ' from ' + escapeHTML(date) + '">Delete</button></div></article>';
    }).join('');
    els.measurementChips.innerHTML = '<div class="measurement-summary-chips" aria-label="Latest recorded measurements">' + summary + '</div><section class="measurement-history" aria-labelledby="measurement-history-title"><div class="measurement-history-heading"><h3 id="measurement-history-title">Saved measurements</h3><span>' + records.length + ' ' + (records.length === 1 ? 'reading' : 'readings') + '</span></div><div class="measurement-history-list">' + (rows || '<div class="measurement-history-empty">No measurements saved yet. Log a reading when you are ready.</div>') + '</div></section>';
  }
  function renderMeasurement(range = trendRange) {
    trendRange = range;
    const latest = state.measurements.filter(item => item?.type === range).slice()
      .sort((left, right) => String(right.date || '').localeCompare(String(left.date || '')))[0];
    if (els.largeChart) els.largeChart.hidden = true;
    if (!latest) {
      if (els.measurementValue) els.measurementValue.textContent = 'No data yet';
      if (els.measurementLabel) els.measurementLabel.textContent = 'Log a measurement to start a trend';
      if (els.measurementStatus) els.measurementStatus.textContent = '';
      renderMeasurementHistory();
      $$('[data-range]').forEach(button => button.classList.toggle('active', button.dataset.range === range));
      return;
    }
    if (els.measurementValue) els.measurementValue.innerHTML = escapeHTML(latest.value).replace(' / ', ' <small>/</small> ');
    if (els.measurementLabel) els.measurementLabel.textContent = `${range === 'blood-pressure' ? 'Blood pressure' : range[0].toUpperCase() + range.slice(1)} · ${formatShortDate(latest.date)}`;
    if (els.measurementStatus) els.measurementStatus.textContent = 'Recorded value; no interpretation.';
    renderMeasurementHistory();
    $$('[data-range]').forEach(button => button.classList.toggle('active', button.dataset.range === range));
  }

  const healthAlertEvidenceHosts = new Set(['www.nhs.uk', 'sps.nhs.uk', 'www.medsafe.govt.nz', 'medsafe.govt.nz', 'www.accessdata.fda.gov', 'accessdata.fda.gov', 'schedule.pharmac.govt.nz', 'jamanetwork.com', 'pmc.ncbi.nlm.nih.gov', 'link.springer.com']);
  function safeHealthAlertEvidenceHref(value, hosts = healthAlertEvidenceHosts) {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password && !url.port && hosts.has(url.hostname) ? url.href : '';
    } catch { return ''; }
  }

  function renderHealthAlerts() {
    const list = $('#alerts-list'), status = $('#alerts-status'), count = $('#alerts-count'), controls = $('#alerts-controls');
    if (!list || !status || !count) return;
    if (accountSessionVerification !== 'verified') {
      const checking = accountSessionVerification === 'pending';
      count.textContent = checking ? 'Checking sign-in' : 'Sign-in not confirmed';
      status.textContent = checking ? 'Saved-detail notices are hidden while we confirm your sign-in.' : 'Saved-detail notices are hidden because sign-in could not be confirmed.';
      list.replaceChildren();
      controls?.replaceChildren();
      window.DoctorAIAlertStatus?.render(null);
      return;
    }
    if (!window.DoctorAIHealthAlerts?.evaluate) {
      count.textContent = 'Checks unavailable';
      status.textContent = 'Local alert rules could not load. Your records have not been assessed. Reload or discuss your concerns with a healthcare professional.';
      list.replaceChildren();
      controls?.replaceChildren();
      window.DoctorAIAlertStatus?.render(null);
      return;
    }
    let result;
    try {
      result = window.DoctorAIHealthAlerts.evaluate({ profile: state.profile, medications: state.medications, timeline: state.timeline, symptoms: state.timeline.filter(entry => entry?.type === 'symptom'), measurements: state.measurements, memoryDetails: state.memoryDetails, existingCheck: medicationCheckController.snapshot(), now: Date.now() });
    } catch {
      count.textContent = 'Checks unavailable';
      status.textContent = 'These saved details could not be checked. No current alert result is available. A pharmacist or clinician can help review your concerns.';
      list.replaceChildren();
      controls?.replaceChildren();
      window.DoctorAIAlertStatus?.render(null);
      return;
    }
    window.DoctorAIAlertStatus?.render(result);
    const alerts = result.alerts || [], coverage = result.coverage || {};
    count.textContent = alerts.length ? `${alerts.length} ${alerts.length === 1 ? 'notice' : 'notices'} to review` : 'No current notices';
    const urgentCount = alerts.filter(alert => alert.severity === 'urgent').length;
    const highCount = alerts.filter(alert => alert.severity === 'high').length;
    const priorityParts = [
      urgentCount ? `${urgentCount} urgent ${urgentCount === 1 ? 'notice' : 'notices'}` : '',
      highCount ? `${highCount} high-priority ${highCount === 1 ? 'notice' : 'notices'}` : ''
    ].filter(Boolean);
    const prioritySummary = priorityParts.length ? ` ${priorityParts.join(' and ')} ${priorityParts.length === 1 ? 'is' : 'are'} listed below.` : '';
    status.textContent = (coverage.medications?.active === 0 ? 'No current medicines are recorded. Medicine checks have nothing to assess; any independent health notice below is based on the saved inputs shown with it.' : `Recalculated from current saved details. ${coverage.medications?.resolved || 0} of ${coverage.medications?.active ?? coverage.medications?.requested ?? 0} current medicine entries matched the local catalogue. Coverage remains limited.`) + prioritySummary;
    list.innerHTML = alerts.length ? alerts.map(alert => {
      const severity = ['urgent', 'high', 'moderate', 'low', 'info'].includes(alert.severity) ? alert.severity : 'info';
      const sources = (alert.sources || []).map(source => {
        const label = source.title || source.publisher || 'Rule information';
        const url = safeHealthAlertEvidenceHref(String(source.url || ''));
        const reference = url ? `<a href="${escapeHTML(url)}" target="_blank" rel="noopener noreferrer">${escapeHTML(label)}</a>` : `<span>${escapeHTML(label)}</span>`;
        const note = source.currentnessNote || source.sourceStatus || '';
        const checkedOn = source.checkedOn || source.linkCheckAttemptedOn || '';
        const licenseUrl = source.licenseUrl === 'https://creativecommons.org/licenses/by/4.0/' ? safeHealthAlertEvidenceHref(source.licenseUrl, new Set(['creativecommons.org'])) : '';
        const license = source.license ? `<small>Licence: ${licenseUrl ? `<a href="${escapeHTML(licenseUrl)}" target="_blank" rel="noopener noreferrer">${escapeHTML(source.license)}</a>` : escapeHTML(source.license)}</small>` : '';
        const attribution = source.attribution ? `<small>Attribution: ${escapeHTML(source.attribution)}</small>` : '';
        const rightsBasis = source.rightsBasis ? `<small>Rights basis: ${escapeHTML(source.rightsBasis)}</small>` : '';
        return `<li>${reference}${checkedOn ? `<small>Source checked: ${escapeHTML(checkedOn)}</small>` : ''}${note ? `<small>${escapeHTML(note)}</small>` : ''}${license}${attribution}${rightsBasis}</li>`;
      }).join('');
      return `<article class="hub-alert-card" data-severity="${severity}"><header><span class="hub-alert-icon" aria-hidden="true">${iconMarkup(severity === 'urgent' || severity === 'high' ? 'alert' : 'info')}</span><div><p class="card-kicker">${severity === 'urgent' ? 'Urgent concern in a recent entry' : severity === 'high' ? 'Contact a professional' : alert.type === 'interaction-coverage' ? 'Coverage information — not a detected interaction' : ['unknown', 'info'].includes(alert.severity) ? 'Information needing confirmation' : 'Review needed'}</p><h2 class="hub-alert-title">${escapeHTML(alert.title)}</h2></div></header><p>${escapeHTML(alert.message)}</p><details class="hub-alert-triggers"><summary>What triggered this</summary><ul>${(alert.triggers || []).map(trigger => `<li><span>${escapeHTML(trigger.label || trigger.kind)}:</span> ${escapeHTML(trigger.value)}</li>`).join('')}</ul></details><div class="hub-alert-next-action"><b>Next step</b><p>${escapeHTML(alert.nextAction)}</p></div>${sources ? `<details class="hub-alert-source"><summary>Rule and source information</summary><ul>${sources}</ul><small>Limited rule: ${escapeHTML(alert.ruleId)}. This notice does not establish a diagnosis or cause.</small></details>` : ''}</article>`;
    }).join('') : '<div class="empty-state"><b>No matching notices in the limited checks</b><p>This result does not confirm safety. Missing, unrecognised and unassessed details remain unknown. Add accurate details and ask a pharmacist or clinician about concerns.</p></div>';
    if (controls) {
      const amount = value => Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : 0;
      const medicines = coverage.medications || {}, allergies = coverage.allergyMedication || {}, conditions = coverage.conditionMedication || {}, symptoms = coverage.symptoms || {};
      const rows = [['Saved medicines', `${amount(medicines.requested)} entries recorded; ${amount(medicines.checked)} assessed for catalogue matching; ${amount(medicines.resolved)} recognised. ${amount(medicines.excludedInactiveOrOutOfDate)} inactive or out-of-date entries excluded; ${amount(medicines.omittedByLimit)} omitted by the input limit.`], ['Medicine combinations', coverage.medicationMedication?.limitation || `${coverage.medicationMedication?.ruleCount || 0} curated combination rules; dose, route and timing are not assessed.`], ['Allergies and medicines', `${allergies.limitation || 'Not assessed by the current rules.'} ${amount(allergies.recorded)} allergy entries recorded; ${amount(allergies.affirmative)} affirmative; ${amount(allergies.excludedOrUncertain)} excluded or uncertain; ${amount(allergies.omittedByLimit)} omitted by the input limit.`], ['Conditions and medicines', `${conditions.limitation || 'Not assessed by the current rules.'} ${amount(conditions.recorded)} condition entries recorded; ${amount(conditions.affirmative)} affirmative; ${amount(conditions.omittedByLimit)} omitted by the input limit.`], ['Recent symptom entries', `${symptoms.limitation || 'Not assessed by the current rules.'} ${amount(symptoms.recorded)} entries recorded; ${amount(symptoms.recent)} recent; ${amount(symptoms.matched)} matched. ${amount(symptoms.excludedHistoricalOrInactive)} historical or inactive entries excluded; ${amount(symptoms.undated)} undated; ${amount(symptoms.omittedByLimit)} omitted by the input limit.`], ['Symptoms and medicines', coverage.symptomMedication?.limitation], ['Conditions and symptoms', coverage.conditionSymptoms?.limitation], ['Other saved health details', coverage.healthDetails?.limitation], ['Measurements and results', coverage.results?.limitation]];
      const unknown = (coverage.medications?.unknown || []).map(item => String(item.name || 'Unnamed medicine'));
      const unmatched = [['Conditions outside the current rules', conditions.unmatched], ['Symptoms outside the current rules', symptoms.unmatched]].filter(([, values]) => Array.isArray(values) && values.length).map(([label, values]) => `<p><b>${escapeHTML(label)}:</b> ${escapeHTML(values.map(value => typeof value === 'string' ? value : value.name || value.label || 'Unrecognised entry').join(', '))}.</p>`).join('');
      const catalogue = coverage.catalogue || {}, catalogueUrl = String(catalogue.sourceUrl || '');
      const catalogueLink = /^https:\/\/[^\s]+$/i.test(catalogueUrl) ? `<a href="${escapeHTML(catalogueUrl)}" target="_blank" rel="noopener noreferrer">${escapeHTML(catalogue.publisher || 'Catalogue source')}</a>` : escapeHTML(catalogue.publisher || 'Catalogue source');
      const licenceName = typeof catalogue.licence === 'string' ? catalogue.licence : catalogue.licence?.name || '';
      const licenceUrl = typeof catalogue.licence === 'object' ? String(catalogue.licence?.url || '') : '';
      const licence = /^https:\/\/[^\s]+$/i.test(licenceUrl) ? `<a href="${escapeHTML(licenceUrl)}" target="_blank" rel="noopener noreferrer">${escapeHTML(licenceName)}</a>` : escapeHTML(licenceName);
      const attribution = catalogue.attribution ? `<p class="hub-alert-catalogue">${catalogueLink}: ${escapeHTML(catalogue.attribution)}${catalogue.effectiveDate ? ` Effective ${escapeHTML(catalogue.effectiveDate)}.` : ''}${licenceName ? ` ${licence}.` : ''} ${escapeHTML(catalogue.disclaimer || '')}</p>` : '';
      controls.innerHTML = `<details class="hub-alert-coverage"><summary>What these checks cover</summary><dl>${rows.map(([label, detail]) => `<div><dt>${escapeHTML(label)}</dt><dd>${escapeHTML(detail || 'Not assessed by the current rules.')}</dd></div>`).join('')}</dl>${unknown.length ? `<p><b>Unrecognised medicines:</b> ${escapeHTML(unknown.join(', '))}. Ask a pharmacist to verify the full list.</p>` : ''}${unmatched}${coverage.missing?.length ? `<p><b>Missing details:</b> ${escapeHTML(coverage.missing.join(', '))}.</p>` : ''}<p>${escapeHTML(coverage.limitation)}</p>${attribution}<small>Local rule version ${escapeHTML(coverage.contextRulesetVersion || coverage.rulesetVersion || 'unknown')}. Context source URLs checked ${escapeHTML(coverage.contextEvidenceCheckedOn || 'not recorded')}. Your data is recalculated when details change; the app does not monitor symptoms continuously.</small></details>`;
    }
    window.DoctorAIIcons?.hydrate(document);
  }

  function renderAll() {
    applyBrandTheme();
    updateDate();
    renderTodayOverview();
    renderCompactToday();
    renderCareHome();
    renderTodayMedications();
    renderMedicationLibrary();
    renderMedicationSchedule();
    renderTodayAppointment();
    renderTodayTrend();
    renderHomePrescriptionAlert();
    renderTasks();
    renderActivity();
    renderProfile();
    renderResults();
    renderSymptoms();
    renderTimeline();
    renderDocuments();
    renderRefillCard();
    renderMedicationHistory();
    renderAppointments();
    renderMeasurement(trendRange);
    renderProControls();
    renderHealthAlerts();
    window.DoctorAIIcons.hydrate(document);
  }

  function setMemory(enabled) {
    state.memoryEnabled = Boolean(enabled);
    saveState();
    renderProfile();
    if (state.memoryEnabled && !approvedChatMemory().length) showToast('Health Memory is on, but no approved details have been added yet.');
    else showToast(state.memoryEnabled ? 'Health Memory is on. Only your approved details will be shared in new messages.' : 'Health Memory is off. It will not be used in new messages.');
  }

  let profileReturnFocus = null;
  let profileBackgroundInert = [];
  function openProfile() {
    if (!els.drawer.hidden) return;
    setMobileMenuOpen(false);
    profileReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    els.drawer.hidden = false;
    profileBackgroundInert = $$('.hub-shell, .mobile-bottom-nav, .skip-link').map(element => [element, element.inert]);
    profileBackgroundInert.forEach(([element]) => { element.inert = true; });
    document.body.style.overflow = 'hidden';
    document.querySelectorAll('[data-open-profile]').forEach(item => item.setAttribute('aria-expanded', 'true'));
    requestAnimationFrame(() => els.drawer.querySelector('.drawer-panel [data-close-profile]')?.focus({ preventScroll: true }));
  }
  function closeProfile(restoreFocus = false) {
    if (els.drawer.hidden) return;
    els.drawer.hidden = true;
    profileBackgroundInert.forEach(([element, inert]) => { element.inert = inert; });
    profileBackgroundInert = [];
    document.body.style.overflow = '';
    document.querySelectorAll('[data-open-profile]').forEach(item => item.setAttribute('aria-expanded', 'false'));
    if (restoreFocus && profileReturnFocus?.isConnected) profileReturnFocus.focus({ preventScroll: true });
    profileReturnFocus = null;
  }
  function openPrivacy() {
    if (!els.privacyModal.open) els.privacyModal.showModal();
  }
  function closeModal() { if (els.modal.open) els.modal.close(); }
  function closePrivacy() { if (els.privacyModal.open) els.privacyModal.close(); }
  function focusCurrentViewHeading() {
    const heading = document.querySelector('.view.active > .page-heading h1') || $('#main-content');
    if (!heading) return;
    heading.setAttribute('tabindex', '-1');
    heading.focus({ preventScroll: true });
  }
  function setGoogleSigninStatus(message, tone = '') {
    if (!els.googleSigninStatus) return;
    els.googleSigninStatus.textContent = message;
    els.googleSigninStatus.dataset.tone = tone;
  }
  function initialsAvatar(user) {
    const source = String(user?.name || user?.email || 'U').trim();
    const words = source.split(/\s+/).filter(Boolean);
    const initials = (words.length > 1 ? `${words[0][0]}${words[words.length - 1][0]}` : source.slice(0, 2)).toUpperCase();
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="50" fill="#173451"/><text x="50" y="57" text-anchor="middle" font-family="Arial,sans-serif" font-size="34" font-weight="700" fill="#d8f6ff">${initials}</text></svg>`;
    return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
  }
  function setAvatar(root, user, signedIn) {
    const image = root?.querySelector('img');
    if (!root || !image) return;
    root.classList.toggle('google-avatar', !signedIn);
    root.classList.toggle('initials-avatar', signedIn);
    const profileSurface = Boolean(root.closest('.profile-trigger, #profile-page-avatar, .drawer-profile'));
    image.src = signedIn ? initialsAvatar(user) : profileSurface && window.DoctorAIIcons?.userAvatarSource ? window.DoctorAIIcons.userAvatarSource(24) : 'google-g-logo.svg';
    image.alt = signedIn ? 'Account initials' : '';
  }
  function renderAuthStatus() {
    const state = accountSessionVerification === 'pending' ? 'checking'
      : accountSessionVerification !== 'verified' ? 'unavailable'
      : authUser ? 'signed-in' : 'signed-out';
    const labels = {
      checking: 'Checking sign-in',
      unavailable: 'Status unavailable',
      'signed-out': 'Sign in',
      'signed-in': 'Signed in'
    };
    const announcements = {
      checking: 'Checking sign-in status.',
      unavailable: 'Sign-in status is unavailable. Your account state is not confirmed. Choose Retry sign-in to reopen the existing sign-in flow.',
      'signed-out': 'You are signed out. Sign in with Google to use account features.',
      'signed-in': 'You are signed in. Open profile and settings.'
    };
    document.querySelectorAll('[data-auth-status-control]').forEach(control => {
      const label = control.querySelector('[data-auth-status-label]');
      if (label) label.textContent = labels[state];
      control.dataset.authState = state;
      control.disabled = state === 'checking';
      control.setAttribute('aria-busy', String(state === 'checking'));
      control.removeAttribute('data-google-signin');
      control.removeAttribute('data-view');
      control.removeAttribute('data-open-profile');
      if (state === 'signed-out' || state === 'unavailable') {
        control.setAttribute('data-google-signin', '');
        control.setAttribute('aria-label', state === 'signed-out' ? 'Sign in with Google' : 'Sign-in status unavailable. Try sign in again.');
      } else if (state === 'signed-in') {
        if (control.classList.contains('mobile-notifications-button')) {
          control.dataset.view = 'profile';
          control.setAttribute('aria-label', 'Signed in. Open profile and settings.');
        } else {
          control.setAttribute('data-open-profile', '');
          control.setAttribute('aria-label', 'Signed in. Open your account profile.');
          control.setAttribute('aria-expanded', 'false');
        }
      } else {
        control.setAttribute('aria-label', 'Checking sign-in status');
      }
    });
    // Presentation only: use the existing verified account state, never cached identity.
    document.querySelectorAll('[data-health-landing-account]').forEach(group => {
      group.hidden = group.dataset.healthLandingAccount !== state;
    });
    const landingStatus = $('[data-health-landing-status]');
    if (landingStatus) {
      landingStatus.hidden = state === 'signed-in' || state === 'signed-out';
      landingStatus.textContent = state === 'checking' ? 'Checking sign-in…' : 'Sign-in status is unavailable. Use the account control to retry.';
    }
    const liveStatus = $('#auth-status-live');
    if (liveStatus && liveStatus.textContent !== announcements[state]) liveStatus.textContent = announcements[state];

    const accountLink = $('.account-link');
    if (accountLink) {
      const title = accountLink.querySelector('b');
      const note = accountLink.querySelector('small');
      if (title) title.textContent = state === 'checking' ? 'Checking sign-in' : state === 'unavailable' ? 'Sign-in unavailable' : state === 'signed-in' ? 'Signed in' : 'Sign in with Google';
      if (note) note.textContent = state === 'checking' ? 'Account details are hidden while checking' : state === 'unavailable' ? 'Try the sign-in flow again' : state === 'signed-in' ? 'Open your private account' : 'Keep your health hub private';
      accountLink.disabled = state === 'checking';
      accountLink.toggleAttribute('data-google-signin', state === 'signed-out' || state === 'unavailable');
      accountLink.toggleAttribute('data-open-profile', state === 'signed-in');
      setAvatar(accountLink.querySelector('.avatar'), state === 'signed-in' ? authUser : null, state === 'signed-in');
    }

    if (state === 'checking' || state === 'unavailable') {
      const genericName = state === 'checking' ? 'Checking sign-in' : 'Sign-in status unavailable';
      const genericNote = state === 'checking' ? 'Account details stay hidden until your sign-in is confirmed.' : 'Your account state could not be confirmed. Try sign in again.';
      const profileName = $('.profile-trigger-name');
      if (profileName) profileName.textContent = genericName;
      if (els.todayGreeting) {
        const hour = new Date().getHours();
        els.todayGreeting.textContent = `${hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'}.`;
      }
      const welcome = $('#today-welcome');
      if (welcome) welcome.textContent = 'Welcome to DoctorAI. Your health stays in your hands.';
      if (els.profilePageName) els.profilePageName.textContent = genericName;
      if (els.profilePageEmail) els.profilePageEmail.textContent = genericNote;
      const drawerProfile = $('.drawer-profile');
      if (drawerProfile) {
        drawerProfile.querySelector('b').textContent = genericName;
        drawerProfile.querySelector('small').textContent = genericNote;
        drawerProfile.querySelector('button').textContent = state === 'checking' ? 'Checking sign-in' : 'Try sign in';
        setAvatar(drawerProfile.querySelector('.avatar'), null, false);
      }
      const accountAction = $('.drawer-signout');
      if (accountAction) {
        accountAction.disabled = state === 'checking';
        accountAction.toggleAttribute('data-google-signout', false);
        accountAction.toggleAttribute('data-google-signin', state === 'unavailable');
        accountAction.textContent = state === 'checking' ? 'Checking sign-in' : 'Try sign in again';
      }
    } else {
      const accountAction = $('.drawer-signout');
      if (accountAction) accountAction.disabled = false;
    }
  }
  function renderAccountSession(user, loginId = '', localScope = '', allowGuest = false) {
    const previousEmail = String(authUser?.email || '').trim().toLowerCase();
    const nextEmail = String(user?.email || '').trim().toLowerCase();
    if (previousEmail && previousEmail !== nextEmail) clearChat({ confirm: false, notify: false });
    if (previousEmail !== nextEmail) {
      medicationAccountDataReady = false;
      medicationScanController?.abort();
      closeMedicationScanner();
    }
    authUser = user || null;
    medicationLoginId = authUser && /^[a-f0-9]{64}$/.test(loginId) ? loginId : '';
    const healthOwnerChanged = activateHealthDataOwner(authUser, localScope, allowGuest);
    if (healthOwnerChanged) {
      todaySuggestionDismissal = null;
      medicationScheduleSelection = new Set(); medicationScheduleDay = ''; medicationScheduleOwner = -1;
      documentCaptureContext = null;
      document.querySelectorAll('#view-medications details[open]').forEach(detail => { detail.open = false; });
      todayFocusSyncPending = false;
      const focusStatus = $('#today-focus-save-status');
      if (focusStatus) focusStatus.textContent = '';
    }
    if (!authUser) {
      entitlementExpiresAt = null;
      entitlementReady = true;
      subscriptionTier = 'free';
      document.body.dataset.subscription = 'free';
      applyBrandTheme();
      renderEntitlementStatus();
    }
    refreshMedicationCheckContext().catch(() => {});
    if (healthOwnerChanged) { discardPreparationDrafts(true); renderAll(); }
    else { renderHomePrescriptionAlert(); renderMedicationCheckState(); renderHealthAlerts(); }
    const signedIn = Boolean(authUser);
    setAccountSyncState(signedIn ? 'checking' : 'not-signed-in');
    const displayName = String(authUser?.name || authUser?.email || 'Your account');
    const firstName = displayName.split(/\s+/)[0];
    const hour = new Date().getHours();
    const salutation = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
    renderTodayPersonalization(currentHealthOwnerReady());
    const accountLink = $('.account-link');
    if (accountLink) {
      accountLink.querySelector('b').textContent = signedIn ? displayName : 'Sign in with Google';
      accountLink.querySelector('small').textContent = signedIn ? authUser.email : 'Keep your health hub private';
      setAvatar(accountLink.querySelector('.avatar'), authUser, signedIn);
    }
    const profileName = $('.profile-trigger-name');
    if (profileName) profileName.textContent = signedIn ? firstName : 'Profile';
    const profileTrigger = $('.profile-trigger');
    if (profileTrigger) profileTrigger.setAttribute('aria-label', signedIn ? `Open profile for ${displayName}` : 'Open profile and settings');
    if (els.profilePageName) els.profilePageName.textContent = signedIn ? displayName : 'Your profile';
    if (els.profilePageEmail) els.profilePageEmail.textContent = signedIn ? authUser.email : 'Shortcuts and settings for your private hub';
    if (els.profilePageAvatar) setAvatar(els.profilePageAvatar, authUser, signedIn);
    const drawerProfile = $('.drawer-profile');
    if (drawerProfile) {
      drawerProfile.querySelector('b').textContent = signedIn ? displayName : 'Not signed in';
      drawerProfile.querySelector('small').textContent = signedIn ? authUser.email : 'Sign in to personalise your private workspace';
      drawerProfile.querySelector('button').textContent = signedIn ? 'Account' : 'Sign in';
      setAvatar(drawerProfile.querySelector('.avatar'), authUser, signedIn);
    }
    setAvatar($('.profile-trigger .avatar'), authUser, signedIn);
    const welcome = $('#today-welcome');
    if (welcome) welcome.textContent = signedIn
      ? `Welcome, ${firstName}. Your health stays in your hands.`
      : 'Welcome to DoctorAI. Your health stays in your hands.';
    const accountAction = $('.drawer-signout');
    if (accountAction) {
      accountAction.toggleAttribute('data-google-signout', signedIn);
      accountAction.toggleAttribute('data-google-signin', !signedIn);
      accountAction.innerHTML = signedIn ? 'Sign out <span data-doctorai-icon="arrow" aria-hidden="true"></span>' : 'Sign in with Google <span data-doctorai-icon="arrow" aria-hidden="true"></span>';
    }
    if (signedIn) loadCloudState().catch(() => {});
    else setSyncStatus(deviceStorageStatus());
    renderStorageStatus();
    renderAuthStatus();
  }
  function renderEntitlementStatus() {
    refreshMedicationCheckContext().catch(() => {});
    const title = $('#drawer-pro-status');
    const copy = $('#drawer-pro-countdown');
    if (!title || !copy) return;
    const expiry = entitlementExpiresAt ? new Date(Number(entitlementExpiresAt) * 1000) : null;
    const remaining = expiry ? expiry.getTime() - Date.now() : 0;
    if (!expiry || !Number.isFinite(expiry.getTime()) || remaining <= 0) { title.textContent = 'Free plan'; copy.textContent = 'No active Pro access'; return; }
    const totalMinutes = Math.max(1, Math.ceil(remaining / 60000));
    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    const minutes = totalMinutes % 60;
    const parts = [];
    if (days) parts.push(`${days} day${days === 1 ? '' : 's'}`);
    if (hours && parts.length < 2) parts.push(`${hours} hour${hours === 1 ? '' : 's'}`);
    if (!days && !hours) parts.push(`${minutes} minute${minutes === 1 ? '' : 's'}`);
    title.textContent = 'Pro active';
    copy.textContent = `${parts.join(', ')} remaining · expires ${expiry.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`;
  }
  async function deriveLocalHealthScope(user) {
    const email = String(user?.email || '').trim().toLowerCase();
    const subtle = window.crypto?.subtle;
    if (!email || !subtle || typeof TextEncoder !== 'function') return '';
    try {
      const input = new TextEncoder().encode(`doctorai:health-hub-local:v1:${email}`);
      const digest = await subtle.digest('SHA-256', input);
      return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    } catch { return ''; }
  }
  async function loadAccountSession(options = {}) {
    const revalidate = options.revalidate === true;
    if (!revalidate && accountSessionRequestPromise) return accountSessionRequestPromise;
    const revision = ++accountSessionRevision;
    accountSessionReady = false;
    accountSessionVerification = 'pending';
    renderAuthStatus();
    if (revalidate) {
      entitlementReady = false;
      entitlementExpiresAt = null;
      subscriptionTier = 'free';
      document.body.dataset.subscription = 'free';
      accountSyncState = authUser ? 'checking' : 'not-signed-in';
      applyBrandTheme();
      const proStatus = $('#drawer-pro-status');
      const proNote = $('#drawer-pro-countdown');
      if (proStatus) proStatus.textContent = 'Checking access';
      if (proNote) proNote.textContent = 'Confirming your sign-in before showing account-specific features.';
      renderHomePrescriptionAlert();
      renderMedicationCheckState();
      renderHealthAlerts();
    }
    renderStorageStatus();
    const request = (async () => {
      try {
        const response = await fetch('/api/auth/google', { headers: { accept: 'application/json' } });
        const payload = await response.json().catch(() => ({}));
        const authenticatedUser = response.ok && payload.authenticated === true && typeof payload.user?.email === 'string' && payload.user.email.trim().length > 0;
        const user = authenticatedUser ? payload.user : null;
        const localScope = user ? await deriveLocalHealthScope(user) : '';
        if (revision !== accountSessionRevision) return;
        const verifiedAnonymous = payload.authenticated === false && (response.ok || response.status === 401);
        accountSessionVerification = authenticatedUser || verifiedAnonymous ? 'verified' : 'failed';
        renderAccountSession(user, payload.medicationLoginId, localScope, verifiedAnonymous);
      } catch {
        if (revision === accountSessionRevision) { accountSessionVerification = 'failed'; renderAccountSession(null, '', '', false); }
      } finally {
        if (revision === accountSessionRevision) {
          accountSessionReady = true;
          renderStorageStatus();
          refreshMedicationCheckContext().catch(() => {});
          if (authUser && accountSessionVerification === 'verified') loadEntitlement({ force: true }).catch(() => {});
          else entitlementReady = true;
        }
      }
    })();
    accountSessionRequestPromise = request;
    try { return await request; }
    finally { if (accountSessionRequestPromise === request) accountSessionRequestPromise = null; }
  }
  async function loadEntitlement(options = {}) {
    const force = options.force === true;
    if (!force && entitlementRequestPromise) return entitlementRequestPromise;
    const revision = accountSessionRevision;
    entitlementReady = false;
    const request = (async () => {
      try {
        const response = await fetch('/api/stripe/entitlement', { headers: { accept: 'application/json' } });
        if (!response.ok) throw new Error('Pro access could not be verified.');
        const payload = await response.json();
        if (revision !== accountSessionRevision) return;
        if (payload.active === true && authUser && accountSessionVerification === 'verified' && accountSessionReady) {
          entitlementExpiresAt = Number(payload.expiresAt) || null;
          subscriptionTier = 'pro';
          document.body.dataset.subscription = 'pro';
          applyBrandTheme();
          renderAll();
          showToast('DoctorAI Pro is active on this device.');
        } else { entitlementExpiresAt = null; subscriptionTier = 'free'; document.body.dataset.subscription = 'free'; applyBrandTheme(); }
        renderEntitlementStatus();
        refreshMedicationCheckContext().catch(() => {});
        if (!entitlementTimer) entitlementTimer = window.setInterval(renderEntitlementStatus, 60000);
      } catch { if (revision === accountSessionRevision) { entitlementExpiresAt = null; subscriptionTier = 'free'; document.body.dataset.subscription = 'free'; renderEntitlementStatus(); } }
      finally { if (revision === accountSessionRevision) { entitlementReady = true; refreshMedicationCheckContext().catch(() => {}); } }
    })();
    entitlementRequestPromise = request;
    try { return await request; }
    finally { if (entitlementRequestPromise === request) entitlementRequestPromise = null; }
  }
  async function signOut() {
    const revision = ++accountSessionRevision;
    accountSessionReady = false;
    accountSessionVerification = 'pending';
    renderAuthStatus();
    renderHomePrescriptionAlert(); renderMedicationCheckState(); renderHealthAlerts(); renderStorageStatus();
    try {
      const response = await fetch('/api/auth/google', { method: 'DELETE' });
      if (!response.ok) throw new Error('Sign-out could not be confirmed.');
    } catch {
      if (revision !== accountSessionRevision) return;
      accountSessionReady = false;
      accountSessionVerification = 'failed';
      renderAuthStatus();
      renderHomePrescriptionAlert(); renderMedicationCheckState(); renderHealthAlerts(); renderStorageStatus();
      showToast('Could not confirm sign-out. Saved health notices are hidden while DoctorAI checks your sign-in.');
      loadAccountSession({ revalidate: true }).catch(() => {});
      return;
    }
    if (revision !== accountSessionRevision) return;
    accountSessionReady = true;
    accountSessionVerification = 'verified';
    renderAccountSession(null, '', '', true);
    closeProfile();
    showToast('Signed out. Health information saved on this device was not deleted.');
  }
  let googleSignInConfigured = false;
  let googleSignInConfigPromise = null;
  async function configureGoogleSignIn() {
    if (googleSignInConfigured) return;
    if (googleSignInConfigPromise) return googleSignInConfigPromise;
    googleSignInConfigPromise = configureGoogleSignInOnce();
    try { await googleSignInConfigPromise; } finally { googleSignInConfigPromise = null; }
  }
  async function configureGoogleSignInOnce() {
    if (!els.googleSigninButton || !els.googleSigninFallback) return;
    let clientId = '';
    try {
      const configResponse = await fetch('/api/auth/config', { headers: { accept: 'application/json' }, cache: 'no-store' });
      if (configResponse.ok) {
        const config = await configResponse.json();
        clientId = String(config.googleClientId || '').trim();
        medicationRulesVersion = String(config.medicationRulesVersion || '');
        refreshMedicationCheckContext().catch(() => {});
      }
    } catch { /* Keep the safe setup message below. */ }
    if (!clientId) {
      els.googleSigninButton.hidden = true;
      els.googleSigninFallback.hidden = false;
      setGoogleSigninStatus('Google sign-in needs the OAuth client ID for www.doctoraiworld.com before it can create a secure session.', 'setup');
      return;
    }
    if (!window.google?.accounts?.id) {
      setGoogleSigninStatus('Loading Google sign-in…');
      window.setTimeout(() => { configureGoogleSignIn().catch(() => {}); }, 500);
      return;
    }
    window.google.accounts.id.initialize({ client_id: clientId, callback: handleGoogleCredential, cancel_on_tap_outside: true });
    els.googleSigninButton.replaceChildren();
    window.google.accounts.id.renderButton(els.googleSigninButton, { theme: 'outline', size: 'large', text: 'continue_with', shape: 'rectangular', width: 280 });
    els.googleSigninButton.hidden = false;
    els.googleSigninFallback.hidden = true;
    googleSignInConfigured = true;
    setGoogleSigninStatus('Continue with Google to open your private DoctorAI workspace.');
  }
  async function handleGoogleCredential(response) {
    if (googleCredentialInFlight) return;
    if (!response?.credential) {
      setGoogleSigninStatus('Google sign-in was cancelled. No health information was changed.');
      return;
    }
    googleCredentialInFlight = true;
    const startingRevision = accountSessionRevision;
    const previousVerification = accountSessionVerification;
    const previousSessionReady = accountSessionReady;
    accountSessionReady = false;
    accountSessionVerification = 'pending';
    renderAuthStatus();
    renderHomePrescriptionAlert(); renderMedicationCheckState(); renderHealthAlerts(); renderStorageStatus();
    try {
      const result = await fetch('/api/auth/google', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ credential: response.credential }) });
      const payload = await result.json().catch(() => ({}));
      if (startingRevision !== accountSessionRevision) return;
      if (!result.ok) {
        const error = new Error(payload.error || 'Secure session endpoint unavailable');
        error.status = result.status;
        throw error;
      }
      const localScope = await deriveLocalHealthScope(payload.user);
      if (startingRevision !== accountSessionRevision) return;
      const loginRevision = ++accountSessionRevision; accountSessionReady = true; accountSessionVerification = 'verified';
      const sameAccount = String(authUser?.email || '').toLowerCase() === String(payload.user?.email || '').toLowerCase();
      if (!sameAccount) { entitlementReady = false; renderAccountSession(payload.user || null, payload.medicationLoginId, localScope); }
      await loadEntitlement({ force: true });
      if (loginRevision !== accountSessionRevision) return;
      if (sameAccount) renderAccountSession(payload.user || null, payload.medicationLoginId, localScope);
      closeGoogleSignIn();
      showToast('Signed in to your private DoctorAI workspace.');
    } catch (error) {
      if (startingRevision !== accountSessionRevision) return;
      accountSessionReady = previousSessionReady;
      accountSessionVerification = previousVerification;
      renderAuthStatus();
      renderHomePrescriptionAlert(); renderMedicationCheckState(); renderHealthAlerts(); renderStorageStatus();
      if (error?.status === 401) {
        setGoogleSigninStatus('Google sign-in could not be verified. Please try again and choose your Google account once more.', 'setup');
      } else if (error?.status === 429) {
        setGoogleSigninStatus('Too many sign-in attempts. Please wait a few minutes, then try again.', 'setup');
      } else {
        setGoogleSigninStatus('DoctorAI could not create your secure session. Please check your connection and try again. No health information was changed.', 'setup');
      }
    } finally { googleCredentialInFlight = false; }
  }
  let googleSigninReturnFocus = null;
  function openGoogleSignIn() {
    const opener = els.drawer.hidden ? document.activeElement : profileReturnFocus;
    closeProfile();
    if (!els.googleSigninModal) return;
    if (!els.googleSigninModal.open) {
      googleSigninReturnFocus = opener instanceof HTMLElement && opener !== document.body ? opener : null;
      els.googleSigninModal.showModal();
    }
    configureGoogleSignIn();
  }
  function closeGoogleSignIn() { if (els.googleSigninModal?.open) els.googleSigninModal.close(); }
  function renderCareHome() {
    const copy = $('#care-pattern-copy');
    if (!copy) return;
    const insight = getSymptomPatternInsights(state.timeline)[0];
    copy.textContent = insight
      ? `Your log mentions ${insight.family.label.toLowerCase()} alongside ${insight.context.label} on ${insight.count} different days in the last 45 days.`
      : 'Log symptoms and what was happening around them. Repeated observations can help you prepare questions.';
  }

  let careSummaryDraft = null;
  let appointmentRequestDraft = null;
  let preparationReturnFocus = false;
  function discardPreparationDrafts(closeDialog = false, clearDialogContent = false) {
    careSummaryDraft = null;
    appointmentRequestDraft = null;
    $('#care-summary-print')?.remove();
    document.body.classList.remove('care-printing');
    if (closeDialog) { preparationReturnFocus = false; closeModal(); }
    if (closeDialog || clearDialogContent) els.modalBody.innerHTML = '';
  }
  function focusPreparationTitle() {
    if (!els.modalTitle) return;
    els.modalTitle.setAttribute('tabindex', '-1');
    els.modalTitle.focus();
  }
  const briefDate = value => {
    const date = String(value || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return '';
    const parsed = new Date(`${date}T12:00:00`);
    return Number.isNaN(parsed.getTime()) || parsed.getFullYear() !== Number(date.slice(0, 4)) || parsed.getMonth() + 1 !== Number(date.slice(5, 7)) || parsed.getDate() !== Number(date.slice(8, 10)) ? '' : date;
  };
  const briefLocalDate = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  function updateBriefPeriod(form) {
    const since = briefDate(form.elements.since.value);
    const today = briefLocalDate(new Date());
    let available = 0;
    form.querySelectorAll('.care-summary-choice').forEach(choice => {
      const date = briefDate(choice.dataset.briefDate);
      const visible = !choice.hasAttribute('data-brief-date') || ((!since || (date && date >= since)) && (!date || date <= today));
      choice.hidden = !visible;
      if (!visible) choice.querySelector('input').checked = false;
      else available++;
    });
    form.querySelectorAll('fieldset').forEach(group => {
      const hasRecords = !!group.querySelector('.care-summary-choice:not([hidden])');
      group.querySelector('[data-brief-empty]').hidden = hasRecords;
      group.hidden = !hasRecords;
    });
    form.querySelector('[data-brief-empty-all]').hidden = available > 0;
    const selected = form.querySelectorAll('.care-summary-choice:not([hidden]) input:checked').length;
    form.querySelector('[data-brief-count]').textContent = `${selected} of ${available} saved records selected for your brief. Saved medicine details are shown separately from dated notes; check which medicines you still take.`;
  }
  function openPersonalOverview() {
    if (!currentHealthOwnerReady()) return;
    const oneLine = (value, limit = 420) => {
      const text = String(value || '').replace(/\s+/g, ' ').trim();
      return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
    };
    const detailSection = (title, entries, className = '') => {
      const saved = entries.filter(([, value]) => value);
      if (!saved.length) return '';
      return `<section class="personal-overview-section${className ? ` ${className}` : ''}"><h3>${escapeHTML(title)}</h3><dl>${saved.map(([label, value]) => `<div><dt>${escapeHTML(label)}</dt><dd>${escapeHTML(value)}</dd></div>`).join('')}</dl></section>`;
    };
    const listSection = (title, entries, emptyMessage) => {
      const content = entries.length
        ? `<ul>${entries.map(entry => `<li>${escapeHTML(entry)}</li>`).join('')}</ul>`
        : `<p class="personal-overview-empty">${escapeHTML(emptyMessage)}</p>`;
      return `<section class="personal-overview-section"><h3>${escapeHTML(title)}</h3>${content}</section>`;
    };
    const profileRows = [
      ['Name', oneLine(state.profile.name, 100)],
      ['Blood type', oneLine(state.profile.bloodType, 80)],
      ['Conditions & history', oneLine(state.profile.conditions)],
      ['Allergies & reactions', oneLine(state.profile.allergies)],
      ['Personal notes', oneLine(state.profile.notes, 900)]
    ];
    const sections = [];
    const profileSection = detailSection('Health details you saved', profileRows);
    if (profileSection) sections.push(profileSection);

    const medicines = state.medications.slice(0, 12).map(item => oneLine([
      item.name,
      item.dose,
      item.frequency,
      item.status === 'missed' ? 'Marked missed today' : ''
    ].filter(Boolean).join(' · '), 320)).filter(Boolean);
    sections.push(listSection('Saved medicines', medicines, 'No medicines saved yet.'));

    const today = new Date();
    const localToday = new Date(today.getTime() - today.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const appointments = upcomingAppointments()
      .filter(item => item.date && item.date >= localToday)
      .slice(0, 6)
      .map(item => oneLine([formatDate(item.date), item.time ? formatTime(item.time) : '', item.title, item.provider, item.location].filter(Boolean).join(' · '), 320));
    sections.push(listSection('Upcoming appointments', appointments, 'No upcoming appointments saved.'));

    const sortNewest = items => items.slice().sort((a, b) => `${b.date || ''} ${b.time || ''}`.localeCompare(`${a.date || ''} ${a.time || ''}`));
    const symptoms = sortNewest(state.timeline.filter(item => item.type === 'symptom')).slice(0, 5).map(item => oneLine([
      formatDate(item.date),
      symptomName(item),
      symptomSeverity(item.severity) === null ? '' : `Intensity ${symptomSeverity(item.severity)}/10`,
      item.triggers ? `Context: ${item.triggers}` : '',
      item.notes || item.context
    ].filter(Boolean).join(' · '), 360));
    sections.push(listSection('Recent symptom notes', symptoms, 'No symptom notes saved yet.'));

    const measurements = sortNewest(state.measurements).slice(0, 5).map(item => oneLine([
      formatDate(item.date),
      String(item.type || 'Measurement').replace(/-/g, ' '),
      item.value,
      item.unit,
      item.note
    ].filter(Boolean).join(' · '), 300));
    sections.push(listSection('Recent measurements', measurements, 'No measurements saved yet.'));

    const otherNotes = sortNewest(state.timeline.filter(item => !['symptom', 'medication', 'appointment', 'result'].includes(item.type))).slice(0, 5).map(item => oneLine([
      formatDate(item.date), item.title, item.description
    ].filter(Boolean).join(' · '), 320));
    if (otherNotes.length) sections.push(listSection('Other recent notes', otherNotes, ''));

    const openTasks = state.tasks.filter(item => !item.done).slice(0, 6).map(item => oneLine([item.label, item.detail].filter(Boolean).join(' · '), 240));
    if (openTasks.length) sections.push(listSection('Reminders to review', openTasks, ''));

    const memorySummary = state.memoryEnabled
      ? `On · ${state.memoryDetails.length} approved detail${state.memoryDetails.length === 1 ? '' : 's'} may be used in new chats${state.memoryDetails.length ? `: ${state.memoryDetails.map(detail => oneLine(detail, 140)).join('; ')}` : ''}`
      : 'Off · saved Health Memory details are not used in chat';
    sections.push(detailSection('Health Memory', [['Status', memorySummary]]));

    const hasSavedDetails = Boolean(
      Object.values(state.profile).some(value => String(value || '').trim()) ||
      state.medications.length || upcomingAppointments().length || state.timeline.length || state.measurements.length || state.tasks.length
    );
    if (!hasSavedDetails) sections.unshift('<section class="personal-overview-section personal-overview-start"><h3>Your overview is ready to build</h3><p>Add only the health details you want to keep. They will appear here when saved.</p><button type="button" class="secondary-button" data-modal="health">Add health details</button></section>');

    setModal('Your personal overview', 'Private rundown', `<div class="personal-overview-dialog"><p class="personal-overview-intro">A quick view of the details saved in your Health Hub. This is based on your notes and may be incomplete or out of date.</p><p class="personal-overview-generated">Updated from your saved information · ${escapeHTML(today.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }))}</p><div class="personal-overview-sections">${sections.join('')}</div><p class="personal-overview-safety"><strong>Your record, for your reference.</strong> Check details with your healthcare professional. This overview does not identify causes, diagnose conditions or recommend treatment changes. Do not use it for emergencies.</p><div class="modal-actions"><button type="button" class="secondary-button" data-close-modal>Close overview</button><button type="button" class="primary-button" data-modal="health">Edit health details <span aria-hidden="true">${iconMarkup('arrow')}</span></button></div></div>`);
  }

  function openTodayPlan() {
    const oneLine = (value, limit = 240) => {
      const text = String(value || '').replace(/\s+/g, ' ').trim();
      return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
    };
    const now = new Date();
    const localToday = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const currentMedications = currentMedicationRecords().slice(0, 8);
    const recentSymptoms = state.timeline.filter(item => item.type === 'symptom').sort((left, right) => symptomDateValue(right).localeCompare(symptomDateValue(left))).slice(0, 4);
    const nextAppointment = upcomingAppointments().find(item => !item.date || item.date >= localToday);
    const openTasks = state.tasks.filter(item => !item.done).slice(0, 3);
    const profileDetails = [
      ['Name', oneLine(state.profile.name, 100)],
      ['Blood type', oneLine(state.profile.bloodType, 60)],
      ['Conditions & history', oneLine(state.profile.conditions)],
      ['Allergies & reactions', oneLine(state.profile.allergies)],
      ['Important notes', oneLine(state.profile.notes, 360)]
    ].filter(([, value]) => value);
    const medicationMarkup = currentMedications.length
      ? `<ul class="today-dashboard-list">${currentMedications.map(item => {
          const status = item.status === 'taken' ? 'Taken today' : item.status === 'missed' ? 'Marked missed' : 'To review today';
          const details = [item.dose, item.frequency, item.time ? formatTime(item.time) : ''].filter(Boolean).join(' · ');
          return `<li><span class="today-dashboard-list-icon medicine" aria-hidden="true">${iconMarkup('capsule')}</span><span><b>${escapeHTML(oneLine(item.name, 100) || 'Saved medicine')}</b><small>${escapeHTML(details || 'Check the saved label instructions')}</small><em>${escapeHTML(status)}</em></span></li>`;
        }).join('')}</ul>`
      : '<div class="today-dashboard-empty"><p>No current medicines saved.</p><button type="button" class="secondary-button" data-modal="medication"> <span data-doctorai-icon="add" aria-hidden="true"></span> Add medication</button></div>';
    const symptomMarkup = recentSymptoms.length
      ? `<ul class="today-dashboard-list">${recentSymptoms.map(item => {
          const severity = symptomSeverity(item.severity);
          const details = [formatDate(item.date), severity === null ? '' : `${severity}/10 intensity`, oneLine(item.triggers || item.context || item.notes, 120)].filter(Boolean).join(' · ');
          return `<li><span class="today-dashboard-list-icon symptom" aria-hidden="true">${iconMarkup('pulse')}</span><span><b>${escapeHTML(oneLine(symptomName(item), 100))}</b><small>${escapeHTML(details || 'Saved symptom note')}</small></span></li>`;
        }).join('')}</ul>`
      : '<div class="today-dashboard-empty"><p>No recent symptoms recorded.</p><button type="button" class="secondary-button" data-modal="symptom"> <span data-doctorai-icon="add" aria-hidden="true"></span> Log a symptom</button></div>';
    const profileMarkup = profileDetails.length
      ? `<dl class="today-dashboard-facts">${profileDetails.map(([label, value]) => `<div><dt>${escapeHTML(label)}</dt><dd>${escapeHTML(value)}</dd></div>`).join('')}</dl>`
      : '<div class="today-dashboard-empty"><p>No personal health details saved yet.</p><button type="button" class="secondary-button" data-modal="health">Add health details</button></div>';
    const plan = [];
    if (currentMedications.length) {
      const due = currentMedications.filter(item => !['taken', 'missed'].includes(item.status)).length;
      plan.push(['medicines', 'Review your medicine routine', `${due ? `${due} saved ${due === 1 ? 'medicine is' : 'medicines are'} still to review today.` : 'Your saved medicine statuses are up to date.'} Take medicines only as directed on the prescription label or by your clinician.`]);
    }
    if (recentSymptoms.length) {
      const latest = recentSymptoms[0];
      plan.push(['symptoms', `Check in on ${oneLine(symptomName(latest), 80)}`, 'Record whether it changed and what was happening around it. This can help you describe a pattern without guessing the cause.']);
    }
    if (nextAppointment) plan.push(['appointment', 'Prepare for your next appointment', `${formatDate(nextAppointment.date)}${nextAppointment.time ? ` at ${formatTime(nextAppointment.time)}` : ''}. Add the main concern or question you want to remember.`]);
    if (openTasks.length) plan.push(['tasks', 'Finish one small health task', oneLine(openTasks[0].label || openTasks[0].detail, 180) || 'Review your next saved health task.']);
    plan.push(['wellbeing', 'Keep today manageable', 'Follow any advice already given by your healthcare team. Choose ordinary meals, fluids, rest or gentle activity only when appropriate for you and any restrictions you have.']);
    const planMarkup = plan.slice(0, 4).map(([tone, title, copy], index) => `<li class="today-dashboard-step ${escapeHTML(tone)}"><span>${index + 1}</span><div><b>${escapeHTML(title)}</b><p>${escapeHTML(copy)}</p></div></li>`).join('');
    const appointmentMarkup = nextAppointment
      ? `<div class="today-dashboard-appointment"><span aria-hidden="true">${iconMarkup('clock')}</span><div><b>${escapeHTML(nextAppointment.title || 'Upcoming appointment')}</b><small>${escapeHTML([formatDate(nextAppointment.date), nextAppointment.time ? formatTime(nextAppointment.time) : '', nextAppointment.provider].filter(Boolean).join(' · '))}</small></div></div>`
      : '<p class="today-dashboard-no-appointment">No upcoming appointment saved.</p>';
    const medicationGuidance = medicationGuidanceMarkup(currentMedications);
    const verifiedMedicationGuidance = verifiedMedicationEducationMarkup(currentMedications);
    const verifiedSymptomGuidance = verifiedSymptomEducationMarkup(recentSymptoms);
    const savedCount = currentMedications.length + recentSymptoms.length + profileDetails.length + (nextAppointment ? 1 : 0);
    setModal('Your health briefing', 'Private daily overview', `<div class="today-dashboard"><section class="today-dashboard-summary"><div><p>Updated ${escapeHTML(now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }))}</p><h3>${savedCount ? 'Everything important, in one view' : 'Start building your health briefing'}</h3><span>${savedCount ? `${savedCount} saved detail${savedCount === 1 ? '' : 's'} brought together privately.` : 'Add the information you want DoctorAI to organise.'}</span></div><span class="today-dashboard-summary-mark" aria-hidden="true">${iconMarkup('overview', 26)}</span></section><div class="today-dashboard-grid"><section class="today-dashboard-section"><div class="today-dashboard-heading"><div><p>Current routine</p><h3>Medications and timings</h3></div><button type="button" data-today-view="medications">View all</button></div>${medicationMarkup}</section><section class="today-dashboard-section"><div class="today-dashboard-heading"><div><p>Recent notes</p><h3>Symptoms</h3></div><button type="button" data-today-view="symptoms">View diary</button></div>${symptomMarkup}</section><section class="today-dashboard-section"><div class="today-dashboard-heading"><div><p>Your saved information</p><h3>About you</h3></div><button type="button" data-modal="health">Edit</button></div>${profileMarkup}</section><section class="today-dashboard-section"><div class="today-dashboard-heading"><div><p>Coming up</p><h3>Next appointment</h3></div><button type="button" data-today-view="appointments">View all</button></div>${appointmentMarkup}</section></div>${verifiedMedicationGuidance}${verifiedSymptomGuidance}<section class="today-dashboard-section today-ai-briefing"><div class="today-dashboard-heading"><div><p>DoctorAI briefing</p><h3>Personalised points to review</h3></div><span>AI assisted</span></div><div id="today-ai-output" class="today-ai-output loading" role="status" aria-live="polite"><span class="thinking-dots" aria-hidden="true"><i></i><i></i><i></i></span><p>Reviewing only the recent symptom notes you chose to save…</p></div></section><section class="today-dashboard-section today-medication-guidance"><div class="today-dashboard-heading"><div><p>Medication support</p><h3>Tips from your saved labels</h3></div><span>Review first</span></div>${medicationGuidance}</section><section class="today-dashboard-section today-dashboard-plan"><div class="today-dashboard-heading"><div><p>Your plan for today</p><h3>Small, useful next steps</h3></div><span>Ready now</span></div><ol>${planMarkup}</ol></section><p class="today-dashboard-safety"><strong>Education and organisation—not diagnosis or a treatment plan.</strong> DoctorAI does not prescribe, recommend starting medication, or confirm that medicines are safe together. Verify medicine advice and possible interactions with a pharmacist or prescriber. If a symptom is sudden, severe or rapidly worsening, contact an appropriate healthcare or emergency service.</p><div class="modal-actions"><button type="button" class="secondary-button" data-close-modal>Close</button><button type="button" class="primary-button" data-open-summary>Build a visit brief <span aria-hidden="true">${iconMarkup('arrow')}</span></button></div></div>`);
    void loadTodayIntelligence(recentSymptoms);
  }

  function buildTodayPlanPrompt(values) {
    const compact = (value, max = 220) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
    const context = [];
    if (values.useSymptoms) {
      const symptoms = state.timeline.filter(item => item.type === 'symptom').sort((left, right) => symptomDateValue(right).localeCompare(symptomDateValue(left))).slice(0, 4).map(item => {
        const severity = symptomSeverity(item.severity);
        return [formatDate(item.date), symptomName(item), severity === null ? '' : `intensity ${severity}/10`, compact(item.triggers || item.context || item.notes, 160)].filter(Boolean).join(' · ');
      });
      if (symptoms.length) context.push(`Recent symptom notes: ${symptoms.join(' | ')}`);
    }
    if (values.useMedications) {
      const medications = state.medications.slice(0, 8).map(item => [compact(item.name, 100), compact(item.dose, 60), compact(item.frequency, 60), item.time ? formatTime(item.time) : '', compact(item.status, 30)].filter(Boolean).join(' · '));
      if (medications.length) context.push(`Medication schedule for organisation only: ${medications.join(' | ')}`);
    }
    if (values.useAppointments) {
      const appointments = upcomingAppointments().slice(0, 3).map(item => [formatDate(item.date), item.time ? formatTime(item.time) : '', compact(item.title, 100), compact(item.provider, 100)].filter(Boolean).join(' · '));
      if (appointments.length) context.push(`Upcoming appointments: ${appointments.join(' | ')}`);
    }
    if (values.useResults) {
      const measurements = state.measurements.slice().sort((left, right) => String(right.date || '').localeCompare(String(left.date || ''))).slice(0, 5).map(item => [formatDate(item.date), compact(item.type, 60), compact(item.value, 80), compact(item.unit, 40)].filter(Boolean).join(' · '));
      const results = state.timeline.filter(item => item.type === 'result').sort((left, right) => String(right.date || '').localeCompare(String(left.date || ''))).slice(0, 4).map(item => [formatDate(item.date), compact(item.title, 120), compact(item.description, 180)].filter(Boolean).join(' · '));
      const savedResults = [...measurements, ...results].slice(0, 7);
      if (savedResults.length) context.push(`Recent saved results and measurements, without interpretation: ${savedResults.join(' | ')}`);
    }
    if (values.useMemory) {
      const memory = approvedChatMemory();
      if (memory.length) context.push(`Approved Health Memory: ${memory.join(' | ')}`);
    }
    const approvedContext = context.length ? context.join('\n') : 'No saved health details were approved for this request.';
    return `Create a gentle plan for today. I feel ${compact(values.feeling, 40)} and my chosen focus is ${compact(values.focus, 80)}.\n\nUse only this approved context:\n${approvedContext}\n\nGive me: (1) one supportive sentence, (2) up to three practical low-risk actions for today, (3) one useful thing I could record or prepare, and (4) a brief note about when professional advice may be appropriate. Keep it concise and easy to scan. You may suggest ordinary options such as regular meals, hydration, rest, gentle movement, taking medicines only as already directed, or appointment preparation. Do not diagnose, infer a cause, infer medicine effects, compare medicines, or assess medicine safety; the saved medicine schedule is for organisation only. Do not prescribe a diet, recommend supplements, fasting, strenuous exercise, medication changes, or claim that an activity is safe for a specific condition. If the saved information makes an activity or food suggestion uncertain, say that clearly and suggest checking with a qualified professional.`;
  }

  function createTodayPlan(form, values) {
    if (!values.feeling || !values.focus || !values.confirmTodayPlan) {
      showToast('Complete the check-in and confirm the safety note first.');
      form.querySelector(':invalid')?.focus();
      return;
    }
    const prompt = buildTodayPlanPrompt(values);
    closeModal();
    if (!authUser) {
      fillChat(prompt);
      showToast('Sign in to create your private Today plan. Your draft is ready to review.');
      openGoogleSignIn();
      return;
    }
    showView('ask', true, true);
    void sendChat(prompt);
  }

  function openCareSummary() {
    discardPreparationDrafts();
    const latest = items => items.slice().sort((a,b) => String(b.date || '').localeCompare(String(a.date || ''))).slice(0,100);
    const symptoms = latest(state.timeline.filter(item => item.type === 'symptom'));
    const diaryQuestions = latest(state.timeline.filter(item => item.type === 'question' && item.source === 'user-question'));
    const measurements = latest(state.measurements);
    const notes = latest(state.timeline.filter(item => item.type === 'medication'));
    const legacyProfileDetail = (value, qualifier) => {
      const detail = String(value || '').replace(/\s+/g, ' ').trim();
      return detail ? `${detail} (older entry; ${qualifier} unreviewed)` : '';
    };
    const conditionDetails = Array.isArray(state.profile.conditionEntries)
      ? state.profile.conditionEntries.map(item => {
        const label = String(item?.label || '').trim();
        if (!label) return '';
        const status = item.source === 'legacy' ? 'older entry; status unreviewed' : ({ current: 'current', historical: 'historical', unsure: 'unsure' }[item.status] || 'status unsure');
        return `Conditions & history: ${label} (${status})`;
      }).filter(Boolean)
      : [legacyProfileDetail(state.profile.conditions, 'status')].filter(Boolean).map(value => `Conditions & history: ${value}`);
    const allergyDetails = Array.isArray(state.profile.allergyEntries)
      ? state.profile.allergyEntries.map(item => {
        const substance = String(item?.substance || '').trim();
        if (!substance) return '';
        const reaction = String(item.reaction || '').trim();
        const certainty = item.source === 'legacy' || item.certainty === 'legacy' ? 'older entry; certainty unreviewed' : ({ confirmed: 'recorded as confirmed by you', suspected: 'possible reaction', unsure: 'unsure' }[item.certainty] || 'certainty unsure');
        return `Allergies & reactions: ${substance}${reaction ? `; reaction: ${reaction}` : ''} (${certainty})`;
      }).filter(Boolean)
      : [legacyProfileDetail(state.profile.allergies, 'certainty')].filter(Boolean).map(value => `Allergies & reactions: ${value}`);
    const symptomBriefText = item => {
      const severity = symptomSeverity(item.severity);
      const notes = String(item.notes || '').trim();
      const description = item.source === 'symptom-diary' ? '' : String(item.description || '').trim();
      const details = [
        ['Date', item.date], ['Time', item.time], ['Intensity', severity === null ? '' : `${severity}/10`],
        ['Duration', item.duration], ['Where', item.location], ['Pattern', item.frequency],
        ['Feels like', item.quality], ['Alongside', item.associatedSymptoms],
        ['Impact', item.impact && symptomImpactLabels[item.impact]], ['Tried', item.interventions],
        ['Context', item.context], ['Possible triggers', item.triggers], ['Notes', notes],
        ['Saved description', description !== notes ? description : '']
      ].filter(([, value]) => String(value ?? '').trim());
      return [symptomName(item), ...details.map(([label, value]) => `${label}: ${String(value).trim()}`)].join(' · ');
    };
    const groups = [
      { title: 'What I noticed', dates: symptoms.map(item => briefDate(item.date)), items: symptoms.map(symptomBriefText) },
      { title: 'Questions saved in my diary', dates: diaryQuestions.map(item => briefDate(item.date)), items: diaryQuestions.map(item => [item.date, String(item.description || '').trim()].filter(Boolean).join(' · ')) },
      { title: 'Saved medicine details (not date filtered)', items: state.medications.map(item => [item.name, item.dose, item.frequency, item.instructions, item.startDate ? `Saved start date: ${item.startDate}` : '', item.endDate ? `Saved end date: ${item.endDate}` : ''].filter(Boolean).join(' · ')) },
      { title: 'Saved health profile (not date filtered)', items: [...conditionDetails, ...allergyDetails, ...[['Blood type', state.profile.bloodType], ['Profile notes', state.profile.notes]].filter(([, value]) => String(value || '').trim()).map(([label, value]) => `${label}: ${String(value).trim()}`)] },
      { title: 'Measurements recorded', dates: measurements.map(item => briefDate(item.date)), items: measurements.map(item => [item.type || item.label, item.value, item.unit, item.systolic ? `${item.systolic}/${item.diastolic}` : '', item.date, item.note].filter(value => value !== '' && value !== undefined && value !== null).join(' · ')) },
      { title: 'Past medicine changes and notes (not current list)', dates: notes.map(item => briefDate(item.date)), items: notes.map(item => [medicineHistoryLabel(item), item.date, item.title, item.description].filter(Boolean).join(' · ')) }
    ];
    careSummaryDraft = { groups, appointments: state.appointments.slice(), html: '' };
    const today = briefLocalDate(new Date());
    const monthAgo = new Date(); monthAgo.setDate(monthAgo.getDate() - 30);
    const lastVisit = state.appointments.map(item => briefDate(item.date)).filter(date => date && date < today).sort().at(-1);
    const since = lastVisit || briefLocalDate(monthAgo);
    setModal('Prepare for my appointment', 'Build your visit brief', `<form class="care-summary-form" data-care-summary-form>
      <p>Choose the health details you want to discuss, add your own questions, then review your brief before copying or printing it. Nothing is selected automatically, and it stays on this device until you choose to share.</p>
      <label>Show notes from<input type="date" name="since" value="${since}" max="${today}"></label>
      <p>${lastVisit ? 'Starts at your latest past appointment date. Change it if that visit did not take place.' : 'Starts with the last 30 days. Choose the date of your last visit, or clear it to see all available notes.'}</p>
      <p data-brief-count role="status"></p>
      <label>What matters most at this visit?<textarea name="focus" rows="2" maxlength="500" placeholder="The one thing I most want to discuss…"></textarea></label>
      <label>Questions or topics to discuss<textarea name="questions" rows="3" maxlength="2000" placeholder="Put your most important question first. Add one question per line."></textarea></label>
      <label>Appointment (optional)<select name="appointment"><option value="">No appointment selected</option>${careSummaryDraft.appointments.map((item,i) => `<option value="${i}">${escapeHTML([item.title,item.date].filter(Boolean).join(' · '))}</option>`).join('')}</select></label>
      ${groups.map((group,g) => `<fieldset><legend>${escapeHTML(group.title)}</legend>${group.items.map((text,i) => `<label class="care-summary-choice"${group.dates ? ` data-brief-date="${group.dates[i]}"` : ''}><input type="checkbox" name="entry" value="${g}:${i}"><span>${escapeHTML(text || 'Saved entry — check details before sharing')}</span></label>`).join('')}<p data-brief-empty>No saved records in this date range. You can still add your main concern and questions.</p></fieldset>`).join('')}
      <p data-brief-empty-all>No saved records in this period yet. Start with what matters most and the questions you want to ask.</p>
      <p>Nothing is selected automatically. Up to 100 recent records per dated section are available. Clear the date to include records with missing or older date formats. Medicine details are your saved notes, not verified prescription instructions.</p>
      <p>Check dates, names and doses before sharing. DoctorAI does not diagnose, prescribe or recommend treatment changes.</p>
      <div class="modal-actions"><button type="button" class="secondary-button" data-close-modal>Cancel</button><button type="submit" class="primary-button">Review my visit brief <span aria-hidden="true">${iconMarkup('arrow')}</span></button></div></form>`);
    const form = $('[data-care-summary-form]');
    form.elements.since.addEventListener('change', () => updateBriefPeriod(form));
    form.addEventListener('change', event => { if (event.target.matches('input[name="entry"]')) updateBriefPeriod(form); });
    updateBriefPeriod(form);
    focusPreparationTitle();
  }

  function reviewCareSummary(form) {
    if (!careSummaryDraft) return;
    const data = new FormData(form);
    updateBriefPeriod(form);
    const chosen = new Set([...form.querySelectorAll('.care-summary-choice:not([hidden]) input:checked')].map(input => input.value));
    const selectedAppointment = data.get('appointment');
    const appointment = selectedAppointment === '' ? null : careSummaryDraft.appointments[Number(selectedAppointment)];
    const sections = [];
    const addSection = (title, items, priority = false) => {
      if (items.length) sections.push({ title, items, priority });
    };
    const focusItems = String(data.get('focus') || '').slice(0,500).split(/\r?\n/).map(value => value.trim()).filter(Boolean);
    addSection('What matters most', focusItems, true);
    const questionItems = String(data.get('questions') || '').slice(0,2000).split(/\r?\n/).map(value => value.trim()).filter(Boolean);
    addSection('Questions to ask', questionItems, true);
    careSummaryDraft.groups.forEach((group, g) => {
      const items = group.items.filter((value, i) => chosen.has(`${g}:${i}`));
      addSection(group.title, items);
    });
    const since = briefDate(data.get('since'));
    const appointmentDetails = appointment ? [appointment.title,appointment.provider,appointment.date,appointment.time,appointment.location,appointment.note || appointment.notes].filter(Boolean).join(' · ') : '';
    if (!sections.length && !appointmentDetails) { showToast('Select a health detail or add a question to build your visit brief first.'); return; }
    careSummaryDraft.form = form;
    careSummaryDraft.html = `<h1>Things to discuss at my appointment</h1><p>Prepared ${escapeHTML(new Date().toLocaleDateString('en-GB'))} · Personal record</p><p>${since ? `Notes from ${escapeHTML(since)} through ${briefLocalDate(new Date())}, inclusive.` : 'All available dated notes through today.'} Saved medicine details are not date filtered; check which medicines you still take.</p>${appointmentDetails ? `<section><h2>Appointment</h2><p>${escapeHTML(appointmentDetails)}</p></section>` : ''}${sections.map(section => `<section class="care-brief-section${section.priority ? ' care-brief-priority' : ''}"><h2>${escapeHTML(section.title)}</h2><ul>${section.items.map(value => `<li>${escapeHTML(value)}</li>`).join('')}</ul></section>`).join('')}<hr><p>Selected, self-reported information only; this may not be a complete medical record. These are recorded observations, not a verified history of changes. Check all details with your clinician. DoctorAI does not diagnose, prescribe or recommend treatment changes.</p>`;
    setModal('Review my visit brief', 'Review before sharing', `<div class="care-summary-review"><p><b>Check that this includes only what you intend to share.</b> If you need to change a saved detail, close this brief and edit the original entry.</p><article id="care-summary-reviewed">${careSummaryDraft.html}</article><div class="care-print-actions"><button type="button" class="primary-button" data-print-care-summary>Print / save as PDF</button><button type="button" class="secondary-button" data-copy-care-summary>Copy visit brief</button><button type="button" class="secondary-button" data-edit-care-summary>Back to edit</button><button type="button" class="secondary-button" data-close-modal>Close</button></div><p><small>PDF saving uses your browser’s print dialog. Copying places this selected information on your device’s clipboard.</small></p></div>`);
    focusPreparationTitle();
  }

  function openAppointmentRequest() {
    discardPreparationDrafts();
    appointmentRequestDraft = { form: null, text: '' };
    setModal('Prepare an appointment request', 'Draft only', `<form class="modal-form appointment-request-form" data-appointment-request-form>
      <p>Write a request to copy into a clinic's own contact channel. DoctorAI does not send this draft, contact a clinic or book an appointment.</p>
      <label>Clinic or service (optional)<input name="clinic" type="text" maxlength="120" autocomplete="off" placeholder="Clinic name, if known"></label>
      <label>Reason for requesting a visit <span aria-hidden="true">*</span><textarea name="reason" rows="3" maxlength="500" required placeholder="In your own words, what would you like to discuss?"></textarea></label>
      <label>Preferred days or times (optional)<input name="preferred" type="text" maxlength="240" autocomplete="off" placeholder="For example, weekday mornings"></label>
      <label>Questions to ask (optional)<textarea name="questions" rows="3" maxlength="1000" placeholder="Add questions you want the clinic to know about."></textarea></label>
      <p class="appointment-request-boundary">This is not for emergencies. If you need urgent care, contact local urgent or emergency services. No request is saved or sent by DoctorAI.</p>
      <div class="modal-actions"><button type="button" class="secondary-button" data-close-modal>Cancel</button><button type="submit" class="primary-button">Review request draft</button></div></form>`);
    focusPreparationTitle();
  }

  function reviewAppointmentRequest(form) {
    const data = new FormData(form);
    const reason = String(data.get('reason') || '').trim().slice(0, 500);
    if (!reason) { showToast('Add a reason for requesting the visit.'); form.elements.reason?.focus(); return; }
    const clinic = String(data.get('clinic') || '').trim().slice(0, 120);
    const preferred = String(data.get('preferred') || '').trim().slice(0, 240);
    const questions = String(data.get('questions') || '').trim().slice(0, 1000);
    const lines = ['Appointment request draft', clinic ? `Clinic or service: ${clinic}` : '', `Reason: ${reason}`, preferred ? `Preferred days or times: ${preferred}` : '', questions ? `Questions: ${questions}` : '', 'This is a request draft only. No appointment is booked.'].filter(Boolean);
    appointmentRequestDraft = { form, text: lines.join('\n\n') };
    setModal('Review appointment request', 'Check before copying', `<div class="care-summary-review"><p><b>No appointment has been requested or booked.</b> Check this draft, then copy it if you want to contact the clinic yourself.</p><article id="appointment-request-reviewed"><h2>Appointment request draft</h2>${lines.slice(1, -1).map(line => `<p>${escapeHTML(line)}</p>`).join('')}<p><b>This is a request draft only. No appointment is booked.</b></p></article><div class="care-print-actions"><button type="button" class="primary-button" data-copy-appointment-request>Copy request draft</button><button type="button" class="secondary-button" data-edit-appointment-request>Back to edit</button><button type="button" class="secondary-button" data-close-modal>Close</button></div><p><small>Copying places this draft on your device's clipboard. You decide whether and where to send it.</small></p></div>`);
    focusPreparationTitle();
  }

  function printCareSummary() {
    if (!careSummaryDraft?.html) return;
    const old = $('#care-summary-print');
    if (old) old.remove();
    const printRoot = document.createElement('article');
    printRoot.id = 'care-summary-print'; printRoot.className = 'care-print-root';
    printRoot.innerHTML = careSummaryDraft.html;
    document.body.append(printRoot); document.body.classList.add('care-printing');
    const cleanup = () => {
      if (!printRoot.isConnected) return;
      printRoot.remove();
      document.body.classList.remove('care-printing');
    };
    window.addEventListener('afterprint', cleanup, { once: true });
    try { window.print(); } catch { cleanup(); showToast('Printing is unavailable here. Please open DoctorAI in your browser.'); }
  }

  let modalReturnFocus = null;
  function setModal(title, eyebrow, body) {
    const wasOpen = els.modal.open;
    if (!wasOpen) modalReturnFocus = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    els.modal.classList.toggle('today-plan-modal', eyebrow === 'Your private daily check-in' || eyebrow === 'Private daily overview');
    els.modalTitle.textContent = title;
    els.modalEyebrow.textContent = eyebrow;
    els.modalBody.innerHTML = body;
    if (els.modalBody.querySelector('[data-modal-form="health"]')) window.DoctorAITermProfile?.mount(els.modalBody, state.profile);
    const modalFeatures = { medication: 'medications', appointment: 'appointments', symptom: 'symptoms', measurement: 'results', health: 'health' };
    els.modalBody.querySelectorAll('.modal-choice').forEach(button => {
      const name = modalFeatures[button.dataset.modal] || (button.hasAttribute('data-close-modal') ? 'close' : '');
      const icon = button.querySelector(':scope > span:first-child');
      if (!name || !icon) return;
      icon.className = `feature-icon tone-${profileShortcutDefinition(name)?.tone || 'blue'}`;
      icon.setAttribute('aria-hidden', 'true');
      icon.dataset.doctoraiIcon = healthIconNames[name] || name;
      icon.innerHTML = profileShortcutIconMarkup(name);
    });
    window.DoctorAIIcons.hydrate(els.modalBody);
    if (!wasOpen) els.modal.showModal();
    // Each new form starts at its beginning, not the previous tool's scroll position.
    // The body is the shared scroll owner; reset the outer fallback as well.
    els.modal.scrollTop = 0;
    els.modalBody.scrollTop = 0;
    els.modalTitle.setAttribute('tabindex', '-1');
    els.modalTitle.focus({ preventScroll: true });
  }

  function persistProfileShortcuts() {
    profileShortcuts = normaliseProfileShortcuts(profileShortcuts);
    write('profile-shortcuts', profileShortcuts);
  }

  function openProfileShortcutPicker() {
    const available = profileShortcutDefinitions.filter(item => !profileShortcuts.includes(item.id));
    if (!available.length) {
      showToast('All available shortcuts are already pinned.');
      return;
    }
    const options = available.map(item => `<button type="button" class="profile-shortcut-choice" data-profile-shortcut-choice="${escapeHTML(item.id)}"><span class="profile-shortcut-icon tone-${escapeHTML(item.tone)}" aria-hidden="true">${profileShortcutIconMarkup(item.iconName)}</span><span><b>${escapeHTML(item.label)}</b> <small>${escapeHTML(item.description)}</small></span><span aria-hidden="true">${iconMarkup('add')}</span></button>`).join('');
    setModal('Add a shortcut', 'Personal shortcuts', `<div class="profile-shortcut-picker" role="list">${options}</div><p class="profile-shortcut-picker-note">When device storage is enabled, shortcut choices are saved as a local preference. They never include health information.</p>`);
  }

  function activateProfileShortcut(id) {
    const item = profileShortcutDefinition(id);
    if (!item) return;
    if (profileShortcutEditing) return;
    if (item.action === 'privacy') { openPrivacy(); return; }
    if (item.view) showView(item.view, true, true);
  }

  function openAddMenu() {
    setModal('Add to your health hub', 'Quick add', '<div class="modal-choice-grid"><button class="modal-choice" type="button" data-modal="medication"><span data-doctorai-icon="capsule" aria-hidden="true"></span><b>Medication</b><small>Add a prescription reminder</small></button><button class="modal-choice" type="button" data-modal="appointment"><span data-doctorai-icon="clock" aria-hidden="true"></span><b>Appointment</b><small>Save a visit or follow-up</small></button><button class="modal-choice" type="button" data-modal="symptom"><span data-doctorai-icon="pulse" aria-hidden="true"></span><b>Symptom</b><small>Add to your private diary</small></button><button class="modal-choice" type="button" data-modal="measurement"><span data-doctorai-icon="chart" aria-hidden="true"></span><b>Measurement</b><small>Log a health signal</small></button><button class="modal-choice" type="button" data-modal="health"><span data-doctorai-icon="health" aria-hidden="true"></span><b>Health detail</b><small>Update your profile</small></button><button class="modal-choice" type="button" data-close-modal><span data-doctorai-icon="close" aria-hidden="true"></span><b>Cancel</b><small>Return to your hub</small></button></div>');
  }

  function openMedicationModal(prefill = {}) {
    const editId = String(prefill.__editId || '').trim();
    const editing = Boolean(editId);
    const savedRefill = editing ? String(prefill.refill || '').trim() : '';
    if (editing) prefill = { ...prefill, refill: '' };
    const frequency = String(prefill.frequency || '');
    const doseUnitChoices = ['tablets', 'capsules', 'mL', 'mg', 'drops', 'patches', 'units'];
    const savedDoseUnit = String(prefill.doseUnit || '');
    const doseUnitChoice = doseUnitChoices.includes(savedDoseUnit) ? savedDoseUnit : savedDoseUnit ? 'other' : '';
    const customDoseUnit = doseUnitChoice === 'other' ? savedDoseUnit : '';
    const doseUnitOptions = ['<option value="">Choose if known</option>', ...doseUnitChoices.map(unit => `<option value="${escapeHTML(unit)}" ${doseUnitChoice === unit ? 'selected' : ''}>${escapeHTML(unit)}</option>`), `<option value="other" ${doseUnitChoice === 'other' ? 'selected' : ''}>Other unit</option>`].join('');
    const missing = Array.isArray(prefill.__missing) ? prefill.__missing.filter(Boolean) : [];
    const selectedCatalogue = editing && prefill.catalogueMatch?.productName === prefill.name ? prefill.catalogueMatch : null;
    const ingredientPrefill = Array.isArray(prefill.activeIngredients) ? prefill.activeIngredients.join('; ') : String(prefill.activeIngredients || '');
    const scanError = String(prefill.__scanError || '').trim();
    const scanNote = scanError
      ? '<div class="modal-help scan-result-note scan-result-error"><b>Photo scan not completed.</b><span>' + escapeHTML(scanError) + ' You can enter the details below or try another photo.</span></div>'
      : prefill.__scanned
        ? '<div class="modal-help scan-result-note"><b>Suggested details from the photo — not verified.</b><span>' + (missing.length ? 'Fields not read clearly: ' + escapeHTML(missing.join(', ')) + '. ' : '') + 'Check all filled and empty fields against the original before saving.</span></div>'
        : '';
    const hasLegacyMatch = Boolean(prefill.nzfProduct || prefill.nzfProductConfirmed || (Array.isArray(prefill.resolvedIngredients) && prefill.resolvedIngredients.length));
    const editNote = editing ? '<div class="modal-help scan-result-note"><b>Update saved medication details.</b><span>Leave the refill field blank to keep its current value' + (savedRefill && savedRefill !== 'Not set' ? ' (' + escapeHTML(savedRefill) + ')' : '') + '. Check “Clear saved refill date” to remove it.' + (hasLegacyMatch ? ' Older provider match details stay in this private record and are not used by the current check.' : '') + '</span></div>' : '';
    const requiresScanReview = Boolean(prefill.__scanned);
    setModal('Add a medication', 'Medication manager', scanNote + `<form class="modal-form" data-modal-form="medication" data-scan-attempted="${Boolean(prefill.__scanAttempted || prefill.__scanned)}" data-scan-review-required="${requiresScanReview}">
      <p class="medication-required-note"><b>* Required</b> for the medication name. Leave unknown strength and other details blank. If you enter label ingredients or review a scan, the matching confirmation box is required.</p>
      <p class="medication-form-error" id="medication-form-error" role="alert"></p>
      <div class="modal-form-grid">
        <div class="modal-field full medication-name-search"><label id="medication-name-label" for="manual-medication-name"><span>Medication name *</span></label><input id="manual-medication-name" name="name" required aria-required="true" maxlength="500" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="medication-name-results" aria-describedby="medication-name-help medication-search-status" placeholder="Start typing a medicine name" value="${escapeHTML(prefill.name || '')}"><div class="medication-name-results" id="medication-name-results" role="listbox" aria-labelledby="medication-name-label" hidden></div><small class="medication-form-hint" id="medication-name-help">Search the local NZ Pharmac list; it does not include every retail medicine. Choose only a full name and form that match your label. Source ingredients are not checked against it.</small><p class="medication-search-status" id="medication-search-status" role="status" aria-live="polite"></p><div class="medication-selected-product" id="medication-selected-product" hidden></div></div>
         <label class="modal-field"><span>Product strength and form (optional)</span><input name="dose" aria-describedby="medication-dose-help" maxlength="80" autocomplete="off" placeholder="e.g. 120 mg tablet" value="${escapeHTML(prefill.dose || '')}"><small class="medication-form-hint" id="medication-dose-help">Enter the strength and form only, as shown on the package. Keep the amount you take below. Mixed scan text is saved for review and is not sent as a dose.</small></label>
        <fieldset class="modal-field full medication-dose-entry"><legend>Amount per dose (optional)</legend><div class="medication-dose-entry-controls"><label class="modal-field"><span>Amount</span><input name="doseAmount" type="number" inputmode="decimal" max="1000000" step="any" aria-describedby="medication-dose-amount-help" placeholder="e.g. 1 or 5" value="${escapeHTML(prefill.doseAmount || '')}"></label><label class="modal-field"><span>Unit</span><select name="doseUnitChoice" aria-describedby="medication-dose-amount-help">${doseUnitOptions}</select></label><label class="modal-field medication-custom-dose-unit" data-dose-unit-custom-field ${doseUnitChoice === 'other' ? '' : 'hidden'}><span>Custom unit</span><input name="doseUnitCustom" maxlength="32" autocomplete="off" placeholder="Enter the unit as written" value="${escapeHTML(customDoseUnit)}"></label></div><small class="medication-form-hint" id="medication-dose-amount-help">Copy an amount from your label or prescription. DoctorAI does not calculate or recommend doses.</small></fieldset>
        <label class="modal-field"><span>Preferred time (optional)</span><input name="time" type="time" aria-describedby="medication-time-help" value="${escapeHTML(prefill.time || '')}"><small class="medication-form-hint" id="medication-time-help">Use a time from your prescription or label, if one was given.</small></label>
        <label class="modal-field"><span>Frequency (optional)</span><select name="frequency" aria-describedby="medication-frequency-help"><option value="">Choose only if known</option><option ${frequency === 'Once daily' ? 'selected' : ''}>Once daily</option><option ${frequency === 'Twice daily' ? 'selected' : ''}>Twice daily</option><option ${frequency === 'As needed' ? 'selected' : ''}>As needed</option><option ${frequency === 'Weekly' ? 'selected' : ''}>Weekly</option></select><small class="medication-form-hint" id="medication-frequency-help">Copy your prescription or label; leave blank if unsure.</small></label>
        <label class="modal-field"><span>Start date</span><input name="startDate" type="date" value="${escapeHTML(prefill.startDate || '')}"></label>
        <label class="modal-field"><span>End date</span><input name="endDate" type="date" value="${escapeHTML(prefill.endDate || '')}"></label>
        <label class="modal-field"><span>Remaining supply (optional)</span><input name="supply" type="number" min="0" max="999999" placeholder="30" value="${escapeHTML(prefill.supply ?? '')}"></label>
        <label class="modal-field"><span>Refill date</span><input name="refill" type="date" value="${escapeHTML(prefill.refill || '')}"></label>
        <label class="modal-field"><span>Prescription expiry</span><input name="prescriptionExpiry" type="date" value="${escapeHTML(prefill.prescriptionExpiry || '')}"></label>
        <label class="modal-field"><span>Repeats</span><input name="repeats" maxlength="30" placeholder="e.g. 2 repeats" value="${escapeHTML(prefill.repeats || '')}"></label>
        <label class="modal-field full"><span>Dose and directions from label (optional)</span><textarea name="instructions" rows="2" maxlength="500" aria-describedby="medication-instructions-help" placeholder="Copy directions exactly">${escapeHTML(prefill.instructions || '')}</textarea><small class="medication-form-hint" id="medication-instructions-help">Copy the amount and timing you were prescribed. DoctorAI does not choose a dose or schedule.</small></label>
      </div><p class="modal-help">Leave unknown details blank and check every field against the original label or prescription.</p><div class="modal-actions"><button type="button" class="secondary-button" data-close-modal>Cancel</button><button type="submit" class="primary-button">Save medication <span data-doctorai-icon="arrow" aria-hidden="true"></span></button></div></form>`);
    const medicationForm = document.querySelector('[data-modal-form="medication"]');
    if (medicationForm) attachLocalMedicineSuggestions(medicationForm, selectedCatalogue);
    if (medicationForm) {
      const unitChoice = medicationForm.elements.doseUnitChoice;
      const customUnitField = medicationForm.querySelector('[data-dose-unit-custom-field]');
      const customUnitInput = medicationForm.elements.doseUnitCustom;
      unitChoice?.addEventListener('change', () => {
        const isCustom = unitChoice.value === 'other';
        if (customUnitField) customUnitField.hidden = !isCustom;
        if (!isCustom && customUnitInput) customUnitInput.value = '';
      });
    }
    if (medicationForm) {
      medicationForm.addEventListener('invalid', event => {
        const disclosure = event.target.closest('details');
        if (disclosure) disclosure.open = true;
        const error = medicationForm.querySelector('#medication-form-error');
        if (error && !error.textContent) error.textContent = event.target.name === 'name'
          ? 'Medication name is required. Copy it from your label.'
          : 'Check the required confirmation against your label before saving.';
        event.target.setAttribute('aria-invalid', 'true');
      }, true);
      medicationForm.addEventListener('input', event => {
        event.target.removeAttribute?.('aria-invalid');
        const error = medicationForm.querySelector('#medication-form-error');
        if (error) error.textContent = '';
      });
      medicationForm.addEventListener('change', event => event.target.removeAttribute?.('aria-invalid'));
    }
    if (medicationForm && editing) {
      els.modalTitle.textContent = 'Edit medication';
      medicationForm.dataset.editMedicationId = editId;
      medicationForm.querySelector('button[type="submit"]')?.replaceChildren(document.createTextNode('Save changes'));
      medicationForm.insertAdjacentHTML('afterbegin', editNote);
      const refillInput = medicationForm.elements.refill;
      if (refillInput && savedRefill && savedRefill !== 'Not set') {
        refillInput.placeholder = 'Current saved date: ' + savedRefill;
        const clearRefillLabel = document.createElement('label');
        clearRefillLabel.className = 'modal-field full medication-clear-refill';
        const clearRefillInput = document.createElement('input');
        clearRefillInput.type = 'checkbox';
        clearRefillInput.name = 'clearRefill';
        const clearRefillText = document.createElement('span');
        clearRefillText.textContent = 'Clear saved refill date';
        clearRefillLabel.append(clearRefillInput, clearRefillText);
        medicationForm.querySelector('.modal-form-grid')?.append(clearRefillLabel);
        refillInput.addEventListener('input', () => { clearRefillInput.checked = false; });
      }
    }
    const medicationGrid = medicationForm?.querySelector('.modal-form-grid');
    if (medicationGrid) {
      if (requiresScanReview) {
        const scanReview = document.createElement('label');
        scanReview.className = 'modal-field full medication-scan-review-confirm';
        const scanReviewCheck = document.createElement('input');
        scanReviewCheck.type = 'checkbox';
        scanReviewCheck.name = 'scanFieldsReviewed';
        scanReviewCheck.required = true;
        scanReviewCheck.setAttribute('aria-required', 'true');
        const scanReviewText = document.createElement('span');
        scanReviewText.textContent = 'I compared every extracted field - including the medicine name, strength, active ingredients, directions and dates - with the original label or prescription. I corrected anything that did not match. *';
        scanReview.append(scanReviewCheck, scanReviewText);
        medicationGrid.append(scanReview);
        for (const fieldName of ['name', 'dose', 'doseAmount', 'doseUnitChoice', 'doseUnitCustom', 'activeIngredients', 'frequency', 'time', 'instructions', 'supply', 'refill', 'startDate', 'endDate', 'prescriptionExpiry', 'repeats']) {
          medicationForm.elements[fieldName]?.addEventListener('input', () => { scanReviewCheck.checked = false; });
        }
      }
      const ingredientField = document.createElement('label');
      ingredientField.className = 'modal-field full';
      const ingredientTitle = document.createElement('span');
      ingredientTitle.textContent = 'Active ingredient(s) from the label (optional)';
      const ingredientInput = document.createElement('textarea');
      ingredientInput.name = 'activeIngredients';
      ingredientInput.rows = 2;
      ingredientInput.maxLength = 600;
      ingredientInput.placeholder = 'Copy active ingredient names from the package; use commas between names';
      ingredientInput.value = ingredientPrefill;
      const ingredientHelp = document.createElement('small');
      ingredientHelp.className = 'modal-help medication-ingredient-help';
      ingredientHelp.id = 'medication-ingredient-help';
      ingredientHelp.textContent = 'Look for “active ingredient(s)” or “each tablet contains”; separate multiple names with commas. If you cannot find or read this section, leave it blank and ask a pharmacist. This checks only that your text matches the package; it is not clinical validation or a safety check.';
      ingredientInput.setAttribute('aria-describedby', ingredientHelp.id);
      ingredientField.append(ingredientTitle, ingredientInput, ingredientHelp);
      medicationGrid.append(ingredientField);
      ingredientInput.addEventListener('input', () => {
        if (medicationForm.elements.scanFieldsReviewed) medicationForm.elements.scanFieldsReviewed.checked = false;
      });

      const ingredientConfirm = document.createElement('label');
      ingredientConfirm.className = 'modal-field full medication-ingredient-confirm';
      const ingredientCheck = document.createElement('input');
      ingredientCheck.type = 'checkbox';
      ingredientCheck.name = 'ingredientsConfirmed';
      ingredientCheck.checked = editing && prefill.activeIngredientsManuallyConfirmed === true;
      const ingredientCheckText = document.createElement('span');
      const ingredientConfirmationText = 'I copied every active ingredient listed on the original label. This checks my transcription only; it does not validate the medicine, dose, or safety.';
      const syncIngredientConfirmation = () => {
        ingredientCheck.required = Boolean(ingredientInput.value.trim());
        if (ingredientCheck.required) ingredientCheck.setAttribute('aria-required', 'true');
        else ingredientCheck.removeAttribute('aria-required');
        ingredientCheckText.textContent = ingredientConfirmationText + (ingredientCheck.required ? ' *' : '');
      };
      syncIngredientConfirmation();
      ingredientInput.addEventListener('input', syncIngredientConfirmation);
      ingredientConfirm.append(ingredientCheck, ingredientCheckText);
      medicationGrid.append(ingredientConfirm);
      for (const fieldName of ['name', 'dose', 'activeIngredients']) {
        medicationForm.elements[fieldName]?.addEventListener('input', () => { ingredientCheck.checked = false; });
      }

      if (hasLegacyMatch) {
        const legacyNote = document.createElement('p');
        legacyNote.className = 'modal-help medication-legacy-match-note';
        legacyNote.textContent = 'Older NZF or DrugBank match details remain in this private record and are not used by the current check.';
        medicationGrid.after(legacyNote);
      }
    }
    collapseMedicationOptionalFields(medicationForm, requiresScanReview);
  }

  function collapseMedicationOptionalFields(form, scanReviewRequired) {
    const grid = form?.querySelector('.modal-form-grid');
    if (!grid) return;
    const optional = document.createElement('details');
    optional.className = 'medication-optional-fields';
    optional.open = scanReviewRequired;
    optional.innerHTML = '<summary>Schedule &amp; more details <span>(optional)</span></summary><div class="modal-form-grid"></div>';
    const optionalGrid = optional.querySelector('.modal-form-grid');
    [...grid.children].forEach(field => {
      if (!field.querySelector('[name="name"], [name="dose"], [name="doseAmount"], [name="scanFieldsReviewed"]') && !field.classList.contains('medication-form-product-choice')) optionalGrid.append(field);
    });
    grid.after(optional);
    const reactionHelp = document.createElement('p');
    reactionHelp.className = 'medication-form-hint';
    reactionHelp.textContent = 'To record a possible reaction, save this medicine, then open its Label and other details section.';
    optional.after(reactionHelp);
  }

  function openMedicationReactionModal(medication) {
    setModal('Record a possible reaction', 'Your observation', '<form class="modal-form" data-modal-form="medication-reaction" data-medication-id="' + escapeHTML(medication.id) + '"><p class="medication-required-note"><b>* Required</b> for what you noticed and your declaration.</p><p class="medication-form-error" id="medication-form-error" role="alert"></p><p class="modal-help">Record your own observation about <b>' + escapeHTML(medication.name) + '</b>. This does not establish a cause or a confirmed allergy.</p><div class="modal-form-grid"><label class="modal-field full"><span>What did you notice? *</span><textarea name="reaction" rows="3" maxlength="120" required aria-required="true" aria-describedby="medication-reaction-help"></textarea><small class="medication-form-hint" id="medication-reaction-help">Use your own words. This stays in Allergies &amp; reactions as Possible reaction for review.</small></label><label class="modal-field full medication-reaction-confirm"><input name="reactionDeclared" type="checkbox" required aria-required="true"><span>I want to record this as a possible reaction I noticed with this medicine. The cause is not confirmed. *</span></label></div><div class="modal-actions"><button type="button" class="secondary-button" data-close-modal>Cancel</button><button type="submit" class="primary-button">Save possible reaction</button></div></form>');
    const form = els.modalBody.querySelector('form');
    form.addEventListener('invalid', event => {
      const error = form.querySelector('#medication-form-error');
      if (!error.textContent) error.textContent = event.target.name === 'reaction' ? 'Describe what you noticed.' : 'Confirm that you want to record your observation as a possible reaction.';
      event.target.setAttribute('aria-invalid', 'true');
    }, true);
    form.addEventListener('input', event => {
      event.target.removeAttribute('aria-invalid');
      form.querySelector('#medication-form-error').textContent = '';
    });
  }

  function attachLocalMedicineSuggestions(form, savedMatch = null) {
    const input = form.elements.name;
    const search = window.DoctorAIMedicineCatalogSearch;
    const results = form.querySelector('#medication-name-results');
    const status = form.querySelector('#medication-search-status');
    const selectedPanel = form.querySelector('#medication-selected-product');
    if (!input || !results || !status || !selectedPanel) return;
    if (!search) {
      status.textContent = 'Catalogue search is unavailable. Reload the page to try again, or enter the name from your package.';
      return;
    }
    const dose = form.elements.dose;
    let catalogue = null;
    let selected = null;
    let matches = [];
    let activeIndex = -1;
    let requestId = 0;
    let applyingSelection = false;
    let choosingOption = false;
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'secondary-button medication-search-retry';
    retry.textContent = 'Retry catalogue search';
    retry.hidden = true;
    status.after(retry);

    const closeResults = () => {
      results.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
      activeIndex = -1;
    };
    const clearSelection = () => {
      selected = null;
      form.catalogueSelection = null;
      selectedPanel.replaceChildren();
      selectedPanel.hidden = true;
    };
    const dismiss = () => {
      requestId++;
      input.setAttribute('aria-busy', 'false');
      closeResults();
    };
    const setActive = index => {
      if (!matches.length) return;
      activeIndex = (index + matches.length) % matches.length;
      const options = [...results.querySelectorAll('[role="option"]')];
      options.forEach((option, position) => {
        const active = position === activeIndex;
        option.setAttribute('aria-selected', String(active));
        if (active) input.setAttribute('aria-activedescendant', option.id);
      });
      options[activeIndex]?.scrollIntoView?.({ block: 'nearest' });
    };
    const showSelection = selection => {
      selectedPanel.replaceChildren();
      const heading = document.createElement('b');
      heading.textContent = 'Selected Pharmac catalogue row — not checked against your label';
      const details = document.createElement('p');
      details.textContent = selection.productName;
      const ingredients = document.createElement('p');
      const sourceNames = selection.ingredients.map(item => item.name);
      ingredients.textContent = sourceNames.length
        ? (selection.ingredientsComplete ? 'Catalogue ingredients (unconfirmed): ' : 'Incomplete catalogue mapping; known ingredients (unconfirmed): ') + sourceNames.join(', ')
        : 'No mapped ingredients are available for this catalogue row.';
      const labelGuidance = document.createElement('p');
      labelGuidance.className = 'medication-product-label-guidance';
      labelGuidance.textContent = selection.ingredientsComplete
        ? 'Compare this product and its ingredients with your package. This catalogue row is not sent to the check, and a name match does not confirm your label. To check label ingredients, open Schedule & more details, enter every active ingredient as printed, confirm, save and check again.'
        : 'This may be only a partial ingredient list. Compare it with your package. Enter every active ingredient under Schedule & more details, confirm, save and check again. This catalogue row is not sent to the check.';
      const route = document.createElement('small');
      route.textContent = 'Rule-scope tag: ' + (selection.ruleInteractionRoute || 'unknown') + '. This is not evidence of the route you take it.';
      selectedPanel.append(heading, details, ingredients, labelGuidance, route);
      const canCopyForm = Boolean(dose && selection.formulation && selection.formulation.length <= 80);
      if (canCopyForm) {
        const useForm = document.createElement('button');
        useForm.type = 'button';
        useForm.className = 'secondary-button medication-use-catalogue-form';
        useForm.textContent = 'Copy catalogue form as unverified';
        useForm.addEventListener('click', () => {
          if (!selected || selected.productId !== selection.productId || input.value !== selection.productName) return;
          dose.value = selection.formulation;
          dose.dispatchEvent(new Event('input', { bubbles: true }));
          dose.focus();
        });
        selectedPanel.append(useForm);
      }
      selectedPanel.hidden = false;
    };
    const selectRecord = record => {
      const next = search.selectionFromRecord(record, catalogue);
      if (!next) return;
      const identityChanged = selected?.productId !== next.productId;
      applyingSelection = true;
      input.value = next.productName;
      if (input.value !== selected?.productName) input.dispatchEvent(new Event('input', { bubbles: true }));
      applyingSelection = false;
      selected = next;
      form.catalogueSelection = next;
      if (identityChanged && form.elements.ingredientsConfirmed) form.elements.ingredientsConfirmed.checked = false;
      closeResults();
      status.textContent = 'Exact catalogue row selected. Check its full name and form against your package. Ingredients remain unconfirmed until you copy them from the label.';
      showSelection(next);
    };
    const renderMatches = (found, total, query) => {
      matches = found;
      results.replaceChildren();
      if (!total) {
        closeResults();
        status.textContent = 'No product matched that search. Try a brand, generic name or ingredient, or enter the exact label name yourself.';
        return;
      }
      found.forEach((record, index) => {
        const product = record.product;
        const option = document.createElement('button');
        option.type = 'button';
        option.role = 'option';
        option.id = 'medication-name-option-' + index;
        option.setAttribute('aria-selected', 'false');
        option.className = 'medication-name-result';
        const name = document.createElement('span');
        name.className = 'medication-name-result-title';
        name.textContent = product.brand || product.chemical || product.name;
        const meta = document.createElement('small');
        const distinctChemical = product.brand && product.chemical && product.brand.trim().toLocaleLowerCase() !== product.chemical.trim().toLocaleLowerCase()
          ? product.chemical : '';
        meta.textContent = [distinctChemical, product.formulation].filter(Boolean).join(' · ') || 'Product details limited';
        option.append(name, meta);
        option.addEventListener('pointerdown', event => {
          choosingOption = true;
          if (event.pointerType === 'mouse') event.preventDefault();
        });
        option.addEventListener('pointerup', () => window.setTimeout(() => { choosingOption = false; }, 0));
        option.addEventListener('pointercancel', () => { choosingOption = false; });
        option.addEventListener('click', () => selectRecord(record));
        results.append(option);
      });
      results.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      const shown = found.length;
      status.textContent = total > shown
        ? `Showing ${shown} of ${total} matches for “${query}”. Add more letters to narrow the list, then choose the exact product from your package.`
        : `${total} ${total === 1 ? 'match' : 'matches'} for “${query}”. Choose the exact product from your package; typing alone does not select one.`;
      if (activeIndex >= shown) activeIndex = -1;
    };
    const update = async () => {
      const thisRequest = ++requestId;
      retry.hidden = true;
      const query = input.value.trim();
      if (!selected || selected.productName !== query) clearSelection();
      activeIndex = -1;
      input.removeAttribute('aria-activedescendant');
      results.replaceChildren();
      results.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      if (query.length < 2) {
        input.setAttribute('aria-busy', 'false');
        matches = [];
        closeResults();
        status.textContent = 'Type at least 2 letters to see medicine suggestions.';
        return;
      }
      status.textContent = 'Searching the local Pharmac catalogue…';
      try {
        input.setAttribute('aria-busy', 'true');
        catalogue ||= await search.load();
        if (thisRequest !== requestId || !form.isConnected) return;
        const found = search.search(catalogue, query, 8);
        input.setAttribute('aria-busy', 'false');
        renderMatches(found.matches, found.totalMatches, query);
      } catch {
        if (thisRequest !== requestId || !form.isConnected) return;
        matches = [];
        results.replaceChildren();
        closeResults();
        status.textContent = 'Catalogue search is unavailable. Enter the name from your package; no product was selected.';
        input.setAttribute('aria-busy', 'false');
        retry.hidden = false;
      }
    };
    input.addEventListener('input', () => { if (!applyingSelection) update(); });
    input.addEventListener('focus', () => {
      if (!selected || selected.productName !== input.value.trim()) update();
    });
    retry.addEventListener('click', () => { input.focus(); update(); });
    input.addEventListener('keydown', event => {
      if (event.key === 'ArrowDown' && !results.hidden) { event.preventDefault(); setActive(activeIndex + 1); }
      else if (event.key === 'ArrowUp' && !results.hidden) { event.preventDefault(); setActive(activeIndex <= 0 ? matches.length - 1 : activeIndex - 1); }
      else if (event.key === 'Enter' && !results.hidden && activeIndex >= 0) { event.preventDefault(); selectRecord(matches[activeIndex]); }
      else if (event.key === 'Escape' && (!results.hidden || input.getAttribute('aria-busy') === 'true')) { event.preventDefault(); dismiss(); status.textContent = 'Search suggestions closed. Focus the name field again or keep typing to search.'; }
    });
    input.addEventListener('blur', () => window.setTimeout(() => {
      if (!choosingOption && document.activeElement !== input && !results.contains(document.activeElement)) dismiss();
    }, 150));
    input.closest('.medication-name-search')?.addEventListener('focusout', () => window.setTimeout(() => {
      if (!choosingOption && !input.closest('.medication-name-search')?.contains(document.activeElement)) dismiss();
    }, 150));

    if (savedMatch && savedMatch.productId && savedMatch.productName === input.value) {
      search.load().then(loaded => {
        if (!form.isConnected || input.value !== savedMatch.productName) return;
        catalogue = loaded;
        const record = search.findById(loaded, savedMatch.productId);
        const verified = record && search.selectionFromRecord(record, loaded);
        if (verified && verified.productName === input.value) {
          selected = verified;
          form.catalogueSelection = verified;
          showSelection(verified);
          status.textContent = 'Saved catalogue row rechecked against the bundled source. Its ingredients are still unconfirmed against your label.';
        } else {
          status.textContent = 'The saved source row is no longer available. Review the medicine name against your package.';
        }
      }).catch(() => { if (form.isConnected) status.textContent = 'Could not recheck the saved source row. The saved medicine name remains available.'; });
    } else {
      update();
    }
  }

  function prepareScanImage(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('The photo could not be opened. Please try taking it again.'));
      reader.onload = () => {
        const image = new Image();
        image.onerror = () => reject(new Error('This image format could not be read. Please use a JPG, PNG or WEBP photo.'));
        image.onload = () => {
          if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 60_000_000) {
            reject(new Error('That photo is too large to process safely. Please choose a smaller image.'));
            return;
          }
          const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
          canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
          const context = canvas.getContext('2d', { alpha: false });
          if (!context) { reject(new Error('This browser could not prepare the photo. Please try another image.')); return; }
          context.fillStyle = '#fff';
          context.fillRect(0, 0, canvas.width, canvas.height);
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
          try { resolve(encodeScanCanvas(canvas)); } catch (error) { reject(error); }
        };
        image.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  const MAX_SCAN_DATA_URL = 3_750_000;
  function encodeScanCanvas(sourceCanvas) {
    let canvas = sourceCanvas;
    for (let sizeAttempt = 0; sizeAttempt < 3; sizeAttempt += 1) {
      for (const quality of [.78, .66, .54, .44]) {
        const image = canvas.toDataURL('image/jpeg', quality);
        if (image.length <= MAX_SCAN_DATA_URL) return image;
      }
      const longest = Math.max(canvas.width, canvas.height);
      if (longest <= 960) break;
      const scale = Math.max(960 / longest, .72);
      const reduced = document.createElement('canvas');
      reduced.width = Math.max(1, Math.round(canvas.width * scale));
      reduced.height = Math.max(1, Math.round(canvas.height * scale));
      const context = reduced.getContext('2d', { alpha: false });
      if (!context) break;
      context.fillStyle = '#fff';
      context.fillRect(0, 0, reduced.width, reduced.height);
      context.drawImage(canvas, 0, 0, reduced.width, reduced.height);
      canvas = reduced;
    }
    throw new Error('That image is still too large to send. Move closer to the label and try again.');
  }

  function medicationScannerStatus(message, state = 'idle') {
    if (els.medicationScannerStatus) els.medicationScannerStatus.textContent = String(message || '');
    if (els.medicationCameraStage) {
      els.medicationCameraStage.dataset.cameraState = state;
      const placeholder = $('.medication-camera-placeholder b', els.medicationCameraStage);
      if (placeholder) placeholder.textContent = state === 'error' ? 'Camera unavailable' : state === 'found' ? 'Label ready' : 'Starting camera…';
    }
    if (els.medicationCaptureButton) els.medicationCaptureButton.disabled = state !== 'scanning' || medicationScanBusy || !medicationScannerStream;
  }

  function stopMedicationScannerCamera() {
    medicationScannerActive = false;
    if (medicationScannerStream) medicationScannerStream.getTracks().forEach(track => track.stop());
    medicationScannerStream = null;
    if (els.medicationCaptureButton) els.medicationCaptureButton.disabled = true;
    if (els.medicationScannerVideo) {
      els.medicationScannerVideo.pause();
      els.medicationScannerVideo.srcObject = null;
    }
  }

  function closeMedicationScanner() {
    stopMedicationScannerCamera();
    if (els.medicationScannerModal?.open) els.medicationScannerModal.close();
  }

  async function medicationScanAccess() {
    if (!accountSessionReady) await loadAccountSession();
    if (!entitlementReady) await loadEntitlement();
    if (!authUser) {
      closeMedicationScanner();
      openGoogleSignIn();
      showToast('Sign in before scanning a private medicine label.');
      return false;
    }
    if (!hasProAccess()) {
      showToast('Medicine scanning is included with DoctorAI Pro.');
      window.location.href = '/subscription#plans';
      return false;
    }
    return true;
  }

  function captureMedicationFrame(video) {
    const width = Number(video?.videoWidth || 0);
    const height = Number(video?.videoHeight || 0);
    if (!width || !height) throw new Error('The camera is not ready yet. Hold the label steady and try again.');
    const scale = Math.min(1, 1600 / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('This browser could not capture the camera frame. Use a label photo instead.');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    return encodeScanCanvas(canvas);
  }

  function setMedicationScanBusy(busy) {
    medicationScanBusy = Boolean(busy);
    $$('[data-open-medication-scanner]').forEach(button => {
      button.disabled = medicationScanBusy;
      button.setAttribute('aria-busy', String(medicationScanBusy));
    });
    if (els.medicationCaptureButton) els.medicationCaptureButton.disabled = Boolean(busy) || !medicationScannerActive || !medicationScannerStream;
  }

  async function submitMedicationScan(image, scanScope = accountSyncScope()) {
    // A label belongs to the account that selected it, including while image
    // preparation or the provider request is pending.
    const isCurrentScan = () => Boolean(scanScope && scanScope === accountSyncScope());
    if (medicationScanBusy || !isCurrentScan()) return;
    if (!image || image.length > MAX_SCAN_DATA_URL) {
      openMedicationModal({ __scanAttempted: true, __scanError: 'The prepared image was too large to send.' });
      return;
    }
    setMedicationScanBusy(true);
    const controller = new AbortController();
    medicationScanController = controller;
    const timeout = window.setTimeout(() => controller.abort(), 50_000);
    try {
      showToast('Reading only the visible medicine label…');
      const response = await fetch('/api/medication/scan', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ image, consent: true }), signal: controller.signal });
      const payload = await response.json().catch(() => ({}));
      if (!isCurrentScan()) return;
      if (!response.ok) {
        if (response.status === 401) { accountSessionReady = false; accountSessionVerification = 'failed'; renderAccountSession(null, '', '', false); loadAccountSession({ revalidate: true }).catch(() => {}); }
        if (response.status === 403) { entitlementReady = false; subscriptionTier = 'free'; applyBrandTheme(); renderEntitlementStatus(); }
        const error = new Error(String(payload.error || (response.status === 413 ? 'That image was too large to scan.' : 'Medication scanning is temporarily unavailable.')));
        error.status = response.status;
        throw error;
      }
      const medication = payload.medication && typeof payload.medication === 'object' ? payload.medication : {};
      const extracted = ['name', 'dose', 'activeIngredients', 'frequency', 'time', 'instructions', 'supply', 'refill', 'startDate', 'endDate', 'prescriptionExpiry', 'repeats'].some(key => Array.isArray(medication[key]) ? medication[key].length > 0 : String(medication[key] || '').trim().length > 0);
      openMedicationModal({ ...medication, __scanned: extracted, __scanAttempted: true, __missing: payload.review?.missing || [] });
      showToast(extracted ? 'Details copied. Check every field against the label.' : 'The label text was not clear. Enter the details from the label.');
    } catch (error) {
      if (!isCurrentScan()) return;
      const message = error?.name === 'AbortError' ? 'The scan took too long. Please check your connection and try again.' : String(error?.message || 'The image could not be read.');
      openMedicationModal({ __scanAttempted: true, __scanError: message });
      showToast('Scan not completed. Manual entry is ready.');
    } finally {
      clearTimeout(timeout);
      if (medicationScanController === controller) medicationScanController = null;
      setMedicationScanBusy(false);
    }
  }

  async function medicationPhotoCaptured() {
    if (!medicationScannerActive || medicationScanBusy) return;
    if (els.medicationImageConsent?.checked !== true) {
      medicationScannerStatus('Check the consent box before sending this label image. No image has been sent.', 'error');
      els.medicationImageConsent?.focus();
      return;
    }
    medicationScannerActive = false;
    try {
      medicationScannerStatus('Capturing the visible label…', 'found');
      const image = captureMedicationFrame(els.medicationScannerVideo);
      if (els.medicationImageConsent) els.medicationImageConsent.checked = false;
      stopMedicationScannerCamera();
      if (els.medicationScannerModal?.open) els.medicationScannerModal.close();
      await submitMedicationScan(image);
    } catch (error) {
      stopMedicationScannerCamera();
      medicationScannerStatus(error?.message || 'The camera frame could not be captured. Choose a label photo instead.', 'error');
    }
  }

  async function openMedicationScanner() {
    if (medicationScanBusy || !await medicationScanAccess()) return;
    const scanScope = accountSyncScope();
    closeMedicationScanner();
    if (!els.medicationScannerModal || !els.medicationScannerVideo) {
      document.getElementById('medication-scan')?.click();
      return;
    }
    els.medicationScannerModal.showModal();
    if (els.medicationImageConsent) els.medicationImageConsent.checked = false;
    medicationScannerStatus('Checking camera access…', 'starting');
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      medicationScannerStatus('Live camera access is unavailable here. Choose a label photo instead.', 'error');
      return;
    }
    let stream = null;
    const discardStream = () => {
      if (stream && medicationScannerStream === stream) stopMedicationScannerCamera();
      else stream?.getTracks().forEach(track => track.stop());
    };
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } });
      if (!els.medicationScannerModal.open || !scanScope || scanScope !== accountSyncScope()) { discardStream(); return; }
      medicationScannerStream = stream;
      els.medicationScannerVideo.srcObject = stream;
      await els.medicationScannerVideo.play();
      if (scanScope !== accountSyncScope() || medicationScannerStream !== stream) { discardStream(); return; }
      medicationScannerActive = true;
      medicationScannerStatus('Camera ready. Frame the medicine label, then choose Capture label.', 'scanning');
    } catch (error) {
      if (scanScope !== accountSyncScope()) { discardStream(); return; }
      stopMedicationScannerCamera();
      const message = error?.name === 'NotAllowedError'
        ? 'Camera permission is off. Allow camera access in your browser settings or choose a label photo.'
        : error?.name === 'NotFoundError'
          ? 'No camera was found on this device. Choose a label photo instead.'
          : 'The camera could not start. Choose a label photo instead.';
      medicationScannerStatus(message, 'error');
    }
  }

  async function scanMedicationPhoto(file) {
    if (!file || medicationScanBusy || !await medicationScanAccess()) return;
    const scanScope = accountSyncScope();
    if (els.medicationImageConsent?.checked !== true) {
      showToast('Check the image-sharing consent before sending a label photo. No image has been sent.');
      return;
    }
    if (els.medicationImageConsent) els.medicationImageConsent.checked = false;
    const supportedName = /\.(?:jpe?g|png|webp)$/i.test(String(file.name || ''));
    const supportedType = !file.type || /^image\/(?:jpeg|jpg|png|webp)$/i.test(file.type);
    if (!supportedName && !supportedType) { showToast('Choose a JPG, PNG or WEBP label photo.'); return; }
    if (file.size > 25 * 1024 * 1024) { showToast('That source photo is too large. Choose one under 25 MB.'); return; }
    try {
      showToast('Preparing a smaller private label image…');
      const image = await prepareScanImage(file);
      await submitMedicationScan(image, scanScope);
    } catch (error) {
      if (!scanScope || scanScope !== accountSyncScope()) return;
      const message = String(error?.message || 'The image could not be prepared.');
      openMedicationModal({ __scanError: message });
      showToast('Photo not read. Manual entry is ready.');
    }
  }

  function openAppointmentModal(existing = {}) {
    const editing = existing.id !== undefined && existing.id !== null;
    setModal(editing ? 'Edit appointment' : 'Add an appointment', 'Appointment manager', `<form class="modal-form" data-modal-form="appointment" data-edit-appointment-id="${escapeHTML(editing ? existing.id : '')}"><div class="modal-form-grid"><label class="modal-field"><span>Appointment reason *</span><input name="title" required placeholder="GP, dentist, review…" value="${escapeHTML(existing.title || '')}"></label><label class="modal-field"><span>Provider</span><input name="provider" placeholder="Name or clinic" value="${escapeHTML(existing.provider || '')}"></label><label class="modal-field"><span>Date *</span><input name="date" type="date" required value="${escapeHTML(existing.date || '')}"></label><label class="modal-field"><span>Time *</span><input name="time" type="time" required value="${escapeHTML(existing.time || '')}"></label><label class="modal-field full"><span>Location</span><input name="location" placeholder="Clinic or address" value="${escapeHTML(existing.location || '')}"></label><label class="modal-field full"><span>Questions or preparation</span><textarea name="note" rows="3" placeholder="What do you want to remember or ask?">${escapeHTML(existing.note ?? existing.notes ?? '')}</textarea></label></div><div class="modal-actions"><button type="button" class="secondary-button" data-close-modal>Cancel</button><button type="submit" class="primary-button">${editing ? 'Save changes' : 'Save appointment'} <span aria-hidden="true">${iconMarkup('arrow')}</span></button></div></form>`);
  }

  function openProviderModal(existing = {}) {
    setModal(existing.id ? 'Edit local doctor' : 'Add local doctor', 'Provider directory', `<form class="modal-form" data-modal-form="provider"><input type="hidden" name="id" value="${escapeHTML(existing.id || '')}"><div class="modal-form-grid"><label class="modal-field"><span>Doctor name *</span><input name="name" required maxlength="120" placeholder="e.g. Dr Alex Morgan" value="${escapeHTML(existing.name || '')}"></label><label class="modal-field"><span>Practice or clinic</span><input name="practice" maxlength="160" placeholder="Local surgery or clinic" value="${escapeHTML(existing.practice || '')}"></label><label class="modal-field"><span>Phone</span><input name="phone" type="tel" maxlength="40" autocomplete="tel" placeholder="Practice phone number" value="${escapeHTML(existing.phone || '')}"></label><label class="modal-field"><span>Email</span><input name="email" type="email" maxlength="160" autocomplete="email" placeholder="Practice email" value="${escapeHTML(existing.email || '')}"></label><label class="modal-field full"><span>Address</span><input name="address" maxlength="240" placeholder="Practice address" value="${escapeHTML(existing.address || '')}"></label><label class="modal-field full"><span>Notes</span><textarea name="notes" rows="2" maxlength="300" placeholder="Opening hours or anything useful to remember">${escapeHTML(existing.notes || '')}</textarea></label></div><p class="modal-help">Provider details are a private directory entry. They are not used to diagnose, prescribe or verify care.</p><div class="modal-actions"><button type="button" class="secondary-button" data-close-modal>Cancel</button><button type="submit" class="primary-button">Save doctor <span aria-hidden="true">${iconMarkup('arrow')}</span></button></div></form>`);
  }

  function openSymptomModal(entry = {}) {
    const now = new Date();
    const localDate = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const severity = symptomSeverity(entry.severity);
    const severityOptions = Array.from({ length: 10 }, (_, index) => {
      const value = index + 1;
      const label = value === 1 ? '1 — Very mild' : value === 5 ? '5 — Moderate' : value === 10 ? '10 — Most severe' : String(value);
      return `<option value="${value}" ${value === severity ? 'selected' : ''}>${label}</option>`;
    }).join('');
    const impactOptions = Object.entries(symptomImpactLabels).map(([value, label]) => `<option value="${value}" ${entry.impact === value ? 'selected' : ''}>${label}</option>`).join('');
    const notes = entry.notes || (entry.id && entry.source !== 'symptom-diary' ? entry.description : '') || '';
    const detailsOpen = ['location', 'frequency', 'quality', 'associatedSymptoms', 'impact', 'interventions', 'context', 'notes'].some(key => String(entry[key] || '').trim());
    const symptomPicks = commonSymptomPicks.map(label => `<button type="button" class="symptom-quick-chip" data-symptom-pick="${escapeHTML(label)}">${escapeHTML(label)}</button>`).join('');
    const contextPicks = commonContextPicks.map(label => `<button type="button" class="symptom-quick-chip" data-symptom-context="${escapeHTML(label)}">${escapeHTML(label)}</button>`).join('');
    setModal(entry.id ? 'Edit symptom entry' : 'Add a symptom', 'Private symptom diary', `<form class="modal-form" data-modal-form="symptom"><input type="hidden" name="id" value="${escapeHTML(entry.id || '')}"><div class="modal-form-grid"><label class="modal-field full"><span>What did you notice? *</span><input name="name" required maxlength="100" autocomplete="off" placeholder="Use your own words, e.g. headache" value="${escapeHTML(entry.id ? symptomName(entry) : '')}"></label><div class="symptom-quick-picks full"><span class="symptom-quick-label">Common symptoms <small>Tap one or write your own</small></span><div class="symptom-quick-chip-list" role="group" aria-label="Common symptoms">${symptomPicks}</div></div><label class="modal-field"><span>Intensity (optional)</span><select name="severity"><option value="" ${severity === null ? 'selected' : ''}>Not recorded / not sure</option>${severityOptions}</select></label><label class="modal-field"><span>Date *</span><input name="date" type="date" required max="${localDate}" value="${escapeHTML(entry.date || localDate)}"></label><label class="modal-field"><span>Approximate start time</span><input name="time" type="time" value="${escapeHTML(entry.time || '')}"></label><label class="modal-field"><span>How long? (optional)</span><input name="duration" maxlength="80" placeholder="e.g. 20 minutes or since Monday" value="${escapeHTML(entry.duration || '')}"></label><label class="modal-field full"><span>What was happening around it? <small>Optional · helps spot patterns</small></span><input name="triggers" maxlength="240" placeholder="e.g. after a workout" value="${escapeHTML(entry.triggers || '')}"></label><div class="symptom-quick-picks full"><span class="symptom-quick-label">Common context <small>Tap one to add it</small></span><div class="symptom-quick-chip-list" role="group" aria-label="Common context">${contextPicks}</div></div></div><details class="symptom-more-details" ${detailsOpen ? 'open' : ''}><summary>More detail <span>Optional · helps you describe patterns</span></summary><div class="modal-form-grid"><label class="modal-field"><span>Where did you feel it?</span><input name="location" maxlength="120" placeholder="e.g. left shoulder" value="${escapeHTML(entry.location || '')}"></label><label class="modal-field"><span>Pattern or frequency</span><input name="frequency" maxlength="120" placeholder="e.g. on and off" value="${escapeHTML(entry.frequency || '')}"></label><label class="modal-field"><span>How did it feel?</span><input name="quality" maxlength="120" placeholder="e.g. pressure, burning, tight" value="${escapeHTML(entry.quality || '')}"></label><label class="modal-field"><span>Other symptoms alongside it</span><input name="associatedSymptoms" maxlength="180" placeholder="Use your own words" value="${escapeHTML(entry.associatedSymptoms || '')}"></label><label class="modal-field"><span>Impact on normal activities</span><select name="impact"><option value="">Not recorded</option>${impactOptions}</select></label><label class="modal-field"><span>What did you try?</span><input name="interventions" maxlength="180" placeholder="e.g. rested, drank water" value="${escapeHTML(entry.interventions || '')}"></label><label class="modal-field full"><span>Context note</span><textarea name="context" rows="2" maxlength="240" placeholder="What else were you doing or noticing?">${escapeHTML(entry.context || '')}</textarea></label><label class="modal-field full"><span>Notes</span><textarea name="notes" rows="3" maxlength="500" placeholder="Anything else you want to remember">${escapeHTML(notes)}</textarea></label></div></details><p class="modal-help">Record observations in your own words; this diary cannot identify the cause. For severe, sudden or rapidly worsening symptoms, contact an appropriate healthcare or emergency service.</p><div class="modal-actions"><button type="button" class="secondary-button" data-close-modal>Cancel</button><button type="submit" class="primary-button">${entry.id ? 'Save changes' : 'Add to diary'} <span aria-hidden="true">${iconMarkup('arrow')}</span></button></div></form>`);
  }

  function setSymptomGuidanceResult(result, tone, title, copy, note) {
    if (!result) return;
    result.hidden = false;
    result.className = `symptom-guidance-result ${tone}`;
    result.replaceChildren();
    const heading = document.createElement('b');
    heading.textContent = title;
    const paragraph = document.createElement('p');
    paragraph.textContent = copy;
    const footnote = document.createElement('small');
    footnote.textContent = note;
    result.append(heading, paragraph, footnote);
  }

  function openSymptomGuidanceModal() {
    setModal('Check symptom urgency', 'Safety check', `<form class="modal-form symptom-guidance-form" data-modal-form="symptom-guidance"><div class="symptom-guidance-intro"><b>This is not a diagnosis.</b><p>Use this brief check to decide what to do next. If you may be in immediate danger, call your local emergency service now and do not wait for DoctorAI.</p></div><fieldset class="symptom-guidance-fieldset"><legend>Do you think you may be in immediate danger?</legend><div class="symptom-guidance-options"><label class="symptom-guidance-option"><input type="radio" name="guidance-immediate" value="yes" required><span>Yes</span></label><label class="symptom-guidance-option"><input type="radio" name="guidance-immediate" value="no"><span>No</span></label><label class="symptom-guidance-option"><input type="radio" name="guidance-immediate" value="unsure"><span>Not sure</span></label></div></fieldset><fieldset class="symptom-guidance-fieldset" data-guidance-worsening-fieldset hidden><legend>Is it sudden, severe, rapidly worsening, or stopping normal activities?</legend><div class="symptom-guidance-options"><label class="symptom-guidance-option"><input type="radio" name="guidance-worsening" value="yes"><span>Yes</span></label><label class="symptom-guidance-option"><input type="radio" name="guidance-worsening" value="no"><span>No</span></label><label class="symptom-guidance-option"><input type="radio" name="guidance-worsening" value="unsure"><span>Not sure</span></label></div></fieldset><div class="symptom-guidance-result" data-guidance-result role="status" aria-live="polite" hidden></div><div class="modal-actions"><button type="button" class="secondary-button" data-close-modal>Close</button><button type="submit" class="primary-button">Show next step <span aria-hidden="true">${iconMarkup('arrow')}</span></button></div></form>`);
    const form = document.querySelector('[data-modal-form="symptom-guidance"]');
    const followup = form?.querySelector('[data-guidance-worsening-fieldset]');
    const syncFollowup = () => {
      const immediate = form?.elements?.['guidance-immediate']?.value || '';
      if (followup) followup.hidden = immediate !== 'no';
      followup?.querySelectorAll('input').forEach(input => { input.required = immediate === 'no'; });
    };
    form?.addEventListener('change', syncFollowup);
    syncFollowup();
  }

  function openMeasurementEditor(measurement) {
    const id = String(measurement?.id ?? '');
    const type = String(measurement?.type || '');
    const types = [
      ['blood-pressure', 'Blood pressure'], ['sleep', 'Sleep'], ['weight', 'Weight'],
      ['heart-rate', 'Heart rate'], ['temperature', 'Temperature'], ['mood', 'Mood / wellbeing']
    ];
    const options = types.map(([value, label]) => '<option value="' + value + '"' + (type === value ? ' selected' : '') + '>' + label + '</option>').join('');
    const legacyType = type && !types.some(([value]) => value === type)
      ? '<option value="' + escapeHTML(type) + '" selected>' + escapeHTML(measurementTypeLabel(measurement)) + '</option>'
      : '';
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(measurement?.date || '')) ? String(measurement.date) : '';
    const html = '<form class="modal-form" data-modal-form="measurement" data-edit-measurement-id="' + escapeHTML(id) + '"><div class="modal-form-grid"><label class="modal-field"><span>Measurement *</span><select name="type" required>' + legacyType + options + '</select></label><label class="modal-field"><span>Value *</span><input name="value" required value="' + escapeHTML(measurement?.value || '') + '" placeholder="e.g. 118 / 76"></label><label class="modal-field"><span>Date *</span><input name="date" type="date" required value="' + escapeHTML(date) + '"></label><label class="modal-field"><span>Optional note</span><input name="note" value="' + escapeHTML(measurement?.note || '') + '" placeholder="Anything useful to remember"></label></div><p class="modal-help">Correct the saved reading. Trends are for your own context and should not replace clinical review.</p><div class="modal-actions"><button type="button" class="secondary-button" data-close-modal>Cancel</button><button type="submit" class="primary-button">Save changes <span aria-hidden="true">' + iconMarkup('arrow') + '</span></button></div></form>';
    setModal('Edit measurement', 'Health tracking', html);
  }
  function openMeasurementModal() {
    setModal('Log a measurement', 'Health tracking', `<form class="modal-form" data-modal-form="measurement"><div class="modal-form-grid"><label class="modal-field"><span>Measurement *</span><select name="type"><option value="blood-pressure">Blood pressure</option><option value="sleep">Sleep</option><option value="weight">Weight</option><option value="heart-rate">Heart rate</option><option value="temperature">Temperature</option><option value="mood">Mood / wellbeing</option></select></label><label class="modal-field"><span>Value *</span><input name="value" required placeholder="e.g. 118 / 76"></label><label class="modal-field"><span>Date *</span><input name="date" type="date" required></label><label class="modal-field"><span>Optional note</span><input name="note" placeholder="Anything useful to remember"></label></div><p class="modal-help">Tracking is optional. Trends are for your own context and should not replace clinical review.</p><div class="modal-actions"><button type="button" class="secondary-button" data-close-modal>Cancel</button><button type="submit" class="primary-button">Save measurement <span aria-hidden="true">${iconMarkup('arrow')}</span></button></div></form>`);
  }

  function openHealthModal() {
    setModal('Edit your health profile', 'My Health', `<form class="modal-form" data-modal-form="health"><div class="modal-form-grid"><label class="modal-field"><span>Name</span><input name="name" value="${escapeHTML(state.profile.name)}"></label><label class="modal-field"><span>Blood type</span><input name="bloodType" value="${escapeHTML(state.profile.bloodType)}" placeholder="e.g. O positive"></label><label class="modal-field full"><span>Conditions and history</span><input name="conditions" value="${escapeHTML(state.profile.conditions)}" placeholder="Only what you choose to save"></label><label class="modal-field full"><span>Allergies and adverse reactions</span><input name="allergies" value="${escapeHTML(state.profile.allergies)}" placeholder="Include reaction if useful"></label><label class="modal-field full"><span>Relevant health notes</span><textarea name="notes" rows="3">${escapeHTML(state.profile.notes)}</textarea></label></div><p class="modal-help">You can delete these details by clearing a field, or remove all locally saved hub data from your browser settings.</p><div class="modal-actions"><button type="button" class="secondary-button" data-close-modal>Cancel</button><button type="submit" class="primary-button">Save health profile <span aria-hidden="true">${iconMarkup('arrow')}</span></button></div></form>`);
  }

  function openTimelineModal() {
    setModal('Add a timeline entry', 'Health Timeline', `<form class="modal-form" data-modal-form="timeline"><div class="modal-form-grid"><label class="modal-field"><span>Entry type</span><select name="type"><option value="medication">Medication</option><option value="appointment">Appointment</option><option value="result">Test or result</option></select></label><label class="modal-field"><span>Date *</span><input name="date" type="date" required></label><label class="modal-field full"><span>Title *</span><input name="title" required maxlength="100" placeholder="What happened?"></label><label class="modal-field full"><span>Short note</span><textarea name="description" rows="3" maxlength="500" placeholder="Add useful context without identifying details"></textarea></label></div><p class="modal-help">Use the dedicated Symptom Diary to record intensity and context in your own words.</p><div class="modal-actions"><button type="button" class="secondary-button" data-close-modal>Cancel</button><button type="submit" class="primary-button">Add to timeline <span aria-hidden="true">${iconMarkup('arrow')}</span></button></div></form>`);
  }

  function openApiPermissions() {
    setModal('AI integrations', 'Privacy by design', `<div class="privacy-copy"><div class="privacy-highlight"><span aria-hidden="true">${iconMarkup('settings')}</span><p><b>Authorised tools are off by default.</b> Future assistants will need authentication, explicit permission and a limited scope before they can access your health hub.</p></div><h3>What an integration could do</h3><p>Retrieve an upcoming appointment, read a medication schedule, add a timeline entry or prepare a visit summary — only for the specific account and data scope you approve.</p><h3>What it cannot do here</h3><p>No assistant can diagnose, prescribe, change treatment or access your documents without a separate permission check.</p><div class="privacy-actions"><button type="button" class="secondary-button" data-close-modal>Close</button><button type="button" class="primary-button" data-api-ack>Keep integrations off</button></div></div>`);
  }

  function fillChat(prompt) {
    showView('ask');
    if (prompt) {
      els.chatInput.value = prompt;
      updateChatCount();
    }
    window.setTimeout(() => els.chatInput?.focus(), 0);
  }

  function prepareAppointment(appointment) {
    if (!appointment) { showToast('Add an upcoming appointment first.'); return; }
    const prompt = `Help me prepare for my upcoming appointment. Appointment reason: ${appointment.title || 'Not added'}. Provider: ${appointment.provider || 'Not added'}. Date and time: ${formatDate(appointment.date)} at ${formatTime(appointment.time)}. Location: ${appointment.location || 'Not added'}. My saved questions or notes: ${appointment.note || 'None added'}. Use only this information and any health details I have explicitly approved. Draft a concise visit brief with questions to ask. Do not diagnose or recommend changing treatment.`;
    fillChat(prompt);
  }

  function addChatMessage(role, text, loading = false) {
    const node = document.createElement('article');
    node.className = `chat-message ${role}${loading ? ' loading' : ''}`;
    node.dataset.chatRole = role;
    node.setAttribute('aria-busy', String(Boolean(loading)));
    const avatar = role === 'assistant'
      ? '<img class="doctorai-head-icon" src="/doctorai-head-logo-transparent.png?v=10" alt="">'
      : '<span class="user-avatar-label">You</span>';
    const label = role === 'assistant' ? 'DoctorAI' : 'You';
    node.innerHTML = `<span class="chat-message-avatar">${avatar}</span><div class="chat-message-body"><small>${label}</small><p></p></div>`;
    if (loading) node.querySelector('p').innerHTML = '<span class="thinking-dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="sr-only">DoctorAI is thinking</span>';
    else node.querySelector('p').textContent = text;
    els.chatMessages.append(node);
    els.chatPanel?.classList.add('has-messages');
    els.chatWelcome.hidden = true;
    scrollConversation();
    return node;
  }

  function addChatAction(node, action, label) {
    const actions = node.querySelector('.chat-message-actions') || document.createElement('div');
    actions.className = 'chat-message-actions';
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.chatAction = action;
    button.textContent = label;
    actions.append(button);
    node.querySelector('.chat-message-body').append(actions);
  }

  function setChatAnswer(node, answer) {
    node.classList.remove('loading', 'streaming', 'chat-error');
    node.removeAttribute('aria-busy');
    const message = String(answer || '').trim();
    node.querySelector('p').textContent = message;
    addChatAction(node, 'copy', 'Copy answer');
  }

  function beginChatAnswer(node) {
    node.classList.remove('loading', 'chat-error');
    node.classList.add('streaming');
    node.setAttribute('aria-busy', 'true');
    node.querySelector('p').textContent = '';
    const sendButton = $('#chat-send');
    if (sendButton) {
      sendButton.setAttribute('aria-label', 'DoctorAI is typing');
      sendButton.innerHTML = `Typing… <b aria-hidden="true">${iconMarkup('upload', 18)}</b>`;
    }
    setChatStatus('DoctorAI is writing the answer.', true);
  }

  function appendChatAnswer(node, answer) {
    if (node.classList.contains('loading')) beginChatAnswer(node);
    node.querySelector('p').textContent = answer;
    if (els.conversationScroll) els.conversationScroll.scrollTop = els.conversationScroll.scrollHeight;
  }

  async function readChatStream(response, node, requestId) {
    if (!response.body?.getReader) throw new Error('Live response is unavailable in this browser.');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let answer = '';
    const processBlock = block => {
      const data = block.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
      if (!data || data === '[DONE]') return;
      let payload;
      try { payload = JSON.parse(data); } catch { return; }
      if (payload.error) throw new Error(payload.error);
      if (typeof payload.replace === 'string') {
        answer = payload.replace.slice(0, 12000);
        if (requestId === chatRequestId) appendChatAnswer(node, answer);
      }
      if (typeof payload.delta === 'string' && payload.delta) {
        answer = (answer + payload.delta).slice(0, 12000);
        if (requestId === chatRequestId) appendChatAnswer(node, answer);
      }
    };
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
      buffer = buffer.replace(/\r\n/g, '\n');
      let boundary;
      while ((boundary = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        processBlock(block);
      }
      if (done || requestId !== chatRequestId) break;
    }
    if (buffer.trim()) processBlock(buffer.trim());
    if (!answer.trim()) throw new Error('DoctorAI returned an empty answer.');
    return answer;
  }

  async function typeChatAnswer(node, answer, requestId) {
    const text = String(answer || '');
    if (prefersReducedMotion()) {
      appendChatAnswer(node, text);
      return text;
    }
    const step = Math.max(2, Math.ceil(text.length / 180));
    beginChatAnswer(node);
    for (let index = step; index < text.length; index += step) {
      if (requestId !== chatRequestId) return text;
      appendChatAnswer(node, text.slice(0, index));
      await new Promise(resolve => window.setTimeout(resolve, 12));
    }
    appendChatAnswer(node, text);
    return text;
  }

  function setChatError(node, message, retryText, action = 'retry') {
    node.classList.remove('loading');
    node.classList.add('chat-error');
    node.removeAttribute('aria-busy');
    node.dataset.retryText = String(retryText || '').slice(0, 2000);
    node.dataset.chatErrorAction = action;
    node.querySelector('p').textContent = message;
    addChatAction(node, action, action === 'signin' ? 'Sign in again' : 'Try again');
  }

  function clearChat({ confirm = true, notify = true } = {}) {
    if (confirm && chatHistory.length && !window.confirm('Start a new conversation? The messages will be cleared from this browser session.')) return false;
    chatRequestId += 1;
    if (chatController) chatController.abort();
    chatController = null;
    chatBusy = false;
    chatHistory = [];
    els.chatMessages.innerHTML = '';
    els.chatPanel?.classList.remove('has-messages');
    els.chatWelcome.hidden = false;
    if (els.chatInput) {
      els.chatInput.disabled = false;
      els.chatInput.value = '';
      updateChatCount();
    }
    const sendButton = $('#chat-send');
    if (sendButton) {
      sendButton.disabled = false;
      sendButton.removeAttribute('aria-busy');
      sendButton.setAttribute('aria-label', 'Send message');
      sendButton.innerHTML = `Send <b aria-hidden="true">${iconMarkup('upload', 18)}</b>`;
    }
    setChatStatus('New conversation ready.', false);
    if (notify) showToast('Conversation cleared from this browser session.');
    return true;
  }

  function updateChatCount() {
    if (els.chatCount) els.chatCount.textContent = `${els.chatInput.value.length} / 2000`;
    els.chatInput.style.height = 'auto';
    els.chatInput.style.height = `${Math.min(150, Math.max(57, els.chatInput.scrollHeight))}px`;
  }

  function chatErrorMessage(error) {
    if (error?.name === 'AbortError') return 'DoctorAI took too long to respond. Check your connection and try again.';
    if (error?.status === 401) return 'Your private session has ended. Sign in again to continue.';
    return error?.message || 'DoctorAI could not answer right now. Your message was not saved to this conversation.';
  }

  async function sendChat(message, { retry = false } = {}) {
    const text = String(message ?? els.chatInput.value).trim();
    if (!text || chatBusy) return;
    if (!authUser) {
      showToast('Sign in with Google to keep your DoctorAI conversation private.');
      openGoogleSignIn();
      return;
    }
    const requestId = ++chatRequestId;
    chatBusy = true;
    const sendButton = $('#chat-send');
    if (sendButton) {
      sendButton.disabled = true;
      sendButton.setAttribute('aria-busy', 'true');
      sendButton.setAttribute('aria-label', 'Sending message');
      sendButton.innerHTML = `Sending… <b aria-hidden="true">${iconMarkup('upload', 18)}</b>`;
    }
    if (els.chatInput) {
      els.chatInput.disabled = true;
      els.chatInput.value = '';
    }
    updateChatCount();
    if (!retry) {
      chatHistory.push({ role: 'user', content: text });
      chatHistory = chatHistory.slice(-CHAT_MAX_MESSAGES);
      addChatMessage('user', text);
    }
    const loadingNode = addChatMessage('assistant', '', true);
    setChatStatus('DoctorAI is thinking through your question.', true);
    const controller = new AbortController();
    chatController = controller;
    const timeout = window.setTimeout(() => controller.abort(), 60000);
    try {
      const memory = approvedChatMemory();
      const requestBody = { messages: chatHistory.slice(-CHAT_MAX_MESSAGES), path: 'health-hub', responseLength: chatResponseLength, stream: true };
      if (memory.length) requestBody.memory = memory;
      const response = await fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(requestBody), signal: controller.signal });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        const error = new Error(data.error || 'DoctorAI is unavailable right now.');
        error.status = response.status;
        throw error;
      }
      let answer = '';
      if ((response.headers.get('content-type') || '').includes('text/event-stream')) {
        answer = await readChatStream(response, loadingNode, requestId);
      } else {
        const data = await response.json().catch(() => ({}));
        answer = data.answer || data.reply || data.message || data.content || 'I received your question. Please discuss any important decisions with a qualified healthcare professional.';
        await typeChatAnswer(loadingNode, answer, requestId);
      }
      if (requestId !== chatRequestId) return;
      setChatAnswer(loadingNode, answer);
      chatHistory.push({ role: 'assistant', content: String(answer).slice(0, 6000) });
      chatHistory = chatHistory.slice(-CHAT_MAX_MESSAGES);
      setChatStatus('DoctorAI replied.', false);
    } catch (error) {
      if (requestId !== chatRequestId) return;
      setChatError(loadingNode, chatErrorMessage(error), error?.status === 401 ? '' : text, error?.status === 401 ? 'signin' : 'retry');
      setChatStatus('DoctorAI could not answer. You can try again.', false);
    } finally {
      window.clearTimeout(timeout);
      if (requestId !== chatRequestId) return;
      chatBusy = false;
      if (chatController === controller) chatController = null;
      if (els.chatInput) els.chatInput.disabled = false;
      if (sendButton) {
        sendButton.disabled = false;
        sendButton.removeAttribute('aria-busy');
        sendButton.setAttribute('aria-label', 'Send message');
        sendButton.innerHTML = `Send <b aria-hidden="true">${iconMarkup('upload', 18)}</b>`;
      }
      scrollConversation();
    }
  }

  async function copyChatAnswer(button) {
    const text = button.closest('.chat-message')?.querySelector('p')?.textContent?.trim();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      showToast('Answer copied to your clipboard.');
      return;
    } catch {}
    const fallback = document.createElement('textarea');
    fallback.value = text;
    fallback.setAttribute('readonly', '');
    fallback.style.position = 'fixed'; fallback.style.opacity = '0';
    document.body.append(fallback); fallback.select();
    try { document.execCommand('copy'); showToast('Answer copied to your clipboard.'); }
    catch { showToast('Copy is unavailable on this device.'); }
    fallback.remove();
  }

  const documentPickerContexts = new Map();
  let documentUploadBusy = false;
  async function openDocumentFilePicker(inputId) {
    const context = { owner: healthOwnerRevision, session: accountSessionRevision };
    if (!entitlementReady) await loadEntitlement();
    if (context.owner !== healthOwnerRevision || context.session !== accountSessionRevision) { showToast('Your account changed. Reopen the file picker to continue.'); return; }
    if (!hasProAccess()) { window.location.href = '/subscription#plans'; return; }
    if (!currentSessionOwnerVerified() || !authUser) {
      if (!authUser) openGoogleSignIn();
      else showToast('Confirm your sign-in before uploading a private health document.');
      return;
    }
    if (documentUploadBusy) { showToast('A document upload is already in progress.'); return; }
    const input = document.getElementById(inputId);
    if (!input) return;
    documentPickerContexts.set(input, context);
    input.value = '';
    input.click();
  }
  function documentFileChosen(event) {
    const input = event.target, file = input.files?.[0], context = documentPickerContexts.get(input);
    input.value = '';
    documentPickerContexts.delete(input);
    if (!file) return;
    if (!documentCaptureAllowed(context)) { showToast('Your account changed. No document was uploaded.'); return; }
    addDocument(file, context);
  }

  let documentCaptureContext = null;
  function documentCaptureAllowed(context) {
    return Boolean(context && currentSessionOwnerVerified() && authUser && hasProAccess()
      && context.owner === healthOwnerRevision && context.session === accountSessionRevision);
  }
  async function openDocumentCapture() {
    const context = { owner: healthOwnerRevision, session: accountSessionRevision };
    if (!entitlementReady) await loadEntitlement();
    if (context.owner !== healthOwnerRevision || context.session !== accountSessionRevision) return;
    if (!hasProAccess()) { window.location.href = '/subscription#plans'; return; }
    if (!currentSessionOwnerVerified() || !authUser) { openGoogleSignIn(); return; }
    documentCaptureContext = null;
    setModal('Scan document', 'Private document photo', `<p class="document-capture-copy">Take a photo where your browser supports a camera, or choose a JPG/PNG image. It will be saved to your existing private document library, not added as a medicine.</p><p class="document-capture-copy">This captures a document image only. It does not extract text, interpret results or check prescriptions. Maximum file size: 2 MB.</p><label class="document-capture-consent"><input type="checkbox" data-document-capture-consent> I agree to upload the photo I choose to my private DoctorAI document storage.</label><div class="modal-actions document-capture-actions"><button type="button" class="secondary-button" data-close-modal>Cancel</button><button type="button" class="primary-button" data-document-capture-choose data-capture-owner="${context.owner}" data-capture-session="${context.session}">Take or choose a photo</button></div>`);
  }
  function chooseDocumentCapture(control) {
    const context = { owner: Number(control.dataset.captureOwner), session: Number(control.dataset.captureSession) };
    if (!documentCaptureAllowed(context)) { documentCaptureContext = null; closeModal(); showToast('Your account changed. Reopen Scan document to continue.'); return; }
    const consent = els.modalBody.querySelector('[data-document-capture-consent]');
    if (!consent?.checked) { showToast('Confirm the photo upload before opening the camera or file picker.'); consent?.focus(); return; }
    documentCaptureContext = context;
    const input = $('#document-capture'); input.value = ''; input.click();
  }
  async function saveCapturedDocument(event) {
    const file = event.target.files?.[0], context = documentCaptureContext;
    event.target.value = ''; documentCaptureContext = null;
    if (!file) return;
    if (!documentCaptureAllowed(context)) { showToast('Your account changed. No document was uploaded.'); return; }
    if (!['image/jpeg','image/png'].includes(file.type)) { showToast('Choose a JPG or PNG document photo.'); return; }
    closeModal();
    await addDocument(file, context);
  }

  const documentDetails = file => {
    const name = String(file?.name || 'Health document');
    const lower = name.toLowerCase();
    if (/prescription|script|rx/.test(lower)) return { category: 'prescription', type: 'Prescription' };
    if (/lab|blood|test|result/.test(lower)) return { category: 'result', type: 'Test or lab result' };
    if (/referral/.test(lower)) return { category: 'referral', type: 'Referral' };
    if (/discharge/.test(lower)) return { category: 'discharge', type: 'Discharge letter' };
    if (/specialist/.test(lower)) return { category: 'specialist', type: 'Specialist letter' };
    if (/certificate/.test(lower)) return { category: 'certificate', type: 'Medical certificate' };
    if (/imaging|xray|x-ray|scan|ultrasound|mri|ct/.test(lower)) return { category: 'imaging', type: 'Imaging report' };
    return { category: 'other', type: 'Medical document' };
  };
  const fileAsDataUrl = file => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('The file could not be read on this device.'));
    reader.readAsDataURL(file);
  });
  const formatFileSize = bytes => bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

  async function addDocument(file, captureContext = null) {
    if (!file) return;
    if (!hasProAccess()) {
      showToast('File and photo uploads are only available with DoctorAI Pro.');
      window.location.href = '/subscription#plans';
      return;
    }
    if (!authUser) { openGoogleSignIn(); showToast('Sign in before uploading a private health document.'); return; }
    if (!documentCaptureAllowed(captureContext)) { showToast('Your account changed. No document was uploaded.'); return; }
    if (file.size > 2 * 1024 * 1024) { showToast('Choose a document smaller than 2 MB.'); return; }
    if (documentUploadBusy) { showToast('A document upload is already in progress.'); return; }
    documentUploadBusy = true;
    const details = documentDetails(file);
    let uploadSent = false, responseReceived = false;
    showToast('Encrypting and storing your private document…');
    try {
      const data = await fileAsDataUrl(file);
      if (!documentCaptureAllowed(captureContext)) { showToast('Your account changed. No document was uploaded.'); return; }
      uploadSent = true;
      const response = await fetch('/api/documents', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: file.name, category: details.category, type: details.type, data })
      });
      responseReceived = true;
      const payload = await response.json().catch(() => ({}));
      if (!documentCaptureAllowed(captureContext)) return;
      if (!response.ok && payload.code === 'document_cleanup_incomplete' && /^doc-[0-9a-f-]{36}$/i.test(String(payload.reference || ''))) {
        setModal('Upload needs attention', 'Private document', `<p class="modal-help">The upload did not finish and cleanup could not be confirmed. Contact <a href="mailto:support@doctoraiworld.com">support@doctoraiworld.com</a> with this reference:</p><p class="modal-help"><strong>${escapeHTML(payload.reference)}</strong></p><div class="modal-actions"><button type="button" class="secondary-button" data-close-modal>Close</button></div>`);
        return;
      }
      if (!response.ok) throw new Error(payload.error || 'Secure document storage is unavailable right now.');
      const saved = payload.document || {};
      if (typeof saved.id !== 'string' || !saved.id) throw new Error('Upload could not be confirmed. Check your document library before trying again.');
      state.documents.unshift({
        id: saved.id,
        category: saved.category || details.category,
        type: saved.type || details.type,
        title: saved.name || file.name,
        description: 'Securely stored · review or download only when you choose',
        date: 'Added today',
        size: `${(file.name.split('.').pop() || 'FILE').toUpperCase()} · ${formatFileSize(saved.size || file.size)}`,
        createdAt: saved.createdAt || Date.now()
      });
      state.timeline.unshift({ id: `timeline-${Date.now()}`, source: 'document', type: 'result', date: new Date().toISOString().slice(0, 10), title: 'Health document uploaded', description: saved.name || file.name, icon: '▤' });
      saveState();
      renderResults(); renderDocuments(); renderTimeline(); renderActivity();
      showToast('Document encrypted and added to your private library.');
    } catch (error) {
      if (!documentCaptureAllowed(captureContext)) return;
      showToast(uploadSent && !responseReceived ? 'Upload could not be confirmed. Check your document library before trying again.' : (error?.message || 'Secure document storage is unavailable right now.'));
    } finally {
      documentUploadBusy = false;
    }
  }

  async function deleteDocument(id) {
    const document = state.documents.find(item => item.id === id);
    if (!document || !window.confirm(`Delete “${document.title}” from your private library? This cannot be undone.`)) return;
    try {
      const response = await fetch(`/api/documents?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || 'The document could not be deleted.');
      state.documents = state.documents.filter(item => item.id !== id);
      state.timeline = state.timeline.filter(item => !(item.source === 'document' && item.description === document.title));
      saveState(); renderResults(); renderDocuments(); renderTimeline(); renderActivity();
      showToast('Document deleted from private storage.');
    } catch (error) { showToast(error?.message || 'The document could not be deleted.'); }
  }

  function exportHealthData() {
    const payload = {
      exportedAt: new Date().toISOString(),
      notice: 'This export contains the health information you saved in DoctorAI. It does not include document files; download those individually from Documents.',
      data: serialiseHealthState()
    };
    const file = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = `doctorai-health-export-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Your private hub data export has downloaded.');
  }

  async function deleteHealthData() {
    if (cloudSyncBusy) { showToast('A private save is finishing. Please try deletion again in a moment.'); return; }
    if (deleteHealthData.busy) return;
    if (!window.confirm('Delete health-hub records saved in this browser for every DoctorAI profile on this device? If signed in, this also deletes your current account\'s hub records and uploaded files. This cannot be undone.')) return;
    deleteHealthData.busy = true;
    window.clearTimeout(cloudSyncTimer);
    const syncWasEnabled = cloudSyncEnabled;
    cloudSyncEnabled = false;
    cloudSyncDirty = false;
    cloudSyncRevision += 1;
    accountSessionRevision += 1; // Invalidate an earlier account-state load before it can restore deleted records.
    const deletionScope = accountSyncScope();
    const ownerChanged = () => {
      if (deletionScope === accountSyncScope()) return false;
      deleteHealthData.busy = false;
      showToast('The account changed during deletion. Check the previous account before retrying; this page did not clear the new account.');
      return true;
    };
    let cloudDeletionFailed = false;
    showToast('Deleting health data… Please keep this page open.');
    if (authUser) {
      // Fetch the account inventory, including files uploaded on other devices.
      // Retain the local record on failure so the user can retry or export it.
      let documents = [];
      try {
        const response = await fetch('/api/documents', { cache: 'no-store' });
        const payload = await response.json();
        if (!response.ok || !Array.isArray(payload.documents)) throw new Error('Document inventory unavailable');
        documents = payload.documents;
      } catch { cloudDeletionFailed = true; }
      if (ownerChanged()) return;
      for (const document of documents) {
        if (ownerChanged()) return;
        try {
          const response = await fetch(`/api/documents?id=${encodeURIComponent(document.id)}`, { method: 'DELETE' });
          if (!response.ok && response.status !== 404) cloudDeletionFailed = true;
        } catch { cloudDeletionFailed = true; }
      }
      if (ownerChanged()) return;
      try {
        if (cloudDeletionFailed) throw new Error('Document deletion incomplete');
        const response = await fetch('/api/health/state', { method: 'DELETE' });
        if (!response.ok) cloudDeletionFailed = true;
      } catch { cloudDeletionFailed = true; }
    }
    if (ownerChanged()) return;
    deleteHealthData.busy = false;
    if (cloudDeletionFailed) {
      setSyncStatus('Deletion incomplete — retry in Privacy controls');
      showToast('Deletion could not finish. Some cloud files may already be removed. Your local record is kept; retry from Privacy controls when connected. Sync is paused until you reload.');
      return;
    }
    await medicationCheckController.setConsent(false);
    state.medications = []; state.appointments = []; state.providers = []; state.timeline = []; state.documents = []; state.measurements = []; state.tasks = []; state.profile = clone(emptyProfile); state.memoryEnabled = false; state.memoryDetails = [];
    localStateUpdatedAt = 0;
    sessionHealthStateCache.clear();
    discardPreparationDrafts(true);
    const deviceCleared = removeDeviceHealthData();
    localStorageRemovalFailed = !deviceCleared;
    if (!deviceCleared) {
      deviceStorageChoice = 'session-cleanup-incomplete';
      localStorageAllowed = false;
      try { localStorage.setItem(storageConsentKey, deviceStorageChoice); } catch {}
    }
    clearChat({ confirm: false, notify: false });
    cloudSyncEnabled = deviceCleared && syncWasEnabled;
    renderAll();
    if (!deviceCleared) {
      setSyncStatus('Browser cleanup incomplete - account sync paused');
      showToast('Account deletion finished, but old browser data may remain. Clear this site\'s browser data before using this device again.');
      return;
    }
    closePrivacy();
    setSyncStatus('Health data deleted');
    showToast(authUser ? 'Your device and account health data have been deleted.' : 'Health data was deleted from this session/device. Sign in to delete any account copy.');
  }

  function rejectMedicationForm(form, message, field) {
    const error = form.querySelector('#medication-form-error');
    if (error) error.textContent = message;
    field?.setAttribute('aria-invalid', 'true');
    field?.focus();
    showToast(message);
  }

  function handleModalSubmit(event) {
    if (event.target.matches('[data-care-summary-form]')) { event.preventDefault(); reviewCareSummary(event.target); return; }
    if (event.target.matches('[data-appointment-request-form]')) { event.preventDefault(); reviewAppointmentRequest(event.target); return; }
    const form = event.target.closest('[data-modal-form]');
    if (!form) return;
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form).entries());
    if (form.dataset.modalForm === 'today-checkin') { createTodayPlan(form, values); return; }
    const today = new Date().toISOString().slice(0, 10);
    let destinationView = '';
    let postSaveToast = '';
    let focusMedicationSafetyPanel = false;
    if (form.dataset.modalForm === 'symptom-guidance') {
      const result = form.querySelector('[data-guidance-result]');
      const immediate = String(values['guidance-immediate'] || '');
      if (!['yes', 'no', 'unsure'].includes(immediate)) {
        showToast('Choose an answer before continuing.');
        form.querySelector('input[name="guidance-immediate"]')?.focus();
        return;
      }
      if (immediate !== 'no') {
        setSymptomGuidanceResult(result, 'emergency', 'Seek emergency help now', 'Call your local emergency service now and do not wait for an AI response.', 'DoctorAI cannot assess or monitor emergencies.');
        return;
      }
      const worsening = String(values['guidance-worsening'] || '');
      if (!['yes', 'no', 'unsure'].includes(worsening)) {
        showToast('Choose an answer about how the symptom is changing.');
        form.querySelector('[data-guidance-worsening-fieldset] input')?.focus();
        return;
      }
      if (worsening !== 'no') {
        setSymptomGuidanceResult(result, 'urgent', 'Seek prompt professional advice', 'Contact an urgent-care service or your clinician today. If you may be in immediate danger, call your local emergency service.', 'This check cannot rule out a serious problem.');
        return;
      }
      setSymptomGuidanceResult(result, 'monitor', 'Keep tracking and arrange care if needed', 'Record changes in your diary and contact a qualified healthcare professional if the symptom persists, worsens or concerns you.', 'No serious problem has been ruled out.');
      return;
    }
    if (form.dataset.modalForm === 'medication-reaction') {
      const medication = currentMedicationRecords().find(item => String(item.id) === form.dataset.medicationId);
      if (!medication) { rejectMedicationForm(form, 'This medicine is no longer current. Close this form and review your list.', form.elements.reaction); return; }
      const reaction = String(values.reaction || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      if (!reaction || values.reactionDeclared !== 'on') { rejectMedicationForm(form, 'Describe what you noticed and confirm your declaration.', !reaction ? form.elements.reaction : form.elements.reactionDeclared); return; }
      const entries = medicationProfileAllergyEntries();
      const duplicate = entries.some(entry => entry.certainty === 'suspected' && entry.medicationId === String(medication.id) && medicationTextKey(entry.substance) === medicationTextKey(medication.name) && medicationTextKey(entry.reaction) === medicationTextKey(reaction));
      if (duplicate) { rejectMedicationForm(form, 'That possible reaction is already recorded. Review it in your health profile.', form.elements.reaction); return; }
      entries.push({ id: 'custom:' + (window.crypto?.randomUUID?.() || Date.now()), substance: medication.name, reactionId: '', reaction, certainty: 'suspected', source: 'user', medicationId: String(medication.id) });
      state.profile.allergyEntries = entries;
      state.profile.allergies = window.DoctorAITerminology.compatibilityFields([], entries).allergies;
      destinationView = 'medications';
      postSaveToast = 'Possible reaction saved for review. The cause is not confirmed.';
    } else if (form.dataset.modalForm === 'medication') {
      const editingId = String(form.dataset.editMedicationId || '');
      const existingIndex = editingId ? state.medications.findIndex(item => String(item.id) === editingId) : -1;
      if (editingId && existingIndex < 0) { showToast('This saved medication is no longer in your list. Close this form and reopen the medication you want to edit.'); return; }
      const existingMedication = existingIndex >= 0 ? state.medications[existingIndex] : null;
      const name = String(values.name || '').replace(/\s+/g, ' ').trim();
      const dose = String(values.dose || '').replace(/\s+/g, ' ').trim();
      const doseAmountRaw = String(values.doseAmount || '').trim();
      const doseUnitChoice = String(values.doseUnitChoice || '').trim();
      const doseUnitCustom = String(values.doseUnitCustom || '').replace(/\s+/g, ' ').trim();
      const standardDoseUnits = ['tablets', 'capsules', 'mL', 'mg', 'drops', 'patches', 'units'];
      if ((doseAmountRaw || doseUnitChoice || doseUnitCustom) && !doseAmountRaw) { rejectMedicationForm(form, 'Add the amount, or clear the unit selection.', form.elements.doseAmount); return; }
      if (doseAmountRaw && (doseAmountRaw.length > 18 || !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(doseAmountRaw) || !Number.isFinite(Number(doseAmountRaw)) || Number(doseAmountRaw) <= 0 || Number(doseAmountRaw) > 1000000)) { rejectMedicationForm(form, 'Enter a positive amount of up to 18 characters using numbers only, or leave it blank if unknown.', form.elements.doseAmount); return; }
      if (doseAmountRaw && !doseUnitChoice) { rejectMedicationForm(form, 'Choose a unit for the amount, or leave both fields blank.', form.elements.doseUnitChoice); return; }
      if (doseAmountRaw && doseUnitChoice === 'other' && (!doseUnitCustom || doseUnitCustom.length > 32)) { rejectMedicationForm(form, 'Enter the custom unit as written on the label.', form.elements.doseUnitCustom); return; }
      if (doseAmountRaw && doseUnitChoice !== 'other' && !standardDoseUnits.includes(doseUnitChoice)) { rejectMedicationForm(form, 'Choose a listed unit or enter a custom unit.', form.elements.doseUnitChoice); return; }
      const doseAmount = doseAmountRaw;
      const doseUnit = doseUnitChoice === 'other' ? doseUnitCustom : doseUnitChoice;
      if (dose.length > 80 && !(existingMedication && String(existingMedication.dose || '') === dose)) { rejectMedicationForm(form, 'Strength and form text is longer than 80 characters. No text was shortened; keep the strength and form only, and record other package text in directions.', form.elements.dose); return; }
      if (!name) { rejectMedicationForm(form, 'Add the medication name exactly as shown on the label.', form.elements.name); return; }
      if (name.length > 500) { rejectMedicationForm(form, 'This medicine name is longer than 500 characters. No text was shortened; enter the full label name in a shorter field only if it is shown that way on your package.', form.elements.name); return; }
      const scanReviewRequired = form.dataset.scanReviewRequired === 'true';
      const scanFieldsReviewed = values.scanFieldsReviewed === 'on';
      if (scanReviewRequired && !scanFieldsReviewed) { rejectMedicationForm(form, 'Compare the extracted name, strength, ingredients and directions with the original label before saving.', form.elements.scanFieldsReviewed); return; }
      const activeIngredients = [...new Set(String(values.activeIngredients || '').split(/[;,\n]/).map(item => item.replace(/\s+/g, ' ').trim().slice(0, 120)).filter(Boolean))];
      if (activeIngredients.length > 8) { rejectMedicationForm(form, 'Add no more than eight active ingredient names, separated by commas or semicolons.', form.elements.activeIngredients); return; }
      const ingredientsManuallyConfirmed = values.ingredientsConfirmed === 'on';
      if (activeIngredients.length && !ingredientsManuallyConfirmed) { rejectMedicationForm(form, 'Check that every active ingredient on the original label appears above before saving.', form.elements.ingredientsConfirmed); return; }
      const rawCatalogueMatch = form.catalogueSelection;
      const catalogueMatch = rawCatalogueMatch && rawCatalogueMatch.productName === name && /^pharmac-[a-z0-9]+$/.test(String(rawCatalogueMatch.productId || '')) && typeof rawCatalogueMatch.datasetVersion === 'string' && Array.isArray(rawCatalogueMatch.ingredients) && rawCatalogueMatch.ingredients.length <= 8 && rawCatalogueMatch.ingredients.every(item => item && typeof item.id === 'string' && item.id.length <= 120 && typeof item.name === 'string' && item.name.length > 0 && item.name.length <= 120) ? {
        productId: rawCatalogueMatch.productId, productName: rawCatalogueMatch.productName,
        datasetVersion: rawCatalogueMatch.datasetVersion, sourceDate: String(rawCatalogueMatch.sourceDate || ''),
        brand: String(rawCatalogueMatch.brand || ''), chemical: String(rawCatalogueMatch.chemical || ''),
        formulation: String(rawCatalogueMatch.formulation || ''), market: String(rawCatalogueMatch.market || ''),
        ruleInteractionRoute: String(rawCatalogueMatch.ruleInteractionRoute || ''),
        sourceIds: { pharmacodes: [...(rawCatalogueMatch.sourceIds?.pharmacodes || [])], nzmtIds: [...(rawCatalogueMatch.sourceIds?.nzmtIds || [])] },
        ingredients: rawCatalogueMatch.ingredients.map(item => ({ id: item.id, name: item.name })),
        ingredientsComplete: rawCatalogueMatch.ingredientsComplete === true, doseStatus: 'unverified'
      } : null;
      if (rawCatalogueMatch && !catalogueMatch) { rejectMedicationForm(form, 'The selected catalogue row could not be verified. Search and select the exact product again, or save the label name without a catalogue selection.', form.elements.name); return; }
      const frequency = ['Once daily', 'Twice daily', 'As needed', 'Weekly'].includes(values.frequency) ? values.frequency : '';
      const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(values.time || '')) ? String(values.time) : '';
      const supplyInput = String(values.supply ?? '').trim();
      const supplyAmount = supplyInput === '' ? null : Number(supplyInput);
      const supply = supplyAmount !== null && Number.isFinite(supplyAmount) && supplyAmount >= 0 ? Math.min(999999, supplyAmount) : null;
      const refill = values.refill ? formatDate(values.refill) : editingId && values.clearRefill !== 'on' ? String(existingMedication?.refill || 'Not set') : 'Not set';
      const suppliedInstructions = String(values.instructions || '');
      const instructions = existingMedication && String(existingMedication.instructions || '').replace(/\r\n/g, '\n') === suppliedInstructions.replace(/\r\n/g, '\n')
        ? String(existingMedication.instructions || '')
        : suppliedInstructions.replace(/\s+/g, ' ').trim().slice(0, 500);
      const existingScanDetailsUnchanged = existingMedication
        && existingMedication.name === name && existingMedication.dose === dose
        && String(existingMedication.doseAmount || '') === doseAmount && String(existingMedication.doseUnit || '') === doseUnit
        && String(existingMedication.catalogueMatch?.productId || '') === String(catalogueMatch?.productId || '')
        && JSON.stringify(existingMedication.activeIngredients || []) === JSON.stringify(activeIngredients)
        && existingMedication.instructions === instructions;
      const medicationRecord = { ...(existingMedication || {}), id: existingMedication?.id || ('med-' + Date.now()), name, dose, doseAmount, doseUnit, activeIngredients, activeIngredientsConfirmed: activeIngredients.length > 0 && ingredientsManuallyConfirmed, activeIngredientsManuallyConfirmed: activeIngredients.length > 0 && ingredientsManuallyConfirmed, scanFieldsReviewed: scanReviewRequired ? scanFieldsReviewed : Boolean(existingMedication?.scanFieldsReviewed === true && existingScanDetailsUnchanged), frequency, instructions, time, status: existingMedication?.status ?? 'due', supply, refill, startDate: /^\d{4}-\d{2}-\d{2}$/.test(String(values.startDate || '')) ? values.startDate : '', endDate: /^\d{4}-\d{2}-\d{2}$/.test(String(values.endDate || '')) ? values.endDate : '', prescriptionExpiry: /^\d{4}-\d{2}-\d{2}$/.test(String(values.prescriptionExpiry || '')) ? values.prescriptionExpiry : '', repeats: String(values.repeats || '').replace(/\s+/g, ' ').trim().slice(0, 30) };
      if (catalogueMatch) medicationRecord.catalogueMatch = catalogueMatch;
      else delete medicationRecord.catalogueMatch;
      if (existingIndex >= 0) state.medications[existingIndex] = medicationRecord;
      else state.medications.push(medicationRecord);
      clearMedicationSafetyResults();
      state.timeline.unshift({ id: `timeline-${Date.now()}`, source: 'medication-list-change', medicationId: medicationRecord.id, type: 'medication', date: briefLocalDate(new Date()), title: `${name} ${editingId ? 'updated' : 'added'}`, description: `${dose} · ${frequency || 'schedule needs review'}`, icon: '▣' });
      if (editingId) {
        destinationView = 'medications';
        postSaveToast = 'Medication updated. Review the details you saved; any local check has limited coverage.';
        focusMedicationSafetyPanel = true;
      } else if (form.dataset.scanAttempted === 'true') {
        destinationView = 'medications';
        postSaveToast = scanReviewRequired && scanFieldsReviewed ? 'Scanned medication saved after you checked it against the original label. Any local check has limited coverage.' : 'Medication saved. Check its details against the original label. Any local check has limited coverage.';
        focusMedicationSafetyPanel = true;
      } else {
        showToast('Medication saved.');
      }
    } else if (form.dataset.modalForm === 'provider') {
      const clean = (value, max) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
      const name = clean(values.name, 120);
      if (!name) { showToast('Add the doctor’s name.'); form.elements.name?.focus(); return; }
      const id = clean(values.id, 80) || `provider-${Date.now()}`;
      const provider = { id, name, practice: clean(values.practice, 160), phone: clean(values.phone, 40), email: clean(values.email, 160), address: clean(values.address, 240), notes: clean(values.notes, 300) };
      const existingIndex = state.providers.findIndex(item => item.id === id);
      if (existingIndex >= 0) state.providers[existingIndex] = provider; else state.providers.unshift(provider);
      saveState(); renderProfile(); showToast(existingIndex >= 0 ? 'Doctor details updated.' : 'Local doctor saved.');
    } else if (form.dataset.modalForm === 'appointment') {
      const editingId = String(form.dataset.editAppointmentId || '');
      const existingIndex = editingId ? state.appointments.findIndex(item => String(item.id) === editingId) : -1;
      if (editingId && existingIndex < 0) { showToast('This appointment is no longer in your list. Close this form and reopen the appointment you want to edit.'); return; }
      const existing = existingIndex >= 0 ? state.appointments[existingIndex] : null;
      const title = String(values.title || '').trim();
      const date = briefDate(values.date);
      const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(values.time || '')) ? String(values.time) : '';
      if (!title || !date || !time) { showToast('Add an appointment reason, a valid date and a time before saving.'); (!title ? form.elements.title : !date ? form.elements.date : form.elements.time)?.focus(); return; }
      const note = String(values.note || '');
      const appointment = { ...(existing || {}), id: existing?.id ?? `appt-${Date.now()}`, title, provider: String(values.provider || '').trim() || 'Provider to confirm', date, time, location: String(values.location || '').trim() || 'Location to confirm', note, status: existing?.status ?? 'upcoming' };
      if (existing && Object.hasOwn(existing, 'notes')) appointment.notes = note;
      if (existingIndex >= 0) state.appointments[existingIndex] = appointment;
      else state.appointments.push(appointment);
      state.timeline.unshift({ id: `timeline-${Date.now()}`, type: 'appointment', appointmentId: appointment.id, date: editingId ? briefLocalDate(new Date()) : date, title: `${title} ${editingId ? 'updated' : 'added'}`, description: `${appointment.provider} · ${formatDate(date)}`, icon: '◷' });
      destinationView = 'appointments';
      postSaveToast = editingId ? 'Appointment updated.' : 'Appointment saved to your timeline.';
    } else if (form.dataset.modalForm === 'symptom') {
      const name = String(values.name || '').trim();
      if (!name) { showToast('Please describe the symptom in your own words.'); form.elements.name?.focus(); return; }
      const severity = symptomSeverity(values.severity);
      const beforePatternCounts = new Map(getSymptomPatternInsights(state.timeline).map(insight => [insight.key, insight.count]));
      const id = String(values.id || '').trim() || `symptom-${Date.now()}`;
      const existingIndex = state.timeline.findIndex(item => item.id === id && item.type === 'symptom');
      const existing = existingIndex >= 0 ? state.timeline[existingIndex] : null;
      const now = new Date();
      const localToday = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(values.date || '')) ? String(values.date) : '';
      if (!date || date > localToday) { showToast('Choose today or an earlier date.'); form.elements.date?.focus(); return; }
      const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(values.time || '')) ? String(values.time) : '';
      const compact = (value, max) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
      const entry = { id, source: 'symptom-diary', type: 'symptom', name: name.slice(0, 100), title: `Symptom recorded: ${name.slice(0, 100)}`, severity, date, time, duration: compact(values.duration, 80), location: compact(values.location, 120), frequency: compact(values.frequency, 120), quality: compact(values.quality, 120), associatedSymptoms: compact(values.associatedSymptoms, 180), impact: Object.prototype.hasOwnProperty.call(symptomImpactLabels, values.impact) ? values.impact : '', interventions: compact(values.interventions, 180), triggers: compact(values.triggers, 240), context: compact(values.context, 240), notes: compact(values.notes, 500), createdAt: existing?.createdAt || Date.now(), updatedAt: Date.now(), icon: '≈' };
      entry.description = symptomLogDescription(entry);
      if (existingIndex >= 0) state.timeline[existingIndex] = entry;
      else state.timeline.unshift(entry);
      clearMedicationSafetyResults();
      destinationView = 'symptoms';
      const newPattern = getSymptomPatternInsights(state.timeline).find(insight => insight.count > (beforePatternCounts.get(insight.key) || 0));
      postSaveToast = newPattern
        ? `Pattern hint: ${newPattern.family.label} is noted near ${newPattern.context.label} in ${newPattern.count} entries. This is a correlation to review, not a cause.`
        : (existing ? 'Symptom entry updated.' : 'Symptom added to your private diary.');
    } else if (form.dataset.modalForm === 'measurement') {
      const editingId = String(form.dataset.editMeasurementId || '');
      const existingIndex = editingId ? state.measurements.findIndex(item => String(item?.id ?? '') === editingId) : -1;
      if (editingId && existingIndex < 0) { showToast('This measurement is no longer in your history. Reopen the reading you want to edit.'); return; }
      const existing = existingIndex >= 0 ? state.measurements[existingIndex] : null;
      const type = String(values.type || existing?.type || '').trim();
      const value = String(values.value || '').trim();
      const date = String(values.date || '');
      if (!type || !value || briefDate(date) !== date) {
        showToast('Add a measurement, value and valid date before saving.');
        (!type ? form.elements.type : !value ? form.elements.value : form.elements.date)?.focus();
        return;
      }
      const measurement = { ...(existing || {}), id: existing ? existing.id : createMeasurementId(), type, value, date, note: String(values.note ?? '').trim() };
      if (existing) {
        state.measurements[existingIndex] = measurement;
        const linkedEventIndex = state.timeline.findIndex(item => item?.type === 'result' && String(item.measurementId ?? '') === String(measurement.id));
        if (linkedEventIndex >= 0) {
          const linkedEvent = state.timeline[linkedEventIndex];
          state.timeline[linkedEventIndex] = { ...linkedEvent, date, title: measurementTypeLabel(measurement) + ' logged', description: value };
        }
      } else {
        state.measurements.unshift(measurement);
        state.timeline.unshift({ id: createMeasurementTimelineId(measurement.id), type: 'result', measurementId: measurement.id, date, title: measurementTypeLabel(measurement) + ' logged', description: value, icon: '⌁' });
      }
      renderMeasurement(type);
      showToast(existing ? 'Measurement updated.' : 'Measurement added to your trends.');
    } else if (form.dataset.modalForm === 'health') {
      const oldProfile = state.profile;
      const selected = window.DoctorAITermProfile?.collect();
      if (window.DoctorAITermProfile && !selected) return;
      const compatibility = selected
        ? window.DoctorAITerminology.compatibilityFields(selected.conditions, selected.allergies)
        : { conditions: values.conditions || '', allergies: values.allergies || '' };
      state.profile = { ...oldProfile, name: values.name || '', bloodType: values.bloodType || '', ...compatibility, notes: values.notes || '' };
      if (selected) { state.profile.conditionEntries = selected.conditions; state.profile.allergyEntries = selected.allergies; }
      state.memoryDetails = [state.profile.conditions, state.profile.allergies, state.profile.bloodType].filter(Boolean);
      clearMedicationSafetyResults();
      showToast('Health profile updated.');
    } else if (form.dataset.modalForm === 'timeline') {
      if (!['medication', 'appointment', 'result'].includes(values.type)) { showToast('Choose a valid timeline entry type.'); form.elements.type?.focus(); return; }
      state.timeline.unshift({ id: `timeline-${Date.now()}`, source: 'user', type: values.type, date: values.date, title: String(values.title || '').trim().slice(0, 100), description: String(values.description || 'Added by you').trim().slice(0, 500), icon: values.type === 'appointment' ? '◷' : values.type === 'medication' ? '▣' : '⌁' });
      showToast('Timeline entry added.');
    }
    saveState();
    renderAll();
    closeModal();
    if (destinationView) showView(destinationView, true, false);
    if (focusMedicationSafetyPanel) document.querySelector('.clash-panel')?.scrollIntoView({ block: 'nearest' });
    if (postSaveToast) showToast(postSaveToast);
  }

  function renderLocalMedicationDatabaseResult(container, result) {
    container.replaceChildren();
    const alerts = [...(Array.isArray(result.alerts) ? result.alerts : [])];
    const summary = document.createElement('p');
    const hasWarnings = window.DoctorAIMedicationCheck.issues(result).some(alert => alert.severity !== 'unknown');
    const hasUnassessedPairs = alerts.some(alert => alert.type === 'interaction-coverage');
    const pairwiseRuleCount = Number.isSafeInteger(result.coverage?.interactionRuleCount) ? result.coverage.interactionRuleCount : 0;
    const combinationRuleCount = Number.isSafeInteger(result.coverage?.combinationRuleCount) ? result.coverage.combinationRuleCount : 0;
    const incomplete = result.status === 'unknown' || result.coverage?.completeForRequest === false || hasUnassessedPairs;
    summary.className = 'medication-db-summary ' + (hasWarnings ? 'is-warning' : 'is-incomplete');
    if (hasWarnings) summary.textContent = 'A medicine warning was found. Review the alert below with a pharmacist or prescriber.';
    else if (hasUnassessedPairs) summary.textContent = 'At least one medicine pair was not checked by the available rules. No alert does not mean safe; ask a pharmacist or prescriber to review your full list.';
    else summary.textContent = 'Very limited check: ' + pairwiseRuleCount + ' pairwise and ' + combinationRuleCount + ' multi-medicine rules are retained. Other medicine risks are unassessed. No alert does not mean safe; ask a pharmacist or prescriber to review your full medicine list.';
    container.append(summary);
    const visibleAlerts = alerts.filter(alert => alert.type !== 'coverage');
    const rank = alert => ['high', 'critical'].includes(alert.severity) ? 0 : alert.severity === 'moderate' ? 1 : 2;
    visibleAlerts.sort((left, right) => rank(left) - rank(right)).forEach(alert => {
      const article = document.createElement('article');
      const warning = ['high', 'critical'].includes(alert.severity);
      const caution = alert.severity === 'moderate';
      article.className = 'safety-result-alert ' + (warning ? 'is-warning' : caution ? 'is-caution' : 'is-unknown');
      article.setAttribute('data-severity', String(alert.severity || 'unknown'));
      article.setAttribute('role', warning || caution ? 'alert' : 'status');
      article.setAttribute('aria-live', warning || caution ? 'assertive' : 'polite');
      const heading = document.createElement('h3');
      heading.textContent = alert.type === 'interaction' ? 'Possible medicine interaction' : alert.type === 'interaction-coverage' ? 'Pair not checked' : String(alert.title || 'Medicine check notice');
      const icon = document.createElement('span');
      icon.className = 'medication-warning-icon';
      icon.innerHTML = iconMarkup(warning || caution ? 'alert' : 'info');
      icon.setAttribute('aria-hidden', 'true');
      heading.prepend(icon);
      const copy = document.createElement('p');
      if (alert.type === 'interaction-coverage') {
        const pair = String(alert.message || '').split(' has no matching pairwise rule')[0];
        copy.textContent = pair && pair !== alert.message
          ? pair + ' was not assessed by this limited check. No alert does not mean safe; ask a pharmacist or prescriber to review.'
          : 'This medicine pair was not assessed by the available rules. No alert does not mean safe; ask a pharmacist or prescriber to review.';
      } else copy.textContent = String(alert.message || 'Review this result with a pharmacist or prescriber.');
      article.append(heading, copy);
      if (alert.type === 'interaction') {
        const nextStep = document.createElement('p');
        nextStep.textContent = 'A possible interaction has been flagged. Ask your pharmacist or doctor to confirm. This is information, not a diagnosis; do not change treatment based on this notice.';
        article.append(nextStep);
      }
      if (alert.source?.publisher) {
        const source = document.createElement('small');
        source.textContent = 'Source: ' + String(alert.source.publisher) + (alert.source.title ? ' · ' + String(alert.source.title) : '') + (alert.recordVersion ? ' · rule record v' + String(alert.recordVersion) : '') + (alert.source.checkedOn ? ' · source checked ' + String(alert.source.checkedOn) : '');
        article.append(source);
      }
      if (alert.evidenceSummary) {
        const evidence = document.createElement('small');
        evidence.className = 'medication-rule-evidence';
        evidence.textContent = 'Evidence summary: ' + String(alert.evidenceSummary);
        article.append(evidence);
      }
      if (alert.source?.currentnessNote) {
        const currentness = document.createElement('small');
        currentness.className = 'medication-rule-currentness';
        currentness.textContent = 'Source limitation: ' + String(alert.source.currentnessNote);
        article.append(currentness);
      }
      if (typeof alert.source?.url === 'string') {
        try {
          const sourceUrl = new URL(alert.source.url);
          const reviewedEvidenceUrls = new Set([
            'https://jamanetwork.com/journals/jamanetworkopen/fullarticle/2816687',
            'https://pmc.ncbi.nlm.nih.gov/articles/PMC10455514/',
            'https://link.springer.com/article/10.1186/s40780-026-00560-8'
          ]);
          const approvedHost = sourceUrl.protocol === 'https:' && (sourceUrl.hostname === 'medsafe.govt.nz' || sourceUrl.hostname.endsWith('.medsafe.govt.nz') || sourceUrl.hostname === 'accessdata.fda.gov' || sourceUrl.hostname.endsWith('.fda.gov') || reviewedEvidenceUrls.has(sourceUrl.href));
          if (approvedHost) {
            const link = document.createElement('a');
            link.href = sourceUrl.href;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.textContent = 'Open source record';
            article.append(link);
          }
        } catch { /* Ignore an invalid source URL in local rule metadata. */ }
      }
      container.append(article);
    });

    const coverage = document.createElement('small');
    coverage.textContent = 'DoctorAI local database ' + (result.datasetVersion || 'version unavailable') + ' · ruleset ' + (result.ruleset?.version || 'version unavailable') + ' · ingredient match for ' + (result.coverage?.resolved ?? 0) + ' of ' + (result.coverage?.requested ?? result.resolved?.length ?? 0) + ' medicines · ' + (result.coverage?.unmatched ?? 0) + ' unmatched · ' + (result.coverage?.ambiguous ?? 0) + ' ambiguous/incomplete · ' + (result.coverage?.mismatched ?? 0) + ' name/label mismatches · ' + (result.coverage?.confirmedLabels ?? 0) + ' ingredient lists checked by you against the package (not clinically validated) · ' + (result.coverage?.strengthUnverified ?? 0) + ' strengths/doses unverified';
    container.append(coverage);
    if (result.catalogue) {
      const catalogue = document.createElement('p');
      catalogue.textContent = (result.catalogue.productFormulations || 0) + ' NZ product/formulation records · ' + (result.catalogue.brandNames || 0) + ' brand names · ' + (result.coverage?.interactionRuleCount || 0) + ' curated pairwise rules + ' + (result.coverage?.combinationRuleCount || 0) + ' multi-medicine rules. ' + String(result.catalogue.attribution || '') + ' ' + String(result.catalogue.disclaimer || '');
      const source = document.createElement('a');
      source.href = 'https://schedule.pharmac.govt.nz/pub/';
      source.textContent = 'Pharmac source files (CC BY 4.0)';
      catalogue.append(document.createTextNode(' '), source);
      container.append(catalogue);
    }
    const savedMedications = currentMedicationRecords();
    (Array.isArray(result.resolved) ? result.resolved : []).forEach((item, index) => {
      const line = document.createElement('p');
      const names = (Array.isArray(item.ingredients) ? item.ingredients : []).map(ingredient => ingredient.name).filter(Boolean);
      let matchText = 'not matched; clashes are unknown' + (item.reason ? ' (' + item.reason + ')' : '');
      if (item.status === 'resolved' && names.length) {
        matchText = item.basis === 'confirmed_label_only'
          ? 'ingredient text you checked against the package: ' + names.join(', ') + '; medicine name remains unverified; text matching only'
          : item.labelIngredientsConfirmed === true
            ? 'name mapping agrees with the ingredient text you checked against the package: ' + names.join(', ') + ' (text matching only)'
            : 'name terminology match: ' + names.join(', ') + '; active ingredients were not checked by you against the package';
      }
      if (item.strength?.status === 'unverified') matchText += '; strength/dose unverified — no dose check was performed';
      else if (item.strength?.status === 'listed_match') matchText += '; the numeric strength appears in the catalogue, but this is not a dose or treatment check';
      line.textContent = String(item.name || 'Saved medicine') + ': ' + matchText;
      container.append(line);
      const saved = savedMedications[index];
      const product = saved?.catalogueMatch;
      if (!product || product.productName !== item.name) return;
      const note = document.createElement('p');
      note.className = 'medication-db-incomplete-note medication-catalogue-confirmation-note';
      const sourceNames = (Array.isArray(product.ingredients) ? product.ingredients : []).map(ingredient => ingredient?.name).filter(Boolean);
      if (item.matchState === 'name_label_mismatch' || item.basis === 'name_label_disagreement') {
        note.textContent = (item.reason || 'The name and confirmed label ingredient list disagree.') + ' The saved catalogue row does not override that mismatch; no ingredient-based check ran for this medicine.';
      } else if (item.labelIngredientsConfirmed === true) {
        note.textContent = 'You confirmed the ingredient text against the package. ' + (product.ingredientsComplete === true ? 'The selected Pharmac mapping agrees with that text; wording agreement is not clinical validation.' : 'The Pharmac mapping remains incomplete, so the label confirmation does not make the catalogue mapping complete.');
      } else if (product.ingredientsComplete === true) {
        note.textContent = 'Selected Pharmac mapping' + (sourceNames.length ? ': ' + sourceNames.join(', ') : '') + '. It has not been checked against your package. We did not send this product or its ingredient list; any name match above is separate from label confirmation.';
      } else {
        note.textContent = 'The Pharmac mapping is incomplete' + (sourceNames.length ? '; known ingredients: ' + sourceNames.join(', ') : '; no ingredients mapped') + '. This is not a full list. We did not send this product or its ingredient list; any name match above is separate from label confirmation.';
      }
      container.append(note);
    });
    const disclaimer = document.createElement('p');
    disclaimer.className = 'medication-db-incomplete-note';
    disclaimer.textContent = hasWarnings || incomplete
      ? 'Coverage remains limited: other interactions and strength, dose, route, timing or treatment suitability are not assessed. Review your complete medicine list with a pharmacist or prescriber.'
      : 'No interaction alert found in the covered rules. This does not mean these medicines are safe together. Coverage remains limited; medicine decisions require a pharmacist or prescriber.';
    container.append(disclaimer);
  }

  function medicationCheckPayload() {
    return {
      medications: currentMedicationRecords().map(item => {
        const confirmed = item?.activeIngredientsManuallyConfirmed === true && Array.isArray(item.activeIngredients) && item.activeIngredients.length > 0;
        const dose = String(item?.dose || '').trim();
        return { name: String(item?.name || '').trim(), ...(isPlausibleProductStrength(dose) ? { dose } : {}), ...(confirmed ? { activeIngredients: item.activeIngredients.map(name => String(name).trim()).filter(Boolean), activeIngredientsConfirmed: true } : {}) };
      }),
      allergies: splitDetails(state.profile?.allergies || ''), conditions: splitDetails(state.profile?.conditions || '')
    };
  }

  function refreshMedicationCheckContext() {
    medicationContextPromise = medicationCheckController.update({
      loginId: medicationLoginId,
      owner: authUser ? String(authUser.sub || '') + ':' + String(authUser.email || '').toLowerCase() : '',
      profileIdentity: String(state.profile?.id || '') + ':' + String(state.profile?.name || ''),
      payload: medicationCheckPayload(), allowed: Boolean(authUser && medicationLoginId && accountSessionReady && entitlementReady && hasProAccess() && medicationAccountDataReady && Number.isFinite(entitlementExpiresAt) && entitlementExpiresAt * 1000 > Date.now()),
      rulesVersion: medicationRulesVersion, storageAllowed: localStorageAllowed
    });
    return medicationContextPromise;
  }

  function renderMedicationCheckState() {
    const view = medicationCheckController.snapshot();
    const panel = document.querySelector('.clash-panel');
    if (!panel) return;
    const output = panel.querySelector('[data-local-medication-db-result]');
    const consent = panel.querySelector('[data-local-medication-db-consent]');
    const button = panel.querySelector('[data-run-local-medication-safety-check]');
    const checked = panel.querySelector('[data-medication-check-time]');
    const summary = panel.querySelector('.clash-status');
    if (accountSessionVerification !== 'verified') {
      const checking = accountSessionVerification === 'pending';
      if (summary) summary.textContent = checking ? 'Checking sign-in. Medicine check results are hidden until access is confirmed.' : 'Sign-in could not be confirmed. Medicine check results are hidden.';
      if (consent) { consent.checked = false; consent.disabled = true; }
      if (button) { button.disabled = true; button.textContent = 'Check saved medicines'; }
      if (checked) checked.textContent = 'No current check available';
      if (output) {
        output.setAttribute('aria-busy', 'false');
        const notice = document.createElement('p'); notice.className = 'medication-db-summary is-incomplete';
        notice.textContent = checking ? 'Results are hidden while we confirm your sign-in.' : 'No current medication check is available.';
        output.replaceChildren(notice);
      }
      return;
    }
    if (consent) consent.disabled = false;
    if (summary) summary.textContent = view.status === 'complete' ? (window.DoctorAIMedicationCheck.issues(view.result).length ? 'Interaction or medicine warning found — review the result below.' : (view.result.coverage?.unknown || window.DoctorAIMedicationCheck.coverageNotices(view.result).length) ? 'Check incomplete — some medicines or pairs were not assessed. This is not a detected interaction.' : 'No interaction alert found within covered rules; this does not confirm safety.') : view.status === 'pending' ? (view.result ? 'Updating after login — previous result shown; no fresh result yet.' : 'Checking the current medicine list…') : view.status === 'unavailable' ? 'Check unavailable — no current assessment.' : 'Interaction check not run.';
    if (consent) consent.checked = view.consent;
    if (button) { button.disabled = view.status === 'pending'; button.textContent = view.status === 'pending' ? 'Checking…' : 'Check saved medicines'; }
    if (checked) checked.textContent = view.checkedAt ? (view.status === 'pending' ? 'Previous check · updating: ' : 'Last checked: ') + new Date(view.checkedAt).toLocaleString() + ' · limited rules ' + medicationRulesVersion : 'Last checked: no current check';
    if (!output) return;
    output.setAttribute('aria-busy', String(view.status === 'pending'));
    if ((view.status === 'complete' || view.status === 'pending') && view.result) {
      renderLocalMedicationDatabaseResult(output, view.result);
      if (view.status === 'pending') {
        const updating = document.createElement('p'); updating.className = 'medication-db-summary is-incomplete';
        updating.textContent = 'Updating after login. This is the previous result, not a fresh result. Wait for the new check and time.'; output.prepend(updating);
      }
      return;
    }
    output.replaceChildren();
    const notice = document.createElement('p'); notice.className = 'medication-db-summary is-incomplete';
    notice.textContent = view.status === 'pending' ? 'Checking the current saved list… No current result is available yet.'
      : view.status === 'unavailable' ? 'Check unavailable. ' + (view.error || 'No current result is available.')
      : view.error || 'Not checked. Consent and choose Check saved medicines. No interaction assessment is available.';
    output.append(notice);
  }

  async function runLocalMedicationSafetyCheck(button) {
    if (button.disabled) return;
    const panel = button.closest('.clash-panel');
    const output = panel?.querySelector('[data-local-medication-db-result]');
    const consent = panel?.querySelector('[data-local-medication-db-consent]');
    if (!output) return;
    if (!authUser) { output.textContent = 'Sign in to run this limited check.'; openGoogleSignIn(); return; }
    if (!hasProAccess()) { output.textContent = 'Medication database checks require DoctorAI Pro.'; return; }
    if (consent?.checked !== true) { output.textContent = 'Select consent before starting the limited check. No medicine terms were sent.'; consent?.focus(); return; }
    await medicationContextPromise;
    await medicationCheckController.setConsent(true);
    await medicationCheckController.run(true);
    document.querySelector('[data-local-medication-db-result]')?.scrollIntoView({ block: 'start' });
  }

  async function handleClick(event) {
    const scheduleControl = event.target.closest('[data-schedule-day], [data-schedule-month]');
    if (scheduleControl) {
      if (!medicationScheduleActionAllowed(scheduleControl)) { renderMedicationSchedule(); return; }
      const core = window.DoctorAIMedicationSchedule;
      if (scheduleControl.dataset.scheduleDay) medicationScheduleDay = scheduleControl.dataset.scheduleDay;
      else { const date = core.parseDay(medicationScheduleDay); date.setDate(1); date.setMonth(date.getMonth() + Number(scheduleControl.dataset.scheduleMonth)); if (date.getFullYear() < 1900 || date.getFullYear() > 2200) return; medicationScheduleDay = core.localDay(date); }
      renderMedicationSchedule();
      const focusSelector = scheduleControl.dataset.scheduleMonth ? '[data-schedule-month="' + scheduleControl.dataset.scheduleMonth + '"]' : '[data-schedule-day="' + medicationScheduleDay + '"]';
      document.querySelector(focusSelector)?.focus({ preventScroll: true });
      return;
    }

    if (event.target.closest('.skip-link')) {
      event.preventDefault();
      // The hash belongs to Hub routing; a skip must preserve the active page.
      focusCurrentViewHeading();
      document.activeElement.scrollIntoView({ block: 'start', behavior: 'auto' });
      return;
    }

    const suggestionAction = event.target.closest('[data-today-suggestion-use], [data-today-suggestion-dismiss]');
    if (suggestionAction) {
      if (!currentHealthOwnerReady() || suggestionAction.dataset.suggestionOwner !== String(healthOwnerRevision) || suggestionAction.dataset.suggestionSession !== String(accountSessionRevision)) {
        renderCompactToday(); return;
      }
      const suggestion = currentTodaySuggestion();
      if (!suggestion || suggestion.id !== suggestionAction.dataset.suggestionId) { renderCompactToday(); return; }
      if (suggestionAction.hasAttribute('data-today-suggestion-dismiss')) {
        todaySuggestionDismissal = { owner: healthOwnerRevision, day: briefLocalDate(new Date()), id: suggestion.id };
        renderCompactToday();
        $('[data-today-focus-open]')?.focus();
        return;
      }
      const form = $('[data-today-focus-form]'), input = $('#today-focus-input');
      if (!form || !input) return;
      input.value = suggestion.label;
      delete form.dataset.editingTaskId;
      form.dataset.sessionRevision = String(accountSessionRevision);
      form.dataset.healthOwnerRevision = String(healthOwnerRevision);
      const status = $('#today-focus-save-status');
      if (status) status.textContent = 'Review or edit this suggestion, then save only if it suits you.';
      form.hidden = false;
      input.focus();
      return;
    }
    const focusOpen = event.target.closest('[data-today-focus-open]');
    if (focusOpen) {
      const form = $('[data-today-focus-form]');
      const input = $('#today-focus-input');
      if (!form || !input || focusOpen.disabled || !currentHealthOwnerReady()) return;
      const focus = currentTodayFocus();
      input.value = focus?.label || '';
      if (focus) form.dataset.editingTaskId = String(focus.id || '');
      else delete form.dataset.editingTaskId;
      form.dataset.sessionRevision = String(accountSessionRevision);
      form.dataset.healthOwnerRevision = String(healthOwnerRevision);
      const status = $('#today-focus-save-status');
      if (status) status.textContent = '';
      form.hidden = false;
      input.focus();
      return;
    }
    if (event.target.closest('[data-today-focus-cancel]')) {
      const form = $('[data-today-focus-form]');
      if (form) { form.hidden = true; form.reset(); delete form.dataset.editingTaskId; delete form.dataset.sessionRevision; delete form.dataset.healthOwnerRevision; }
      $('[data-today-focus-open]')?.focus();
      return;
    }
    if (event.target.closest('[data-today-retry]')) {
      if (accountSessionVerification === 'failed') await loadAccountSession();
      else if (authUser && cloudSyncEnabled) await loadCloudState();
      return;
    }
    const suggestedQuestion = event.target.closest('[data-question-suggestion]');
    if (suggestedQuestion) {
      event.preventDefault();
      const input = $('#medicine-question');
      if (input) { input.value = suggestedQuestion.dataset.questionSuggestion || ''; input.focus(); }
      return;
    }
    const deleteDiaryQuestion = event.target.closest('[data-delete-diary-question]');
    if (deleteDiaryQuestion) {
      event.preventDefault();
      const entry = state.timeline.find(item => item.source === 'user-question' && item.id === deleteDiaryQuestion.dataset.deleteDiaryQuestion);
      if (entry && window.confirm('Delete this saved question from your diary?')) {
        state.timeline = state.timeline.filter(item => item !== entry);
        saveState(); renderCompactToday(); renderTimeline(); showToast('Question deleted from your diary.');
      }
      return;
    }
    if (event.target.closest('[data-refresh-alerts]')) { event.preventDefault(); renderHealthAlerts(); showToast('Local notices refreshed from your saved details.'); return; }
    if (event.target.closest('#profile-drawer [data-install-app]')) closeProfile(true);
    if (event.target.closest('[data-device-storage-allow]')) { event.preventDefault(); setDeviceStorage(true); return; }
    if (event.target.closest('[data-device-storage-session]')) { event.preventDefault(); setDeviceStorage(false); return; }
    const mobileMenu = event.target.closest('[data-mobile-menu]');
    if (mobileMenu) {
      event.preventDefault();
      const open = !document.body.classList.contains('mobile-category-open');
      setMobileMenuOpen(open);
      return;
    }
    const moreToggle = event.target.closest('[data-more-menu]');
    const moreMenu = document.querySelector('.category-more-menu');
    if (moreToggle) {
      event.preventDefault();
      const opening = moreMenu.hidden;
      moreMenu.hidden = !opening;
      moreToggle.setAttribute('aria-expanded', String(opening));
      return;
    }
    if (!event.target.closest('.category-more') && moreMenu && !moreMenu.hidden) {
      moreMenu.hidden = true;
      document.querySelector('[data-more-menu]')?.setAttribute('aria-expanded', 'false');
    }
    if (document.body.classList.contains('mobile-category-open') && !event.target.closest('#category-bar')) setMobileMenuOpen(false);
    const todayViewTarget = event.target.closest('[data-today-view]');
    if (todayViewTarget) {
      event.preventDefault();
      closeModal();
      showView(todayViewTarget.dataset.todayView, true, true);
      return;
    }
    if (event.target.closest('[data-open-health-memory]')) {
      event.preventDefault();
      setMobileMenuOpen(false);
      closeProfile();
      showView('profile', true, true);
      const memoryDetails = $('#health-memory-details');
      if (memoryDetails) {
        memoryDetails.open = true;
        requestAnimationFrame(() => {
          memoryDetails.querySelector('summary')?.focus({ preventScroll: true });
          memoryDetails.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
        });
      }
      return;
    }
    const todaySection = event.target.closest('[data-today-section-target]');
    if (todaySection) { selectTodaySection(todaySection.dataset.todaySectionTarget); return; }
    const nestedTarget = event.target.closest('[data-hub-panel-target]');
    if (nestedTarget) { event.preventDefault(); showView(nestedTarget.closest('[data-view-panel]')?.dataset.viewPanel || currentView, true, true, nestedTarget.dataset.hubPanelTarget); return; }
    const viewTarget = event.target.closest('[data-view]');
    if (viewTarget) {
      event.preventDefault();
      setMobileMenuOpen(false);
      const categoryMore = viewTarget.closest('.category-more');
      if (categoryMore) {
        categoryMore.querySelector('.category-more-menu').hidden = true;
        categoryMore.querySelector('[data-more-menu]').setAttribute('aria-expanded', 'false');
      }
      closeProfile();
      showView(viewTarget.dataset.view, true, true);
      if (viewTarget.dataset.chatPrompt) fillChat(viewTarget.dataset.chatPrompt);
      return;
    }
    if (event.target.closest('[data-open-today-plan]')) { event.preventDefault(); openTodayPlan(); return; }
    if (event.target.closest('[data-open-personal-overview]')) { event.preventDefault(); if (currentHealthOwnerReady()) openPersonalOverview(); return; }
    const openChat = event.target.closest('[data-open-chat]');
    if (openChat) { event.preventDefault(); fillChat(openChat.dataset.chatPrompt || ''); return; }
    if (event.target.closest('[data-open-document-capture]')) { event.preventDefault(); await openDocumentCapture(); return; }
    const documentCaptureControl = event.target.closest('[data-document-capture-choose]');
    if (documentCaptureControl) { event.preventDefault(); chooseDocumentCapture(documentCaptureControl); return; }
    if (event.target.closest('[data-open-medication-scanner]')) { event.preventDefault(); setMobileMenuOpen(false); showView('scan'); await openMedicationScanner(); return; }
    if (event.target.closest('[data-close-medication-scanner]')) { event.preventDefault(); closeMedicationScanner(); return; }
    if (event.target.closest('[data-medication-capture]')) { event.preventDefault(); await medicationPhotoCaptured(); return; }
    if (event.target.closest('[data-medication-photo]')) {
      event.preventDefault();
      if (els.medicationImageConsent?.checked !== true) {
        medicationScannerStatus('Check the consent box before choosing a label image. No image has been sent.', 'error');
        els.medicationImageConsent?.focus();
        return;
      }
      closeMedicationScanner();
      document.getElementById('medication-scan')?.click();
      return;
    }
    const localSafetyCheck = event.target.closest('[data-run-local-medication-safety-check]');
    if (localSafetyCheck) { event.preventDefault(); await runLocalMedicationSafetyCheck(localSafetyCheck); return; }
    if (event.target.closest('[data-medication-manual]')) { event.preventDefault(); closeMedicationScanner(); openMedicationModal(); return; }
    const fileAction = event.target.closest('[data-file-action]');
    if (fileAction) {
      event.preventDefault();
      await openDocumentFilePicker(fileAction.dataset.fileAction);
      return;
    }
    const shareTarget = event.target.closest('[data-share-document]');
    if (shareTarget) {
      event.preventDefault();
      if (!hasProAccess()) { window.location.href = '/subscription#plans'; return; }
      showToast('Secure sharing will ask for a recipient and permission before sending.');
      return;
    }
    const chatAction = event.target.closest('[data-chat-action]');
    if (chatAction) {
      event.preventDefault();
      if (chatAction.dataset.chatAction === 'copy') { copyChatAnswer(chatAction); return; }
      if (chatAction.dataset.chatAction === 'signin') {
        openGoogleSignIn();
        return;
      }
      if (chatAction.dataset.chatAction === 'retry') {
        const message = chatAction.closest('.chat-message');
        const retryText = message?.dataset.retryText || '';
        if (message && retryText) { message.remove(); sendChat(retryText, { retry: true }); }
        return;
      }
    }
    const promptTarget = event.target.closest('[data-chat-prompt]');
    if (promptTarget) { event.preventDefault(); fillChat(promptTarget.dataset.chatPrompt); return; }
    if (event.target.closest('[data-google-signout]')) { event.preventDefault(); signOut(); return; }
    if (event.target.closest('[data-google-signin]')) { event.preventDefault(); accountSessionVerification === 'verified' && authUser ? openProfile() : openGoogleSignIn(); return; }
    if (event.target.closest('[data-google-start]')) { event.preventDefault(); configureGoogleSignIn(); return; }
    const summaryOpener = event.target.closest('[data-open-summary]');
    if (summaryOpener) { event.preventDefault(); preparationReturnFocus = !summaryOpener.closest('#view-visit-prep'); setMobileMenuOpen(false); showView('visit-prep'); openCareSummary(); return; }
    const requestOpener = event.target.closest('[data-open-appointment-request]');
    if (requestOpener) { event.preventDefault(); preparationReturnFocus = !requestOpener.closest('#view-visit-prep'); setMobileMenuOpen(false); showView('visit-prep'); openAppointmentRequest(); return; }
    if (event.target.closest('[data-edit-appointment-request]') && appointmentRequestDraft?.form) {
      event.preventDefault();
      setModal('Prepare an appointment request', 'Draft only', '');
      els.modalBody.append(appointmentRequestDraft.form);
      appointmentRequestDraft.form.querySelector?.('[name="reason"]')?.focus();
      return;
    }
    if (event.target.closest('[data-copy-appointment-request]')) {
      event.preventDefault();
      const text = appointmentRequestDraft?.text;
      if (!text) return;
      if (!navigator.clipboard?.writeText) { showToast('Copy is unavailable here. Select the text in this draft to copy it yourself.'); return; }
      navigator.clipboard.writeText(text).then(() => showToast('Request draft copied. Contact the clinic yourself to ask for an appointment.')).catch(() => showToast('Copy was blocked. Select the text in this draft to copy it yourself.'));
      return;
    }
    if (event.target.closest('[data-edit-care-summary]') && careSummaryDraft?.form) {
      event.preventDefault();
      setModal('Prepare for my appointment', 'Build your visit brief', '');
      els.modalBody.append(careSummaryDraft.form);
      careSummaryDraft.form.querySelector?.('[name="focus"]')?.focus();
      return;
    }
    if (event.target.closest('[data-print-care-summary]')) { event.preventDefault(); printCareSummary(); return; }
    if (event.target.closest('[data-copy-care-summary]')) {
      event.preventDefault();
      const text = $('#care-summary-reviewed')?.innerText;
      if (!text) return;
      if (!navigator.clipboard?.writeText) { showToast('Copy is unavailable here. Use Print / save as PDF instead.'); return; }
      navigator.clipboard.writeText(text).then(() => showToast('Visit brief copied. Paste it only where you intend to share it.')).catch(() => showToast('Copy was blocked. Use Print / save as PDF instead.'));
      return;
    }
    if (event.target.closest('[data-open-profile]')) { event.preventDefault(); openProfile(); return; }
    if (event.target.closest('[data-close-profile]')) { event.preventDefault(); closeProfile(true); return; }
    if (event.target.closest('[data-profile-edit-shortcuts]')) {
      event.preventDefault();
      profileShortcutEditing = !profileShortcutEditing;
      renderProfileShortcuts();
      return;
    }
    const removeProfileShortcut = event.target.closest('[data-profile-shortcut-remove]');
    if (removeProfileShortcut) {
      event.preventDefault();
      const id = String(removeProfileShortcut.dataset.profileShortcutRemove || '').trim();
      const item = profileShortcutDefinition(id);
      if (!item) return;
      profileShortcuts = profileShortcuts.filter(shortcut => shortcut !== id);
      persistProfileShortcuts();
      renderProfileShortcuts();
      showToast(`${item.label} removed from your shortcuts.`);
      return;
    }
    if (event.target.closest('[data-profile-add-shortcut]')) { event.preventDefault(); openProfileShortcutPicker(); return; }
    const profileShortcutChoice = event.target.closest('[data-profile-shortcut-choice]');
    if (profileShortcutChoice) {
      event.preventDefault();
      const id = String(profileShortcutChoice.dataset.profileShortcutChoice || '').trim();
      const item = profileShortcutDefinition(id);
      if (!item || profileShortcuts.includes(id)) return;
      profileShortcuts = [...profileShortcuts, id];
      persistProfileShortcuts();
      closeModal();
      renderProfileShortcuts();
      showToast(`${item.label} added to your shortcuts.`);
      return;
    }
    const profileShortcut = event.target.closest('[data-profile-shortcut]');
    if (profileShortcut) { event.preventDefault(); activateProfileShortcut(profileShortcut.dataset.profileShortcut); return; }
    if (event.target.closest('[data-close-google-signin]')) { closeGoogleSignIn(); return; }
    if (event.target.closest('[data-show-privacy]')) { event.preventDefault(); openPrivacy(); return; }
    if (event.target.closest('[data-export-health]')) { event.preventDefault(); exportHealthData(); return; }
    if (event.target.closest('[data-delete-health]')) { event.preventDefault(); deleteHealthData(); return; }
    if (event.target.closest('[data-close-privacy]')) { closePrivacy(); return; }
    if (event.target.closest('[data-close-modal]')) { closeModal(); return; }
    if (event.target.closest('[data-symptom-guidance]')) { event.preventDefault(); openSymptomGuidanceModal(); return; }
    const symptomPick = event.target.closest('[data-symptom-pick]');
    if (symptomPick) {
      event.preventDefault();
      const form = symptomPick.closest('form');
      const input = form?.elements?.name;
      if (input) { input.value = symptomPick.dataset.symptomPick || ''; input.dispatchEvent(new Event('input', { bubbles: true })); input.focus(); }
      return;
    }
    const symptomContextPick = event.target.closest('[data-symptom-context]');
    if (symptomContextPick) {
      event.preventDefault();
      const form = symptomContextPick.closest('form');
      const input = form?.elements?.triggers;
      const label = String(symptomContextPick.dataset.symptomContext || '').trim();
      if (input && label) {
        const current = String(input.value || '').trim();
        const alreadyAdded = current.toLocaleLowerCase().includes(label.toLocaleLowerCase());
        input.value = alreadyAdded ? current : current ? `${current}; ${label}` : label;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
      }
      return;
    }
    const modalTarget = event.target.closest('[data-modal]');
    if (modalTarget) {
      event.preventDefault();
      const modalType = modalTarget.dataset.modal;
      if (modalType === 'medication') openMedicationModal();
      if (modalType === 'appointment') openAppointmentModal();
      if (modalType === 'provider') openProviderModal();
      if (modalType === 'symptom') openSymptomModal();
      if (modalType === 'measurement') openMeasurementModal();
      if (modalType === 'health') {
        openHealthModal();
        const field = modalTarget.dataset.healthFocus === 'condition' ? '#term-condition-search' : modalTarget.dataset.healthFocus === 'allergy' ? '#term-substance-search' : '';
        if (field) $(field, els.modalBody)?.focus();
      }
      if (modalType === 'timeline') openTimelineModal();
      return;
    }
    const editMeasurement = event.target.closest('[data-edit-measurement]');
    if (editMeasurement) {
      event.preventDefault();
      const id = String(editMeasurement.dataset.editMeasurement || '');
      const measurement = state.measurements.find(item => String(item?.id ?? '') === id);
      if (measurement) openMeasurementEditor(measurement);
      else showToast('This measurement is no longer in your history.');
      return;
    }
    const editAppointment = event.target.closest('[data-edit-appointment]');
    if (editAppointment) {
      event.preventDefault();
      const appointment = state.appointments.find(item => String(item.id) === editAppointment.dataset.editAppointment);
      if (appointment) openAppointmentModal(appointment);
      else showToast('This appointment is no longer in your list.');
      return;
    }
    const editProvider = event.target.closest('[data-edit-provider]');
    if (editProvider) { event.preventDefault(); const provider = state.providers.find(item => item.id === editProvider.dataset.editProvider); if (provider) openProviderModal(provider); return; }
    const editSymptom = event.target.closest('[data-edit-symptom]');
    if (editSymptom) {
      event.preventDefault();
      const entry = state.timeline.find(item => String(item.id) === editSymptom.dataset.editSymptom && item.type === 'symptom');
      if (entry) openSymptomModal(entry);
      return;
    }
    const deleteSymptom = event.target.closest('[data-delete-symptom]');
    if (deleteSymptom) {
      event.preventDefault();
      const entry = state.timeline.find(item => String(item.id) === deleteSymptom.dataset.deleteSymptom && item.type === 'symptom');
      if (entry && window.confirm(`Delete the symptom entry “${symptomName(entry)}”?`)) {
        state.timeline = state.timeline.filter(item => String(item.id) !== String(entry.id));
        clearMedicationSafetyResults();
        saveState(); renderAll(); showToast('Symptom entry deleted.');
      }
      return;
    }
    const prepareSymptom = event.target.closest('[data-prepare-symptom]');
    if (prepareSymptom) {
      event.preventDefault();
      const entry = state.timeline.find(item => String(item.id) === prepareSymptom.dataset.prepareSymptom && item.type === 'symptom');
      if (entry) {
        const severity = symptomSeverity(entry.severity);
        const detail = [`Symptom: ${symptomName(entry)}`, severity === null ? '' : `Intensity: ${severity}/10`, `Date: ${formatDate(entry.date)}`, entry.time ? `Time: ${formatTime(entry.time)}` : '', entry.duration ? `Duration: ${entry.duration}` : '', entry.location ? `Location: ${entry.location}` : '', entry.frequency ? `Pattern: ${entry.frequency}` : '', entry.quality ? `How it felt: ${entry.quality}` : '', entry.associatedSymptoms ? `Other symptoms: ${entry.associatedSymptoms}` : '', entry.impact && symptomImpactLabels[entry.impact] ? `Impact: ${symptomImpactLabels[entry.impact]}` : '', entry.interventions ? `What I tried: ${entry.interventions}` : '', entry.triggers ? `Possible triggers: ${entry.triggers}` : '', entry.context ? `Context: ${entry.context}` : '', entry.notes ? `Notes: ${entry.notes}` : ''].filter(Boolean).join('. ');
        fillChat(`Help me turn this symptom diary entry into a concise note and questions for a qualified healthcare professional. ${detail}. Do not diagnose me, prescribe, or recommend changing treatment.`);
      }
      return;
    }
    const prepareTarget = event.target.closest('[data-prepare-appointment]');
    if (prepareTarget) {
      event.preventDefault();
      const appointment = state.appointments.find(item => String(item.id) === prepareTarget.dataset.prepareAppointment);
      if (appointment) prepareAppointment(appointment);
      else showToast('This appointment is no longer in your list.');
      return;
    }
    const reactionMedication = event.target.closest('[data-record-medication-reaction]');
    if (reactionMedication) {
      event.preventDefault();
      const medication = currentMedicationRecords().find(item => String(item.id) === reactionMedication.dataset.recordMedicationReaction);
      if (medication) openMedicationReactionModal(medication);
      else showToast('This medicine is no longer current. Review your list.');
      return;
    }
    const editMedication = event.target.closest('[data-edit-medication]');
    if (editMedication) {
      event.preventDefault();
      const medication = state.medications.find(item => String(item.id) === editMedication.dataset.editMedication);
      if (medication) openMedicationModal({ ...medication, __editId: String(medication.id) });
      return;
    }
    const deleteMedication = event.target.closest('[data-delete-medication]');
    if (deleteMedication) {
      event.preventDefault();
      const medication = state.medications.find(item => String(item.id) === String(deleteMedication.dataset.deleteMedication));
      if (medication && window.confirm(`Delete ${medication.name} ${medication.dose || ''} from your current medicine list? Automatically saved changes for this entry will be deleted too. Notes you added to History will remain.`)) {
        state.medications = state.medications.filter(item => String(item.id) !== String(medication.id));
        state.timeline = state.timeline.filter(item => !(item.type === 'medication' && item.source === 'medication-list-change' && String(item.medicationId ?? '') === String(medication.id)));
        clearMedicationSafetyResults();
        saveState(); renderAll(); showToast('Medicine removed from your current list. Your own history notes remain.');
        const nextAction = document.querySelector('.view.active [data-edit-medication], .view.active [data-modal="medication"]');
        if (nextAction) nextAction.focus({ preventScroll: true });
        else focusCurrentViewHeading();
      }
      return;
    }
    const deleteMedicationHistory = event.target.closest('[data-delete-medication-history]');
    if (deleteMedicationHistory) {
      event.preventDefault();
      const index = Number(deleteMedicationHistory.dataset.deleteMedicationHistory);
      const entry = Number.isSafeInteger(index) && index >= 0 ? state.timeline[index] : null;
      if (entry?.type === 'medication' && window.confirm(`Delete the history entry "${entry.title}"? This does not change your current medicine list.`)) {
        state.timeline.splice(index, 1);
        saveState(); renderAll(); showToast('Medicine history entry deleted.');
      }
      return;
    }
    const deleteMeasurement = event.target.closest('[data-delete-measurement]');
    if (deleteMeasurement) {
      event.preventDefault();
      const id = String(deleteMeasurement.dataset.deleteMeasurement || '');
      const measurement = state.measurements.find(item => String(item?.id ?? '') === id);
      if (!measurement) { showToast('This measurement is no longer in your history.'); return; }
      const summary = [measurementTypeLabel(measurement), measurement.value, measurement.date].filter(Boolean).join(' · ');
      if (!window.confirm('Delete the saved measurement "' + summary + '"? This cannot be undone.')) return;
      state.measurements = state.measurements.filter(item => String(item?.id ?? '') !== id);
      state.timeline = state.timeline.filter(item => !(item?.type === 'result' && String(item.measurementId ?? '') === id));
      saveState(); renderAll(); showToast('Measurement removed from your history.');
      return;
    }
    const deleteAppointment = event.target.closest('[data-delete-appointment]');
    if (deleteAppointment) {
      event.preventDefault();
      const appointment = state.appointments.find(item => String(item.id) === deleteAppointment.dataset.deleteAppointment);
      if (appointment && window.confirm(`Delete the appointment “${appointment.title}”?`)) {
        state.appointments = state.appointments.filter(item => item.id !== appointment.id);
        state.timeline = state.timeline.filter(item => !(item.type === 'appointment' && String(item.appointmentId ?? '') === String(appointment.id)));
        saveState(); renderAll(); showToast('Appointment removed from your appointments.');
      }
      return;
    }
    if (event.target.closest('[data-add-menu]')) { event.preventDefault(); setMobileMenuOpen(false); closeProfile(); showView('add', true, true); return; }
    if (event.target.closest('[data-api-permissions]')) { event.preventDefault(); openApiPermissions(); return; }
    const medToggle = event.target.closest('[data-med-toggle]');
    if (medToggle) {
      const medication = state.medications.find(item => item.id === medToggle.dataset.medToggle);
      if (medication) { medication.status = medication.status === 'taken' ? 'due' : 'taken'; saveState(); renderTodayMedications(); renderMedicationLibrary(); showToast(medication.status === 'taken' ? `${medication.name} marked as taken.` : `${medication.name} returned to due.`); }
      return;
    }
    const medMissed = event.target.closest('[data-med-missed]');
    if (medMissed) {
      const medication = state.medications.find(item => item.id === medMissed.dataset.medMissed);
      if (medication) { medication.status = 'missed'; saveState(); renderTodayMedications(); renderMedicationLibrary(); showToast(`${medication.name} marked as missed. Consider contacting a pharmacist if you are unsure what to do next.`); }
      return;
    }
    const taskToggle = event.target.closest('[data-task-toggle]');
    if (taskToggle) { const task = state.tasks.find(item => item.id === taskToggle.dataset.taskToggle); if (task) { task.done = !task.done; saveState(); renderTasks(); renderCompactToday(); showToast(task.done ? 'Task complete.' : 'Task returned to today.'); } return; }
    const timelineFilterTarget = event.target.closest('[data-timeline-filter]');
    if (timelineFilterTarget) { timelineFilter = timelineFilterTarget.dataset.timelineFilter; $$('[data-timeline-filter]').forEach(button => button.classList.toggle('active', button === timelineFilterTarget)); renderTimeline(); return; }
    const symptomModeTarget = event.target.closest('[data-symptom-mode]');
    if (symptomModeTarget) {
      event.preventDefault();
      symptomMode = ['entries', 'triggers'].includes(symptomModeTarget.dataset.symptomMode) ? symptomModeTarget.dataset.symptomMode : 'entries';
      renderSymptoms();
      return;
    }
    const documentFilterTarget = event.target.closest('[data-document-filter]');
    if (documentFilterTarget) { documentFilter = documentFilterTarget.dataset.documentFilter; $$('[data-document-filter]').forEach(button => button.classList.toggle('active', button === documentFilterTarget)); renderDocuments(); return; }
    const trendTarget = event.target.closest('[data-range]');
    if (trendTarget) { renderMeasurement(trendTarget.dataset.range); return; }
    const resultExplain = event.target.closest('[data-explain-result]');
    if (resultExplain) { fillChat(`Please explain the medical terminology in “${resultExplain.dataset.explainResult}” in easy-to-understand language, and suggest questions I could ask my clinician. Do not diagnose me.`); return; }
    const documentExplain = event.target.closest('[data-explain-document]');
    if (documentExplain) { fillChat(`Help me organise and explain the health document “${documentExplain.dataset.explainDocument}” in plain language. Remind me that a clinician should interpret it in context.`); return; }
    const documentView = event.target.closest('[data-document-view]');
    if (documentView) {
      event.preventDefault();
      const id = documentView.dataset.documentView;
      const document = state.documents.find(item => item.id === id);
      if (!document) { showToast('This document is not available in your private library.'); return; }
      window.open(`/api/documents?id=${encodeURIComponent(id)}`, '_blank', 'noopener');
      return;
    }
    const documentDownload = event.target.closest('[data-document-download]');
    if (documentDownload) {
      event.preventDefault();
      const id = documentDownload.dataset.documentDownload;
      window.location.href = `/api/documents?id=${encodeURIComponent(id)}&download=1`;
      return;
    }
    const documentDelete = event.target.closest('[data-delete-document]');
    if (documentDelete) { event.preventDefault(); deleteDocument(documentDelete.dataset.deleteDocument); return; }
    const documentShare = event.target.closest('[data-share-document]');
    if (documentShare) {
      event.preventDefault();
      showToast('Sharing stays off by default. Download the document yourself or wait for an explicitly approved sharing flow.');
      return;
    }
    if (event.target.closest('[data-clear-chat]')) { clearChat(); return; }
    if (event.target.closest('[data-api-ack]')) { closeModal(); showToast('AI integrations remain off until you explicitly authorise one.'); return; }
  }

  function setupQuickAccessOrbit() {
    const orbit = document.getElementById('quick-access-orbit');
    const dropZone = document.getElementById('quick-access-drop-zone');
    const dropLabel = document.getElementById('orbit-drop-label');
    const instruction = document.getElementById('orbit-instruction');
    if (!orbit || !dropZone) return;

    const actions = Array.from(orbit.querySelectorAll('[data-orbit-action]'));
    const staticGrid = getComputedStyle(orbit).display === 'grid' || getComputedStyle(dropZone).display === 'none';
    if (staticGrid) {
      actions.forEach(action => action.removeAttribute('aria-grabbed'));
      if (instruction) instruction.setAttribute('aria-label', 'Choose a shortcut');
      return;
    }
    const supportsTouchDrag = window.matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
    if (!supportsTouchDrag && instruction) instruction.setAttribute('aria-label', 'Click any shortcut');

    actions.forEach(action => action.setAttribute('aria-grabbed', 'false'));

    let orbitRotation = 0;
    const orbitAngles = actions.map((_, index) => -Math.PI / 2 + (Math.PI * 2 * index / actions.length));
    const layoutOrbit = (rotation = orbitRotation, animate = true) => {
      const compact = window.matchMedia('(max-width: 800px)').matches;
      const maxActionWidth = Math.max(...actions.map(action => action.offsetWidth), 0);
      const maxActionHeight = Math.max(...actions.map(action => action.offsetHeight), 0);
      const safeHorizontalRadius = (orbit.clientWidth / 2) - (maxActionWidth / 2) - (compact ? 10 : 12);
      const safeVerticalRadius = (orbit.clientHeight / 2) - (maxActionHeight / 2) - (compact ? 10 : 12);
       const radiusX = Math.max(72, Math.min(compact ? 174 : 190, safeHorizontalRadius));
       const radiusY = Math.max(92, Math.min(compact ? 160 : 190, safeVerticalRadius));
      orbit.style.setProperty('--orb-rotation', `${rotation}rad`);
      actions.forEach((action, index) => {
        const angle = orbitAngles[index] + rotation;
        action.style.setProperty('--orbit-x', `${Math.cos(angle) * radiusX}px`);
        action.style.setProperty('--orbit-y', `${Math.sin(angle) * radiusY}px`);
        action.style.transitionDuration = animate ? '' : '0ms';
      });
      if (!animate) window.requestAnimationFrame(() => actions.forEach(action => { action.style.transitionDuration = ''; }));
    };
    layoutOrbit(0, false);
    const refreshOrbitLayout = () => layoutOrbit(orbitRotation, false);
    window.addEventListener('resize', refreshOrbitLayout, { passive: true });
    window.addEventListener('doctorai:view-shown', refreshOrbitLayout);
    if ('ResizeObserver' in window) {
      const orbitResizeObserver = new ResizeObserver(refreshOrbitLayout);
      orbitResizeObserver.observe(orbit);
    }
    if (document.fonts?.ready) document.fonts.ready.then(refreshOrbitLayout).catch(() => {});
    window.requestAnimationFrame(() => window.requestAnimationFrame(refreshOrbitLayout));

    const activate = action => {
      const targetView = action.dataset.view;
      if (targetView) {
        showView(targetView);
        return;
      }
      const href = action.getAttribute('href');
      if (href) window.location.href = href;
    };

    actions.forEach(action => {
      let startX = 0;
      let startY = 0;
      let moved = false;
      let activePointer = null;
      let suppressClick = false;
      let startRotation = 0;

      const reset = () => {
        action.classList.remove('is-dragging');
        action.setAttribute('aria-grabbed', 'false');
        action.style.setProperty('--drag-x', '0px');
        action.style.setProperty('--drag-y', '0px');
        orbitRotation = 0;
        layoutOrbit(orbitRotation);
        dropZone.classList.remove('is-drop-active');
        if (dropLabel) dropLabel.textContent = 'quick access';
        activePointer = null;
      };

      const isOverDropZone = event => {
        const rect = dropZone.getBoundingClientRect();
        const centreX = rect.left + rect.width / 2;
        const centreY = rect.top + rect.height / 2;
        const radius = rect.width * .55;
        return Math.hypot(event.clientX - centreX, event.clientY - centreY) <= radius;
      };

      action.addEventListener('pointerdown', event => {
        if (event.button !== 0) return;
        activePointer = event.pointerId;
        startX = event.clientX;
        startY = event.clientY;
        moved = false;
        startRotation = orbitRotation;
        action.setPointerCapture?.(event.pointerId);
      });

      action.addEventListener('pointermove', event => {
        if (activePointer !== event.pointerId) return;
        const dx = event.clientX - startX;
        const dy = event.clientY - startY;
        if (!moved && Math.hypot(dx, dy) < 7) return;
        moved = true;
        action.classList.add('is-dragging');
        action.setAttribute('aria-grabbed', 'true');
        orbitRotation = startRotation + (dx / Math.max(180, orbit.clientWidth)) * .75;
        layoutOrbit(orbitRotation);
        action.style.setProperty('--drag-x', `${dx}px`);
        action.style.setProperty('--drag-y', `${dy}px`);
        const overDropZone = isOverDropZone(event);
        dropZone.classList.toggle('is-drop-active', overDropZone);
        if (dropLabel) dropLabel.textContent = overDropZone ? 'release to open' : 'quick access';
      });

      const finishDrag = event => {
        if (activePointer !== event.pointerId) return;
        const shouldOpen = moved && isOverDropZone(event);
        if (moved) {
          suppressClick = true;
          window.setTimeout(() => { suppressClick = false; }, 420);
        }
        reset();
        if (shouldOpen) {
          window.setTimeout(() => activate(action), 120);
          if (navigator.vibrate) navigator.vibrate(18);
        }
      };

      action.addEventListener('pointerup', finishDrag);
      action.addEventListener('pointercancel', reset);
      action.addEventListener('click', event => {
        if (!suppressClick) return;
        event.preventDefault();
        event.stopImmediatePropagation();
      }, true);
    });
  }

  setupNavigationIcons();
  setupQuickAccessOrbit();
  els.responseLengthInputs.forEach(input => {
    input.checked = input.value === chatResponseLength;
    input.addEventListener('change', () => {
      if (!input.checked || !['short', 'medium', 'detailed'].includes(input.value)) return;
      chatResponseLength = input.value;
      write('chat-response-length', chatResponseLength);
      setChatStatus(`${input.value[0].toUpperCase()}${input.value.slice(1)} answers selected.`, false);
    });
  });
  document.addEventListener('click', handleClick);
  document.addEventListener('submit', event => {
    const focusForm = event.target.closest('[data-today-focus-form]');
    if (focusForm) {
      event.preventDefault();
      const status = $('#today-focus-save-status');
      if (!currentHealthOwnerReady() || focusForm.dataset.sessionRevision !== String(accountSessionRevision) || focusForm.dataset.healthOwnerRevision !== String(healthOwnerRevision)) {
        focusForm.hidden = true;
        focusForm.reset();
        delete focusForm.dataset.editingTaskId;
        delete focusForm.dataset.sessionRevision;
        delete focusForm.dataset.healthOwnerRevision;
        if (status) status.textContent = accountSessionVerification === 'pending' || !accountSessionReady
          ? 'Your sign-in is being checked. Your focus was not changed.'
          : 'Your saved information changed. Your focus was not changed.';
        return;
      }
      const input = focusForm.elements.focus;
      const label = String(input?.value || '').replace(/\s+/g, ' ').trim().slice(0, 180);
      if (!label) { if (status) status.textContent = 'Write a focus before saving.'; input?.focus(); return; }
      const today = briefLocalDate(new Date());
      const editingId = focusForm.dataset.editingTaskId;
      const existing = editingId ? state.tasks.find(item => String(item?.id || '') === editingId && item?.source === 'today-focus') : null;
      const priorFocus = state.tasks.filter(item => item?.source === 'today-focus').sort((left, right) => Number(right.createdAt || 0) - Number(left.createdAt || 0))[0];
      if (existing || priorFocus) {
        const task = existing || priorFocus;
        task.label = label; task.detail = 'Personal focus'; task.date = today; task.done = false; task.createdAt = Date.now();
      }
      else {
        const id = typeof window.crypto?.randomUUID === 'function' ? window.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        state.tasks.push({ id, label, detail: 'Personal focus', done: false, date: today, source: 'today-focus', createdAt: Date.now() });
      }
      todayFocusSyncPending = Boolean(authUser && cloudSyncEnabled);
      saveState();
      renderTasks();
      renderCompactToday();
      focusForm.hidden = true;
      focusForm.reset();
      delete focusForm.dataset.editingTaskId;
      delete focusForm.dataset.sessionRevision;
      delete focusForm.dataset.healthOwnerRevision;
      if (status) status.textContent = todayFocusSyncPending
        ? 'Your focus is on Today; private account sync is pending.'
        : localStorageWriteFailed
          ? 'Your focus is available for this session; this browser did not confirm a save.'
          : localStorageAllowed
            ? 'Your focus is saved in this browser.'
            : deviceStorageChoice === 'session' || deviceStorageChoice === 'session-cleanup-incomplete'
              ? 'Your focus is available for this session only.'
              : 'Your focus is available for this session. Choose a storage option in Profile to keep it after leaving.';
      showToast('Your personal focus is ready for today.');
      return;
    }
    const form = event.target.closest('[data-diary-question-form]');
    if (!form) return;
    event.preventDefault();
    const input = form.elements.question;
    const question = window.DoctorAITodayDiary?.normaliseQuestion(input?.value);
    const status = $('[data-diary-question-status]', form);
    if (!question) { if (status) status.textContent = 'Write a question before saving.'; input?.focus(); return; }
    const id = typeof window.crypto?.randomUUID === 'function' ? window.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const prepared = window.DoctorAITodayDiary?.createQuestion(question, state.timeline, briefLocalDate(new Date()), id, Date.now());
    if (!prepared?.entry) { if (status) status.textContent = prepared?.error === 'duplicate' ? 'That question is already in today\'s diary.' : 'Could not add this question. Please try again.'; return; }
    if (!window.confirm('Add this question to your private diary?')) return;
    state.timeline.unshift(prepared.entry);
    saveState(); renderCompactToday(); renderTimeline();
    form.reset();
    if (status) status.textContent = 'Added to your diary. Check your storage status before relying on it between visits.';
    showToast('Question added to your private diary.');
  });
  els.medicationAlertModal?.addEventListener('cancel', event => event.preventDefault());
  els.medicationAlertModal?.addEventListener('close', () => {
    if (!medicationAlertFingerprint || medicationAlertAcknowledged(medicationAlertFingerprint)) return;
    window.setTimeout(() => {
      if (!els.medicationAlertModal.open && medicationAlertFingerprint && !medicationAlertAcknowledged(medicationAlertFingerprint)) {
        els.medicationAlertModal.showModal();
        els.medicationAlertModal.scrollTop = 0;
        els.medicationAlertModal.focus({ preventScroll: true });
      }
    }, 0);
  });
  els.medicationAlertModal?.querySelector('[data-acknowledge-medication-alert]')?.addEventListener('click', () => closeMedicationSafetyAlert(true));
  els.medicationAlertModal?.querySelector('[data-review-medication-alert]')?.addEventListener('click', () => {
    closeMedicationSafetyAlert(true);
    showView('medications');
  });
  document.addEventListener('keydown', event => {
    if (handleMedicationCalendarKeydown(event)) return;
    if (event.key === 'Tab' && !els.drawer.hidden && !document.querySelector('dialog[open]')) {
      const panel = els.drawer.querySelector('.drawer-panel');
      const focusable = [...panel.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter(item => item.getClientRects().length && !item.closest('[hidden], [inert]'));
      if (focusable.length) {
        const first = focusable[0]; const last = focusable[focusable.length - 1];
        if (!panel.contains(document.activeElement)) { event.preventDefault(); first.focus(); }
        else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
      return;
    }
    if (event.key !== 'Escape') return;
    if (document.querySelector('dialog[open]')) return;
    if (!els.drawer.hidden) { closeProfile(true); return; }
    const moreMenu = document.querySelector('.category-more-menu');
    if (moreMenu && !moreMenu.hidden) {
      moreMenu.hidden = true;
      document.querySelector('[data-more-menu]')?.setAttribute('aria-expanded', 'false');
    }
    if (document.body.classList.contains('mobile-category-open')) { setMobileMenuOpen(false, true); return; }
  });
  els.modalBody.addEventListener('submit', handleModalSubmit);
  els.chatForm.addEventListener('submit', event => { event.preventDefault(); sendChat(); });
  els.chatInput.addEventListener('input', updateChatCount);
  els.chatInput.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); sendChat(); } });
  els.memoryToggle?.addEventListener('change', event => setMemory(event.target.checked));
  els.healthMemoryToggle?.addEventListener('change', event => setMemory(event.target.checked));
  $('#document-capture')?.addEventListener('change', saveCapturedDocument);
  $('#document-capture')?.addEventListener('cancel', () => { documentCaptureContext = null; });
  for (const id of ['result-upload', 'document-upload', 'document-upload-inline']) {
    const input = document.getElementById(id);
    input?.addEventListener('change', documentFileChosen);
    input?.addEventListener('cancel', () => documentPickerContexts.delete(input));
  }
  $('#medication-scan')?.addEventListener('change', event => { scanMedicationPhoto(event.target.files[0]); event.target.value = ''; });
  els.modal.addEventListener('click', event => { if (event.target === els.modal) closeModal(); });
  els.modal.addEventListener('close', () => {
    if (els.modal.open) return;
    const returnToVisitPrep = preparationReturnFocus;
    const returnFocus = modalReturnFocus;
    modalReturnFocus = null;
    const hadPreparation = Boolean(careSummaryDraft || appointmentRequestDraft);
    preparationReturnFocus = false;
    discardPreparationDrafts(false, hadPreparation);
    if (returnToVisitPrep) requestAnimationFrame(() => {
      const heading = $('#visit-prep-title');
      if (els.modal.open || !heading || heading.closest('[hidden]')) return;
      heading.setAttribute('tabindex', '-1');
      heading.focus({ preventScroll: true });
    });
    else requestAnimationFrame(() => {
      if (els.modal.open || document.querySelector('dialog[open]')) return;
      if (returnFocus?.isConnected && returnFocus.getClientRects().length && !returnFocus.closest('[hidden], [inert]')) returnFocus.focus({ preventScroll: true });
      else focusCurrentViewHeading();
    });
  });
  els.medicationScannerModal?.addEventListener('click', event => { if (event.target === els.medicationScannerModal) closeMedicationScanner(); });
  els.medicationScannerModal?.addEventListener('cancel', () => stopMedicationScannerCamera());
  els.medicationScannerModal?.addEventListener('close', () => stopMedicationScannerCamera());
  els.privacyModal.addEventListener('click', event => { if (event.target === els.privacyModal) closePrivacy(); });
  els.googleSigninModal?.addEventListener('click', event => { if (event.target === els.googleSigninModal) closeGoogleSignIn(); });
  els.googleSigninModal?.addEventListener('close', () => {
    const opener = googleSigninReturnFocus;
    googleSigninReturnFocus = null;
    requestAnimationFrame(() => {
      if (document.querySelector('dialog[open]')) return;
      if (opener?.isConnected && opener.getClientRects().length && !opener.closest('[hidden], [inert]')) opener.focus({ preventScroll: true });
      else focusCurrentViewHeading();
    });
  });
  function restoreHubLocation() {
    // A browser history move can fire both popstate and hashchange. Restore it
    // once so the second event cannot close a freshly opened bookmark dialog.
    if (renderedHubLocation === location.href) return;
    closeMedicationScanner(); closeModal(); closePrivacy(); closeGoogleSignIn(); closeProfile(); setMobileMenuOpen(false);
    const hash = location.hash.slice(1);
    if (hash === 'terms') { location.assign('/terms'); return; }
    if (hash === 'privacy') { showView('profile', false); openPrivacy(); return; }
    if (hash === 'summary') { preparationReturnFocus = true; showView('visit-prep', false); openCareSummary(); return; }
    showView(hash || 'health', false, true, history.state?.view === hash ? history.state.panel : '');
  }
  window.addEventListener('hashchange', restoreHubLocation);
  window.addEventListener('popstate', restoreHubLocation);
  document.addEventListener('focusin', event => {
    if (document.body.classList.contains('mobile-category-open') && !event.target.closest('#category-bar, [data-mobile-menu]')) setMobileMenuOpen(false);
  });
  window.matchMedia('(min-width: 801px)').addEventListener('change', event => { if (event.matches) setMobileMenuOpen(false); });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      refreshAppointmentDateViews();
      loadAccountSession({ revalidate: true }).catch(() => {});
    }
    if (document.hidden && els.medicationScannerModal?.open) {
      stopMedicationScannerCamera();
      medicationScannerStatus('Scanner paused when DoctorAI moved to the background. Close and reopen it to continue.', 'idle');
    }
  });
  window.addEventListener('doctorai:view-shown', refreshAppointmentDateViews);
  window.setInterval(refreshAppointmentDateViews, 60 * 1000);
  window.addEventListener('pagehide', stopMedicationScannerCamera);
  window.addEventListener('load', configureGoogleSignIn);

  const appHeader = document.querySelector('.hub-topbar');
  if (appHeader && typeof ResizeObserver !== 'undefined') {
    const updateHeaderOffset = () => document.documentElement.style.setProperty('--doctorai-header-height', `${Math.ceil(appHeader.getBoundingClientRect().height)}px`);
    new ResizeObserver(updateHeaderOffset).observe(appHeader);
    updateHeaderOffset();
  }
  const initialView = location.hash.slice(1);
  const termsQuery = new URLSearchParams(location.search).get('terms') === '1';
  renderAll();
  try { if (storageConsent && !localStorage.getItem(storageConsentKey)) storageConsent.hidden = false; } catch { if (storageConsent) storageConsent.hidden = false; }
  if (termsQuery || initialView === 'terms') location.replace('/terms');
  else if (initialView === 'privacy') { showView('profile', false); openPrivacy(); }
  else if (initialView === 'summary') { preparationReturnFocus = true; showView('visit-prep', false); openCareSummary(); }
  else showView(initialView || 'health', false, false, history.state?.view === initialView ? history.state.panel : '');
  document.addEventListener('change', event => {
    if (event.target.matches('[data-schedule-medicine], [data-schedule-date]')) {
      const control = event.target;
      if (!medicationScheduleActionAllowed(control)) { renderMedicationSchedule(); return; }
      if (control.matches('[data-schedule-date]')) { if (!window.DoctorAIMedicationSchedule.parseDay(control.value)) { control.value = medicationScheduleDay; showToast('Choose a valid calendar date.'); return; } medicationScheduleDay = control.value; }
      else { const id = control.dataset.scheduleMedicine; if (control.checked) medicationScheduleSelection.add(id); else medicationScheduleSelection.delete(id); }
      const id = control.dataset.scheduleMedicine;
      renderMedicationSchedule();
      const restored = id ? [...document.querySelectorAll('[data-schedule-medicine]')].find(el=>el.dataset.scheduleMedicine===id) : document.querySelector('[data-schedule-date]');
      restored?.focus({preventScroll:true});
      return;
    }

    if (event.target.matches('[data-today-section-select]')) { selectTodaySection(event.target.value); return; }
    if (event.target.matches('[data-hub-section-select]')) { showView('health', true, true, event.target.value); return; }
    if (event.target.matches('[data-local-medication-db-consent]')) medicationCheckController.setConsent(event.target.checked).catch(() => {});
  });
  loadAccountSession();
})();

