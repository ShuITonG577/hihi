const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const assets = path.join(__dirname, '../../assets');

function createApp(options = {}) {
  const saved = new Map(Object.entries(options.storage || {}));
  const timers = [];
  const sandbox = vm.createContext({
    console, Date, Intl, TextEncoder, URL, AbortController, crypto,
    location: { protocol:'https:', hostname:'calendar.example.invalid', origin:'https://calendar.example.invalid' },
    localStorage: {
      getItem: (key) => saved.get(key) ?? null,
      setItem: (key, value) => saved.set(key, value),
      removeItem: (key) => saved.delete(key),
    },
    matchMedia: () => ({ matches: false }),
    document: { querySelector: () => null },
    setTimeout: (fn, ms) => { const timer = { fn, ms }; timers.push(timer); return timer; },
    clearTimeout: (timer) => { if (timer) timer.cleared = true; },
    ...options.globals,
  });
  sandbox.window = sandbox;
  const load = (...scripts) => {
    for (const script of scripts) vm.runInContext(readFileSync(path.join(assets, script), 'utf8'), sandbox, { filename: script });
  };
  load('lunar.js', 'js/version.js', 'js/config.js', 'js/date.js', 'js/anniversary.js', 'js/store.js');
  const { Dayflow } = sandbox;
  Dayflow.dom = { el: {}, $$: () => [], $: () => null, isNativeApp: false };
  Dayflow.render = { renderAll() {}, markSaved() {} };
  Dayflow.editor = { closeDialog() {}, openDialog() {} };
  Dayflow.main = { showToast() {} };
  return { Dayflow, sandbox, load, saved, timers };
}

function fixtureEvent(id, title = '例行笔记') {
  return { id, title, date:'2026-06-05', start:'09:03', end:'09:29', color:'sage', notes:'' };
}

test('drag detents leave all 60 minutes reachable and distinguish 5/10 minute pulses', () => {
  const app = createApp();
  app.load('js/drag.js');
  const { detentMinute } = app.Dayflow.drag;
  const byMinute = new Set();
  for (const pixelsPerMinute of [0.48, 0.8, 1.07, 2.56]) {
    const drag = {};
    byMinute.clear();
    for (let px = 0; px < pixelsPerMinute * 60; px += pixelsPerMinute / 20) {
      byMinute.add(detentMinute(540 + px / pixelsPerMinute, drag, 'move', () => {}) - 540);
    }
    assert.equal([...byMinute].filter(n => n >= 0 && n < 60).length, 60);
  }
  const drag = {};
  const pulses = [];
  const feedback = (_, strong) => pulses.push(strong);
  assert.equal(detentMinute(544.3, drag, 'resize', feedback), 544);
  assert.equal(detentMinute(544.35, drag, 'resize', feedback), 545);
  assert.equal(detentMinute(545.65, drag, 'resize', feedback), 545);
  assert.equal(detentMinute(546, drag, 'resize', feedback), 546);
  assert.equal(detentMinute(549.25, drag, 'resize', feedback), 550);
  assert.equal(detentMinute(550.75, drag, 'resize', feedback), 550);
  assert.equal(detentMinute(551, drag, 'resize', feedback), 551);
  assert.deepEqual(pulses, [false, true]);
  for (let offset = 0; offset < 60; offset++) {
    assert.equal(detentMinute(540 + offset, {}, 'create', () => {}), 540 + offset);
  }
  const fast = {};
  detentMinute(543, fast, 'move', feedback);
  assert.equal(detentMinute(547.1, fast, 'move', feedback), 547);
  assert.equal(pulses.at(-1), false);
});

