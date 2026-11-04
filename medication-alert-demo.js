(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DoctorAIMedicationAlertDemo = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEMO_DATE = '2026-11-04T12:00:00Z';
  const sourceHosts = new Set(['www.nhs.uk', 'sps.nhs.uk', 'www.medsafe.govt.nz', 'medsafe.govt.nz', 'www.accessdata.fda.gov', 'accessdata.fda.gov', 'schedule.pharmac.govt.nz', 'jamanetwork.com', 'pmc.ncbi.nlm.nih.gov', 'link.springer.com']);
  const licenceUrl = 'https://creativecommons.org/licenses/by/4.0/';

  const scenarios = Object.freeze([
    Object.freeze({
      id: 'rule-match', title: 'Retained rule match', summary: 'Two synthetic label records exercise one existing limited rule. The record IDs and source trail are carried into the output.',
      input: Object.freeze({ medications: [
        Object.freeze({ id: 'demo-label-a', name: 'Synthetic label A', activeIngredients: ['warfarin'], activeIngredientsManuallyConfirmed: true }),
        Object.freeze({ id: 'demo-label-b', name: 'Synthetic label B', activeIngredients: ['sulfamethoxazole'], activeIngredientsManuallyConfirmed: true })
      ] })
    }),
    Object.freeze({
      id: 'unmapped', title: 'Unmapped medicine', summary: 'A made-up product name has no complete ingredient map. The engine leaves it outside ingredient-based checks.',
      input: Object.freeze({ medications: [Object.freeze({ id: 'demo-unmapped', name: 'Synthetic unlisted tablet' })] })
    }),
    Object.freeze({
      id: 'no-match', title: 'No matching rule', summary: 'One synthetic medicine is recognized, but no rule matches this single-item fixture. Allergy status is not recorded.',
      input: Object.freeze({ medications: [Object.freeze({ id: 'demo-single', name: 'Synthetic label C', activeIngredients: ['paracetamol'], activeIngredientsManuallyConfirmed: true })] })
    }),
    Object.freeze({
      id: 'duplicate', title: 'Shared ingredients', summary: 'Two synthetic labels share two ingredient inputs. Each duplicate prompt should retain its own medicine and ingredient identity.',
      input: Object.freeze({ medications: [
        Object.freeze({ id: 'demo-combo-a', name: 'Synthetic combination A', activeIngredients: ['paracetamol', 'codeine'], activeIngredientsManuallyConfirmed: true }),
        Object.freeze({ id: 'demo-combo-b', name: 'Synthetic combination B', activeIngredients: ['paracetamol', 'codeine'], activeIngredientsManuallyConfirmed: true })
      ] })
    }),
    Object.freeze({
      id: 'ambiguous-note', title: 'Ambiguous symptom note', summary: 'A synthetic note mixes negative and positive-sounding phrases. The engine keeps it visible as unclear instead of treating it as an emergency match or a negative check.',
      input: Object.freeze({ timeline: [Object.freeze({ id: 'demo-symptom-a', type: 'symptom', source: 'symptom-diary', title: 'No chest pain, swollen tongue', date: '2026-11-04' })] })
    })
  ]);

  const clone = value => JSON.parse(JSON.stringify(value));
  const node = (doc, tag, className, value) => {
    const element = doc.createElement(tag);
    if (className) element.className = className;
    if (value !== undefined) element.textContent = String(value);
    return element;
  };

  function findScenario(id) { return scenarios.find(item => item.id === id) || scenarios[0]; }

  function evaluateScenario(id, engine, now = DEMO_DATE) {
    if (!engine || typeof engine.evaluate !== 'function') throw new TypeError('The bundled local alert engine is required.');
    const scenario = findScenario(id);
    const result = engine.evaluate({ ...clone(scenario.input), now });
    return { demoOnly: true, scenario: { id: scenario.id, title: scenario.title, summary: scenario.summary }, result };
  }

  function safeHref(value, hosts) {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password && !url.port && hosts.has(url.hostname) ? url.href : '';
    } catch { return ''; }
  }

  function renderTriggers(doc, alert) {
    const details = node(doc, 'details', 'alert-details');
    details.append(node(doc, 'summary', '', 'Inputs linked to this notice'));
    const list = node(doc, 'ul', 'trigger-list');
    for (const trigger of Array.isArray(alert.triggers) ? alert.triggers : []) {
      const item = node(doc, 'li');
      item.append(node(doc, 'b', '', `${trigger.label || trigger.kind}: `), doc.createTextNode(String(trigger.value || 'Not provided')));
      if (trigger.id) item.append(node(doc, 'code', 'fixture-id', `fixture id ${trigger.id}`));
      list.append(item);
    }
    details.append(list);
    return details;
  }

  function renderSources(doc, alert) {
    const sources = Array.isArray(alert.sources) ? alert.sources : [];
    if (!sources.length) return null;
    const details = node(doc, 'details', 'alert-details');
    details.append(node(doc, 'summary', '', 'Evidence and source limits'));
    const list = node(doc, 'ul', 'source-list');
    for (const source of sources) {
      const item = node(doc, 'li');
      const href = safeHref(source.url, sourceHosts);
      if (href) {
        const link = node(doc, 'a', 'source-link', source.title || source.publisher || 'Source record');
        link.href = href; link.target = '_blank'; link.rel = 'noopener noreferrer';
        item.append(link);
      } else item.append(node(doc, 'b', '', source.title || source.publisher || 'Source record'));
      if (source.publisher) item.append(node(doc, 'span', 'source-meta', source.publisher));
      if (source.checkedOn) item.append(node(doc, 'span', 'source-meta', `Source record marked checked ${source.checkedOn}.`));
      if (source.currentnessNote) item.append(node(doc, 'span', 'source-meta', source.currentnessNote));
      if (source.license) {
        const licenseLink = source.licenseUrl === licenceUrl ? safeHref(source.licenseUrl, new Set(['creativecommons.org'])) : '';
        if (licenseLink) {
          const license = node(doc, 'a', 'source-link', source.license);
          license.href = licenseLink; license.target = '_blank'; license.rel = 'noopener noreferrer';
          item.append(node(doc, 'span', 'source-meta', 'Licence: '), license);
        } else item.append(node(doc, 'span', 'source-meta', `Licence: ${source.license}`));
      }
      if (source.attribution) item.append(node(doc, 'span', 'source-meta', `Attribution: ${source.attribution}`));
      if (source.rightsBasis) item.append(node(doc, 'span', 'source-meta', `Rights basis: ${source.rightsBasis}`));
      list.append(item);
    }
    details.append(list);
    return details;
  }

  function renderAlert(doc, alert) {
    const severity = ['urgent', 'critical', 'high', 'moderate', 'medium', 'low', 'review', 'unknown', 'info'].includes(alert.severity) ? alert.severity : 'unknown';
    const article = node(doc, 'article', 'alert-card');
    article.dataset.severity = severity;
    const topline = node(doc, 'div', 'alert-topline');
    const pill = node(doc, 'span', 'severity-pill', severity);
    pill.dataset.severity = severity;
    topline.append(pill, node(doc, 'span', 'coverage-pill', alert.coverage === 'limited' ? 'limited scope' : 'synthetic output'));
    article.append(topline, node(doc, 'h3', '', alert.title || 'Alert notice'), node(doc, 'p', '', alert.message || 'Review this result with a pharmacist or clinician.'));
    if (Array.isArray(alert.triggers) && alert.triggers.length) article.append(renderTriggers(doc, alert));
    if (alert.nextAction) article.append(node(doc, 'p', 'next-step', alert.nextAction));
    const evidence = renderSources(doc, alert);
    if (evidence) article.append(evidence);
    return article;
  }

  function renderCoverage(doc, result) {
    const coverage = result.coverage || {};
    const meds = coverage.medications || {};
    const pairs = coverage.medicationMedication || {};
    const allergies = coverage.allergyMedication || {};
    const conditions = coverage.conditionMedication || {};
    const symptoms = coverage.symptoms || {};
    const card = node(doc, 'section', 'coverage-card');
    card.setAttribute('aria-label', 'Coverage details for this synthetic scenario');
    card.append(node(doc, 'h3', '', 'Coverage for this fixture'), node(doc, 'p', '', 'These counts describe only this synthetic input and the current limited rules.'));
    const grid = node(doc, 'div', 'coverage-grid');
    const row = (label, value) => {
      const item = node(doc, 'div', 'coverage-item');
      item.append(node(doc, 'b', '', label), node(doc, 'p', '', value));
      grid.append(item);
    };
    row('Medicine identity', `${Number(meds.resolved) || 0} of ${Number(meds.checked) || 0} checked entries matched; ${Number(meds.unknown?.length) || 0} unknown; ${Number(meds.omittedByLimit) || 0} omitted.`);
    row('Medicine pairs', `${Number(pairs.requestedPairs) || 0} requested; ${Number(pairs.assessedPairs) || 0} had a retained pair rule; ${Number(pairs.unassessedPairs) || 0} unassessed.`);
    const allergyText = coverage.missing?.includes('allergies')
      ? 'Not recorded in this fixture. This is unknown, not “no known allergies”.'
      : `${Number(allergies.recorded) || 0} recorded; ${Number(allergies.affirmative) || 0} affirmative; ${Number(allergies.excludedOrUncertain) || 0} excluded or uncertain.`;
    row('Allergy status', allergyText);
    row('Conditions', `${Number(conditions.recorded) || 0} recorded; ${Array.isArray(conditions.unmatched) ? conditions.unmatched.length : 0} outside current rules.`);
    row('Symptoms', `${Number(symptoms.recorded) || 0} recorded; ${Number(symptoms.matched) || 0} matched; ${Number(symptoms.omittedByLimit) || 0} omitted.`);
    card.append(grid);
    if (Array.isArray(coverage.missing) && coverage.missing.length) card.append(node(doc, 'p', 'coverage-missing', `Not recorded: ${coverage.missing.join(', ')}.`));
    if (coverage.medicationMedication?.limitation) card.append(node(doc, 'p', 'coverage-missing', coverage.medicationMedication.limitation));
    return card;
  }

  function renderScenario(doc, container, item, status) {
    container.replaceChildren();
    const summary = node(doc, 'section', 'result-summary');
    summary.dataset.level = status.level || 'neutral';
    summary.append(node(doc, 'span', 'result-summary-symbol', status.symbol || '?'));
    const summaryText = node(doc, 'div');
    summaryText.append(node(doc, 'h3', '', status.title || 'Checks are limited'), node(doc, 'p', '', status.note || 'No current complete result is available.'));
    summary.append(summaryText);
    container.append(summary, node(doc, 'p', 'fixture-summary', item.scenario.summary));
    if (!item.result.alerts.length) {
      const quiet = node(doc, 'div', 'alert-card');
      quiet.append(node(doc, 'h3', '', 'No retained alert matched this fixture'), node(doc, 'p', '', 'This is not a safety finding. Allergy status and other missing or unassessed details remain unknown. No alert does not mean safe.'));
      container.append(quiet);
    } else {
      const alerts = node(doc, 'div', 'alert-list');
      item.result.alerts.forEach(alert => alerts.append(renderAlert(doc, alert)));
      container.append(alerts);
    }
    container.append(renderCoverage(doc, item.result));
    container.append(node(doc, 'p', 'fixture-summary', item.result.disclaimer || 'Limited demo output; consult a pharmacist or prescriber.'));
  }

  function init(doc, engine, statusApi) {
    const documentRoot = doc || (typeof document !== 'undefined' ? document : null);
    const localEngine = engine || (typeof globalThis !== 'undefined' ? globalThis.DoctorAIHealthAlerts : null);
    const status = statusApi || (typeof globalThis !== 'undefined' ? globalThis.DoctorAIAlertStatus : null);
    if (!documentRoot || !localEngine?.evaluate) return null;
    const nav = documentRoot.querySelector('#scenario-list');
    const output = documentRoot.querySelector('#scenario-result');
    const heading = documentRoot.querySelector('#result-heading');
    if (!nav || !output || !heading) return null;
    const select = id => {
      const item = evaluateScenario(id, localEngine);
      const description = status?.describe ? status.describe(item.result) : { level: 'neutral', symbol: '?', title: 'Checks are limited', note: 'No safety clearance is available.' };
      heading.textContent = item.scenario.title;
      nav.querySelectorAll('[data-scenario]').forEach(button => button.setAttribute('aria-pressed', button.dataset.scenario === item.scenario.id ? 'true' : 'false'));
      renderScenario(documentRoot, output, item, description);
    };
    nav.addEventListener('click', event => {
      const button = event.target.closest('[data-scenario]');
      if (button && nav.contains(button)) select(button.dataset.scenario);
    });
    select(scenarios[0].id);
    return Object.freeze({ select });
  }

  return Object.freeze({ scenarios, evaluateScenario, init });
});

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  window.addEventListener('DOMContentLoaded', () => {
    window.DoctorAIMedicationAlertDemo?.init(document, window.DoctorAIHealthAlerts, window.DoctorAIAlertStatus);
  }, { once: true });
}
