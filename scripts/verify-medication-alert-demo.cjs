'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('../health-alerts.js');
const status = require('../health-alert-status.js');
const demo = require('../medication-alert-demo.js');
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'medication-alert-demo.html'), 'utf8');
const client = fs.readFileSync(path.join(root, 'medication-alert-demo.js'), 'utf8');

assert.equal(demo.scenarios.length, 5);
assert.match(html, /<meta name="robots" content="noindex,nofollow,noarchive">/);
assert.match(html, /DEMO ONLY/);
assert.match(html, /No patient information is used/);
assert.doesNotMatch(html, /<form\b/i, 'The demo must not collect health data');
assert.doesNotMatch(client, /\b(?:fetch|XMLHttpRequest|WebSocket)\s*\(|\b(?:localStorage|sessionStorage)\b|navigator\.sendBeacon|document\.cookie/, 'The demo must not send or store health details');

for (const scenario of demo.scenarios) {
  const output = demo.evaluateScenario(scenario.id, engine);
  assert.equal(output.demoOnly, true, `${scenario.id} must be explicitly demo-labelled`);
  assert.equal(output.result.coverage.localOnly, true, `${scenario.id} must use the local engine`);
  assert.equal(output.result.coverage.networkRequests, 0, `${scenario.id} must not make an engine network request`);
  assert.equal(output.result.coverage.complete, false, `${scenario.id} must not report complete coverage`);
  assert.notEqual(status.describe(output.result).level, 'green', `${scenario.id} must never produce a green safety state`);
}

const matched = demo.evaluateScenario('rule-match', engine).result;
const interaction = matched.alerts.find(alert => alert.ruleId === 'warfarin-sulfamethoxazole');
assert.ok(interaction, 'The retained-rule fixture must exercise an existing rule');
const evidence = interaction.sources.find(source => source.url === 'https://pmc.ncbi.nlm.nih.gov/articles/PMC10455514/');
assert.equal(evidence?.license, 'CC BY 4.0');
assert.ok(evidence?.attribution);

const unmapped = demo.evaluateScenario('unmapped', engine).result;
assert.equal(unmapped.coverage.medications.unknown.length, 1);
assert.ok(unmapped.alerts.some(alert => alert.type === 'unknown-medication'));

const noMatch = demo.evaluateScenario('no-match', engine).result;
assert.equal(noMatch.alerts.length, 0);
assert.ok(noMatch.coverage.missing.includes('allergies'));
assert.equal(noMatch.coverage.complete, false);
assert.equal(noMatch.profile?.noKnownAllergies, undefined);

const duplicate = demo.evaluateScenario('duplicate', engine).result.alerts.filter(alert => alert.type === 'duplicate-ingredient');
assert.equal(duplicate.length, 2);
assert.equal(new Set(duplicate.map(alert => alert.id)).size, 2);
assert.deepEqual(new Set(duplicate.map(alert => alert.triggers.find(trigger => trigger.kind === 'ingredient')?.id)), new Set(['paracetamol', 'pharmac-codeine']));

const ambiguous = demo.evaluateScenario('ambiguous-note', engine).result;
assert.ok(ambiguous.alerts.some(alert => alert.type === 'symptom-entry-unconfirmed' && alert.severity === 'unknown'));
assert.ok(!ambiguous.alerts.some(alert => alert.type === 'urgent-symptom'));

console.log('Medication alert demo verified: 5 synthetic-only scenarios, local/no-storage behavior, unknown coverage, provenance, duplicate identities, and no green clearance.');