test('all leap months round-trip with the leap month length across 1900–2100', () => {
  const { sandbox } = createApp();
  const lunar = sandbox.DayflowLunar;
  let months = 0;
  for (let year = lunar.MIN_YEAR; year <= lunar.MAX_YEAR; year++) {
    const month = lunar.leapMonth(year);
    if (!month) continue;
    months++;
    const days = lunar.leapDays(year);
    for (let day = 1; day <= days; day++) {
      const date = lunar.lunarToSolar(year, month, day, true);
      const converted = lunar.solarToLunar(date.getFullYear(), date.getMonth() + 1, date.getDate());
      assert.deepEqual([converted.year, converted.month, converted.day, converted.isLeap, converted.monthDays],
        [year, month, day, true, days]);
    }
    assert.equal(lunar.lunarToSolar(year, month, days + 1, true), null);
  }
  assert.equal(months, 74);
  const august = lunar.solarToLunar(2025, 8, 1);
  assert.deepEqual([august.month, august.day, august.isLeap, august.monthDays], [6, 8, true, 29]);
  for (const day of [0, -1, 31, 1.2, NaN]) {
    assert.equal(lunar.lunarToSolar(2026, 1, day), null);
    assert.doesNotMatch(lunar.lunarDayName(day), /undefined/);
  }
  for (const month of [0, -1, 13, 1.2]) assert.doesNotMatch(lunar.lunarMonthName(month), /undefined/);
  assert.equal(lunar.solarToLunar(2026, 2, 30), null);
});

test('864 solar-term dates match the Hong Kong Observatory tables', () => {
  const { sandbox } = createApp();
  const reference = require('./fixtures/solar-terms-hko.json');
  const lunar = sandbox.DayflowLunar;
  let dates = 0;
  for (let year = 2000; year <= 2035; year++) {
    const terms = lunar.solarTerms(year);
    const expected = reference[year].split(' ').map(day => year + '-' + day);
    assert.deepEqual(Array.from(terms, term => term.key), expected, String(year));
    dates += terms.length;
  }
  assert.equal(dates, 864);
  const expected = [
    [2026, '芒种', '2026-06-05'], [2024, '处暑', '2024-08-22'],
    [2023, '夏至', '2023-06-21'], [2023, '霜降', '2023-10-24'], [2023, '立冬', '2023-11-08'],
  ];
  for (const [year, name, key] of expected) {
    assert.equal(lunar.solarTerms(year).find(term => term.name === name).key, key);
  }
  assert.equal(lunar.solarTermMap(2101).size, 0);
});

test('sexagenary year and date spans use each actual lunar date', () => {
  const { Dayflow } = createApp();
  const { lunarYearName, lunarYearRangeLabel, lunarRangeLabel } = Dayflow.date;
  assert.equal(lunarYearName(new Date(2026, 0, 1)), '乙巳年');
  assert.equal(lunarYearName(new Date(2026, 1, 16)), '乙巳年');
  assert.equal(lunarYearName(new Date(2026, 1, 17)), '丙午年');
  assert.equal(lunarYearName(new Date(2025, 0, 28)), '甲辰年');
  assert.equal(lunarYearName(new Date(2025, 0, 29)), '乙巳年');
  assert.equal(lunarYearRangeLabel(new Date(2026, 0, 1), new Date(2026, 11, 31)), '农历乙巳 / 丙午年');
  assert.equal(lunarRangeLabel(new Date(2026, 1, 17), new Date(2026, 1, 23)), '农历正月初一—初七');
  assert.equal(lunarRangeLabel(new Date(2026, 1, 16), new Date(2026, 1, 20)), '农历腊月廿九—正月初四');
});

test('iCalendar folding counts continuation whitespace and keeps non-ASCII UIDs unique', () => {
  const app = createApp();
  app.load('js/ics.js');
  const { icsFold, buildIcs } = app.Dayflow.ics;
  for (const string of ['课'.repeat(100), '日🌙a💡é'.repeat(34), 'x'.repeat(75) + '🧑🏻‍💻'.repeat(40)]) {
    const line = 'DESCRIPTION:' + string;
    const folded = icsFold(line);
    for (const part of folded.split('\r\n')) assert.ok(Buffer.byteLength(part, 'utf8') <= 75);
    assert.equal(folded.replace(/\r\n /g, ''), line);
  }
  const events = ['a', 'a?', '中', '文', '🧪', 'u.4e2d', '☃️'].map(id => ({
    ...fixtureEvent(id, '中文🌙混合日程'.repeat(16)),
    notes: '备注\r第一行\n第二行;第三行,🌙'.repeat(16),
  }));
  const now = new Date('2026-06-05T08:00:00Z');
  const content = buildIcs(events, now);
  const unfolded = content.replace(/\r\n /g, '');
  const uids = unfolded.match(/^UID:.+$/gm);
  assert.equal(new Set(uids).size, events.length);
  assert.deepEqual(buildIcs(events, new Date(now.getTime()+5000)).replace(/\r\n /g, '').match(/^UID:.+$/gm), uids);
  assert.match(unfolded, /^DTSTART:\d{8}T\d{6}Z$/m);
  assert.match(unfolded, /^DTEND:\d{8}T\d{6}Z$/m);
  assert.match(unfolded, /^X-WR-TIMEZONE:.+$/m);
  assert.match(unfolded, /备注\\n第一行\\n第二行\\;第三行\\,/);
  for (const line of content.split('\r\n')) assert.ok(Buffer.byteLength(line, 'utf8') <= 75);
});

