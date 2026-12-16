// Run with: node --test test/management_dashboard_test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '../assets/management-custom.html'), 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
const script = scripts[1].replace(/\/\/ -+ boot[\s\S]*?\}\)\(\);\s*$/, `
globalThis.dashboard = { S, canLiveQuota, parseClaudeUsage, parseCodexUsage,
  quotaInfo, credHTML, fetchLiveQuota, refreshNewQuotas, refreshAllQuotas,
  stubRender() { renderCreds = () => {}; renderKpis = () => {}; } };
})();`);
const future = () => new Date(Date.now() + 7 * 86400e3).toISOString();
const claude = (used = 17) => ({ limits: [
  { kind: 'session', group: 'session', percent: 3, resets_at: future(), scope: null },
  { kind: 'weekly_all', group: 'weekly', percent: 40, resets_at: future(), scope: null },
  { kind: 'weekly_scoped', group: 'weekly', percent: used, resets_at: future(), scope: { model: { display_name: 'Fable' } } },
] });
const account = { provider: 'claude', auth_index: 'test', name: 'test.json', email: 'test@example.invalid', status: 'active' };

function load() {
  const nodes = new Map();
  const node = () => ({ dataset: {}, style: {}, classList: { add() {}, remove() {}, toggle() {} }, addEventListener() {}, querySelectorAll() { return []; } });
  const storage = { getItem() { return null; }, setItem() {}, removeItem() {} };
  const requests = [];
  let response = { status_code: 200, body: JSON.stringify(claude()) };
  const context = vm.createContext({
    URL, Intl, Date, window: {}, localStorage: storage, sessionStorage: storage,
    matchMedia() { return { matches: false, addEventListener() {} }; },
    document: { documentElement: node(), body: node(), addEventListener() {}, querySelectorAll() { return []; }, getElementById(id) { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); } },
    setInterval() {}, clearInterval() {}, setTimeout() {}, clearTimeout() {},
    location: { origin: 'http://localhost:8317', protocol: 'http:' },
    async fetch(url, options) {
      requests.push({ url, body: JSON.parse(options.body) });
      return { status: 200, ok: true, headers: { get(name) { return name.toLowerCase() === 'content-type' ? 'application/json' : null; } }, async json() { return response; } };
    },
  });
  vm.runInContext(script, context);
  return { ...context.dashboard, requests, respond(value) { response = value; } };
}

test('both inline scripts are valid JavaScript', () => {
  assert.equal(scripts.length, 2);
  for (const source of scripts) new vm.Script(source);
});

test('Claude structured usage includes a zero-percent Fable limit without duplicate legacy windows', () => {
  const d = load();
  const parsed = d.parseClaudeUsage({ ...claude(0), seven_day: { utilization: 20, resets_at: future() } });
  assert.deepEqual(Array.from(parsed.windows, (window) => window.label), ['5-hour', 'Weekly', 'Weekly · Fable']);
  assert.equal(parsed.windows[1].used, 40);
  assert.equal(parsed.windows[2].used, 0);
  assert.equal(d.parseClaudeUsage({ seven_day_fable: { utilization: 12, resets_at: future() } }).windows[0].label, 'Weekly · Fable');
});

test('new ordinary traffic does not discard or re-date the last live Fable reading', () => {
  const d = load();
  const at = Date.now() - 120000;
  const file = { ...account, provider: 'claude', quota: { observed_at: new Date(at + 60000).toISOString(), signals: {
    'Anthropic-Ratelimit-Unified-7d-Utilization': '0.5', 'Anthropic-Ratelimit-Unified-7d-Reset': future(),
  } } };
  d.S.live.test = { ...d.parseClaudeUsage(claude()), at };
  const combined = d.quotaInfo(file);
  assert.equal(combined.windows.find((window) => window.label === 'Weekly').used, 50);
  const fable = combined.windows.find((window) => window.label === 'Weekly · Fable');
  assert.equal(fable.used, 17);
  assert.equal(fable.observedAt, at);
});

test('unsupported providers are not probed for live quota', async () => {
  const d = load();
  d.stubRender();
  d.S.files = ['antigravity', 'gemini', 'openai'].map((provider) => ({ ...account, provider }));
  for (const file of d.S.files) {
    assert.equal(d.canLiveQuota(file), false);
    assert.equal(await d.fetchLiveQuota(file), undefined);
    assert.doesNotMatch(d.credHTML(file), /data-action="live-quota"/);
  }
  await d.refreshNewQuotas();
  await d.refreshAllQuotas();
  assert.equal(d.requests.length, 0);
});

test('model labels have escaped, focusable full-name/model-ID tooltips', () => {
  const d = load();
  d.S.files = [account];
  d.S.live.test = { windows: [{ label: '<img src=x onerror=alert(1)>', model: 'test-model', used: 25, reset: Date.parse(future()) }], status: 'allowed', at: Date.now() };
  const card = d.credHTML(account);
  assert.doesNotMatch(card, /<img/);
  assert.match(card, /data-tip="&lt;img/);
  assert.match(card, /test-model/);
  assert.match(card, /model-quota/);
  assert.match(card, /tabindex="0"/);
  assert.match(card, /role="region"/);
  assert.match(card, /Anthropic/);
});

test('quota requests use the selected credential without exposing its token', async () => {
  const d = load();
  await d.fetchLiveQuota(account);
  const request = d.requests[0].body;
  assert.equal(request.auth_index, account.auth_index);
  assert.equal(request.method, 'GET');
  assert.equal(request.url, 'https://api.anthropic.com/api/oauth/usage');
  assert.equal(request.header.Authorization, 'Bearer $TOKEN$');
  assert.equal(request.data, undefined);
  d.respond({ status_code: 403, body: { error: { message: 'Account access denied' } } });
  await assert.rejects(d.fetchLiveQuota(account), /upstream HTTP 403: Account access denied/);
});

test('newly added accounts get one initial check, not a probe on every poll', async () => {
  const d = load();
  d.stubRender();
  d.S.files = [account];
  await d.refreshNewQuotas();
  await d.refreshNewQuotas();
  assert.equal(d.requests.length, 1);
  d.S.files.push({ ...account, auth_index: 'new-account', disabled: true });
  await d.refreshNewQuotas();
  assert.equal(d.requests.length, 1);
  d.S.files[1].disabled = false;
  await d.refreshNewQuotas();
  assert.equal(d.requests.length, 2);
  await d.refreshAllQuotas();
  assert.equal(d.requests.length, 4);
});

test('Codex quota parsing remains unchanged', () => {
  const d = load();
  assert.equal(d.parseCodexUsage({ rate_limit: { primary_window: { used_percent: 9, limit_window_seconds: 18000 } } }).windows[0].used, 9);
});
