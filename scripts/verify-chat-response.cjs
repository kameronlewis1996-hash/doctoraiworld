'use strict';

const assert = require('node:assert/strict');
const core = require('../server-src/_lib/doctorai-core.cjs');
const chat = require('../api/chat.js');

process.env.OPENAI_API_KEY = 'fixture';
process.env.OPENAI_MODEL = 'gpt-5-mini';
core.identityFromRequest = async () => ({ email: 'preview@example.invalid' });
core.rateLimit = async () => ({ allowed: true });
core.reportError = () => {};

function response() {
  return {
    events: [],
    statusCode: 200,
    setHeader() {},
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; },
    write(chunk) { this.events.push(JSON.parse(chunk.slice('data: '.length))); },
    end() {}
  };
}

function sse(events) {
  return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''), {
    headers: { 'content-type': 'text/event-stream' }
  });
}

async function run() {
  const base = { messages: [{ role: 'user', content: 'Fictional leaflet wording' }], responseLength: 'short' };
  const delta = { type: 'response.output_text.delta', delta: 'Partial answer' };
  const incomplete = { type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } } };
  const complete = 'Complete fictional reply.';
  global.fetch = async (_url, options) => {
    const sent = JSON.parse(options.body);
    assert.equal(sent.reasoning.effort, 'low');
    assert.ok(sent.max_output_tokens > 260);
    return sent.stream ? sse([delta, incomplete]) : Response.json({ status: 'completed', output_text: complete });
  };
  let res = response();
  await chat({ method: 'POST', body: { ...base, stream: true } }, res);
  assert.deepEqual(res.events, [{ delta: 'Partial answer' }, { replace: complete }, { done: true }]);

  global.fetch = async (_url, options) => JSON.parse(options.body).stream
    ? sse([delta, incomplete])
    : Response.json({ status: 'incomplete', output_text: 'Also incomplete' });
  res = response();
  await chat({ method: 'POST', body: { ...base, stream: true } }, res);
  assert.deepEqual(res.events, [
    { delta: 'Partial answer' },
    { error: 'DoctorAI could not finish the answer. Please try again.' }
  ]);
  res = response();
  await chat({ method: 'POST', body: base }, res);
  assert.equal(res.statusCode, 502);

  global.fetch = async () => sse([
    { type: 'response.output_text.delta', delta: complete },
    { type: 'response.completed', response: { status: 'completed', output_text: complete } }
  ]);
  res = response();
  await chat({ method: 'POST', body: { ...base, stream: true } }, res);
  assert.deepEqual(res.events, [{ delta: complete }, { done: true }]);
  console.log('Ask DoctorAI checks passed for completed replies, retry replacement and incomplete answers.');
}
run().catch(error => { console.error(error); process.exitCode = 1; });