test('a local save made during PUT stays dirty and immediately uploads again', async () => {
  let finishPut;
  let signalPut;
  const firstPutStarted = new Promise(resolve => { signalPut = resolve; });
  const uploads = [];
  let revision = 1;
  const ok = data => ({ status: 200, text: async () => JSON.stringify(data) });
  const app = createApp({
    storage: {
      'dayflow.events.v1': JSON.stringify([fixtureEvent('keep')]),
      'dayflow.sync.v1': JSON.stringify({ token:'test-token', user:{ email:'sync@example.invalid' }, revision, autoSync:false }),
    },
    globals: {
      fetch: async (url, request) => {
        assert.match(url, /\/api\/sync$/);
        if (request.method !== 'PUT') return ok({ revision, data:{ events:[] } });
        const body = JSON.parse(request.body);
        assert.equal(body.baseRevision, revision);
        uploads.push(body.data.events);
        if (uploads.length === 1) {
          signalPut();
          await new Promise(resolve => { finishPut = resolve; });
        }
        return ok({ revision: ++revision });
      },
    },
  });
  app.load('js/sync.js');
  const { state, saveEvents } = app.Dayflow.store;
  const { syncNow, syncUiState } = app.Dayflow.sync;
  state.events[0].title = '上传前';
  saveEvents(false);
  const pending = syncNow({ interactive:true });
  await firstPutStarted;
  state.events[0].title = '上传期间的新编辑';
  saveEvents(false);
  finishPut();
  assert.equal(await pending, true);
  assert.equal(syncUiState(), 'pending');
  assert.equal(uploads[0][0].title, '上传前');
  const followUp = app.timers.find(timer => timer.ms === 0 && !timer.cleared);
  assert.ok(followUp, 'the upload schedules a second pass even when automatic sync is disabled');
  await followUp.fn();
  for (let i=0; i<20 && uploads.length < 2; i++) await Promise.resolve();
  for (let i=0; i<20 && syncUiState() !== 'synced'; i++) await Promise.resolve();
  assert.equal(syncUiState(), 'synced');
  assert.equal(uploads.length, 2);
  assert.equal(uploads[1][0].title, '上传期间的新编辑');
  const record = JSON.parse(app.saved.get('dayflow.events.v1'));
  const savedSync = JSON.parse(app.saved.get('dayflow.sync.v1'));
  assert.equal(record.events[0].title, '上传期间的新编辑');
  assert.equal(savedSync.ackMutation, record.mutationId);
});

test('another window can persist an edit during PUT before this window receives storage events', async () => {
  let finishPut;
  let signalPut;
  const started = new Promise(resolve => { signalPut = resolve; });
  const ok = data => ({ status:200, text:async () => JSON.stringify(data) });
  const app = createApp({
    storage: {
      'dayflow.events.v1': JSON.stringify({ events:[fixtureEvent('one')], mutationId:'original' }),
      'dayflow.sync.v1': JSON.stringify({ token:'test-token', user:{ email:'sync@example.invalid' }, revision:1, autoSync:false }),
    },
    globals: {
      fetch: async (_, request) => {
        if (request.method !== 'PUT') return ok({ revision:1, data:{ events:[] } });
        signalPut();
        await new Promise(resolve => { finishPut = resolve; });
        return ok({ revision:2 });
      },
    },
  });
  app.load('js/sync.js');
  const pending = app.Dayflow.sync.syncNow();
  await started;
  app.saved.set('dayflow.events.v1', JSON.stringify({ events:[fixtureEvent('one', '另一窗口的修改')], mutationId:'other' }));
  finishPut();
  assert.equal(await pending, true);
  assert.equal(app.Dayflow.sync.syncUiState(), 'pending');
  assert.equal(app.Dayflow.store.state.events[0].title, '另一窗口的修改');
  assert.notEqual(JSON.parse(app.saved.get('dayflow.sync.v1')).ackMutation, 'other');
});

test('legacy event arrays migrate and damaged non-course data restores sample events', () => {
  const legacy = createApp({
    storage: {
      'dayflow.events.v1': JSON.stringify([fixtureEvent('legacy')]),
      'dayflow.sync.dirty.v1': '1',
    },
  });
  assert.equal(legacy.Dayflow.store.state.events[0].id, 'legacy');
  assert.equal(legacy.Dayflow.store.state.eventMutation, 'legacy');
  const damaged = createApp({ storage: { 'dayflow.events.v1': 'broken' } });
  assert.equal(damaged.Dayflow.store.loadWarning, '本地日程数据损坏，已恢复示例日程');
  assert.ok(damaged.Dayflow.store.state.events.every(event => event.id.startsWith('demo-')));
});

test('sync defaults use the page origin and infer HTTP only for private addresses', () => {
  const app = createApp();
  app.load('js/sync.js');
  const { defaultSyncServerUrl, normalizeServerUrl } = app.Dayflow.sync;
  assert.equal(defaultSyncServerUrl(), 'https://calendar.example.invalid');
  assert.equal(normalizeServerUrl('calendar.example.invalid:443'), 'https://calendar.example.invalid');
  assert.equal(normalizeServerUrl('localhost:8787'), 'http://localhost:8787');
  assert.equal(normalizeServerUrl('172.16.1.10:8787'), 'http://172.16.1.10:8787');
  assert.equal(normalizeServerUrl('172.32.1.10'), 'https://172.32.1.10');
  assert.equal(normalizeServerUrl('127.0.0.1:8787'), 'http://127.0.0.1:8787');
  assert.equal(normalizeServerUrl('[::1]:8787'), 'http://[::1]:8787');
  assert.equal(normalizeServerUrl('https://user:secret@calendar.example.invalid'), '');
});

test('anniversary age uses the selected calendar and reminders keep every event in the window', () => {
  const { Dayflow } = createApp();
  const { anniversaryOccurrencesInYear, anniversaryAgeText, dueAnniversaries, anniversaryReminderText } = Dayflow.anniversary;
  const solar = { id:'one', title:'第一次见面', notes:'带上相册', calendar:'solar', month:2, day:14, sinceYear:2020, remind:true, advanceDays:7 };
  const lunar = { ...solar, id:'moon', calendar:'lunar', title:'腊月生日', month:12, day:29, sinceYear:2020 };
  const solarOccurrence = anniversaryOccurrencesInYear(solar, 2026)[0];
  const lunarOccurrence = anniversaryOccurrencesInYear(lunar, 2026)[0];
  assert.equal(anniversaryAgeText(solar, solarOccurrence), '第 6 周年');
  assert.equal(anniversaryAgeText(lunar, lunarOccurrence), '第 5 周年');
  assert.equal(anniversaryAgeText({ ...lunar, sinceYear:2030 }, lunarOccurrence), '');
  const all = [solar, { ...solar,id:'two',title:'同一天的第二项' }, { ...solar,id:'three',title:'同一天的第三项' },
    { ...solar,id:'four',title:'同一天的第四项' }, { ...solar,id:'skip',day:20 }];
  assert.equal(dueAnniversaries(all, new Date(2026,1,6)).length, 0);
  for (const day of [7, 9, 14]) {
    const due = dueAnniversaries(all, new Date(2026,1,day));
    assert.ok(due.every(entry => entry.diff >= 0 && entry.diff <= entry.anniversary.advanceDays));
    assert.equal(due.filter(entry => entry.occurrence.date.getDate() === 14).length, 4);
    if (day === 9) assert.match(anniversaryReminderText(due), /共 4 个.*第一次见面.*带上相册.*第二项.*第三项/);
  }
  assert.equal(dueAnniversaries([solar], new Date(2026,1,15)).length, 0);
  assert.equal(dueAnniversaries([solar], new Date(2026,1,14), new Set(['one'])).length, 0);
});
