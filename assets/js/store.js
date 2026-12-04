((Dayflow) => {
  'use strict';

  const { parseDateKey, normalizeTime, toMinutes, startOfWeek, dateKey, addDays, makeId, startOfDay,
    startOfMonth } = Dayflow.date;
  const { COLORS } = Dayflow.config;
  const { loadAnniversaries, loadCheckIns } = Dayflow.anniversary;

  const EVENTS_KEY = 'dayflow.events.v1';
  const SETTINGS_KEY = 'dayflow.settings.v1';
  const SYNC_DIRTY_KEY = 'dayflow.sync.dirty.v1';
  const COURSE_SEED_KEY = 'dayflow.course.seed.v2';
  const UNDO_LIMIT = 30;

  function validEvent(raw, index = 0) {
    if (!raw || typeof raw !== 'object') return null;
    const date = String(raw.date || '');
    if (!parseDateKey(date)) return null;
    const start = normalizeTime(raw.start);
    const end = normalizeTime(raw.end);
    if (!start || !end) return null;
    if ((toMinutes(end) || 0) <= (toMinutes(start) || 0)) return null;
    const title = String(raw.title || '').trim().slice(0, 80) || '未命名日程';
    const notes = String(raw.notes || '').trim().slice(0, 500);
    const color = COLORS.includes(raw.color) ? raw.color : 'coral';
    const id = raw.id ? String(raw.id).slice(0, 100) : `imported-${Date.now()}-${index}`;
    return { id, title, date, start, end, color, notes };
  }

  function uniqueEvents(list) {
    const seen = new Set();
    return list.map((event, index) => {
      const base = event.id;
      let suffix = index;
      while (seen.has(event.id)) {
        const tail = `-${suffix++}`;
        event = { ...event, id: base.slice(0, 100 - tail.length) + tail };
      }
      seen.add(event.id);
      return event;
    });
  }

  function deepClone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function defaultSettings() {
    return {
      theme: 'auto',
      weekStart: 1,
      defaultDuration: 60,
      view: null
    };
  }

  function loadSettings() {
    const settings = defaultSettings();
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (!raw) return settings;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        if (['light', 'dark', 'auto'].includes(parsed.theme)) settings.theme = parsed.theme;
        if (parsed.weekStart === 0 || parsed.weekStart === 1) settings.weekStart = parsed.weekStart;
        if ([30, 45, 60, 90, 120].includes(Number(parsed.defaultDuration))) settings.defaultDuration = Number(parsed.defaultDuration);
        if (['day', 'week', 'agenda', 'year'].includes(parsed.view)) settings.view = parsed.view;
      }
    } catch (_) { /* use defaults */ }
    return settings;
  }

  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
    } catch (_) {
      Dayflow.main.showToast('设置未能保存，浏览器存储可能已满');
    }
  }

  function courseSeedEvents() {
    const seed = window.__DAYFLOW_COURSE_SEED;
    if (!seed || !Array.isArray(seed.events) || seed.events.length === 0) return null;
    return uniqueEvents(seed.events.map(validEvent).filter(Boolean));
  }

  function seedEvents() {
    const courseEvents = courseSeedEvents();
    if (courseEvents) return courseEvents;
    const monday = startOfWeek(new Date(), 1);
    const day = (offset) => dateKey(addDays(monday, offset));
    return uniqueEvents([
      { id: 'demo-week-plan', title: '周计划梳理', date: day(0), start: '09:00', end: '09:30', color: 'sage', notes: '列出本周最重要的三件事。' },
      { id: 'demo-roadmap', title: '产品路线讨论', date: day(0), start: '14:00', end: '15:30', color: 'sky', notes: '带上上一版路线图和用户反馈。' },
      { id: 'demo-reading', title: '晨间阅读', date: day(1), start: '08:30', end: '09:00', color: 'amber', notes: '《设计中的设计》第三章。' },
      { id: 'demo-training', title: '力量训练', date: day(1), start: '18:30', end: '19:30', color: 'coral', notes: '肩背 + 核心，记得带护腕。' },
      { id: 'demo-standup', title: '团队晨会', date: day(2), start: '09:30', end: '10:00', color: 'sage', notes: '同步本周进度与阻塞项。' },
      { id: 'demo-deepwork', title: '深度工作：交互方案', date: day(2), start: '11:00', end: '12:30', color: 'sky', notes: '关闭通知，完成第一版流程图。' },
      { id: 'demo-review', title: '设计评审', date: day(2), start: '14:00', end: '15:00', color: 'coral', notes: '会议室 A · 带上可点击原型。' },
      { id: 'demo-run', title: '夜跑 5 公里', date: day(2), start: '19:30', end: '20:30', color: 'amber', notes: '沿江路线，配速 6\'30"。' },
      { id: 'demo-interview', title: '客户访谈', date: day(3), start: '10:00', end: '11:30', color: 'violet', notes: '提前 15 分钟检查录音设备。' },
      { id: 'demo-retro', title: '周复盘 & 下周计划', date: day(4), start: '15:00', end: '16:00', color: 'sage', notes: '记录做得好的、可以更好的。' },
      { id: 'demo-exhibition', title: '逛一场展览', date: day(5), start: '10:00', end: '11:30', color: 'sky', notes: '当代艺术馆，新展「缓慢的时间」。' },
      { id: 'demo-next-week', title: '整理收件箱', date: day(7), start: '10:00', end: '10:30', color: 'violet', notes: '清空待办，重新安排优先级。' }
    ]);
  }

  function loadEvents() {
    let raw = null;
    try { raw = localStorage.getItem(EVENTS_KEY); } catch (_) { raw = null; }
    if (raw === null) {
      const seeded = seedEvents();
      try {
        localStorage.setItem(EVENTS_KEY, JSON.stringify(seeded));
        if (courseSeedEvents()) localStorage.setItem(COURSE_SEED_KEY, '1');
      } catch (_) { /* noop */ }
      return seeded;
    }
    try {
      const record = parseEventRecord(raw);
      if (!record) throw new Error('Invalid data');
      const parsed = record.events;
      const clean = parsed.map(validEvent);
      if (parsed.length && clean.every((event) => event === null)) throw new Error('Invalid events');
      let events = uniqueEvents(clean.filter(Boolean));
      const courseEvents = courseSeedEvents();
      if (courseEvents && !localStorage.getItem(COURSE_SEED_KEY)) {
        // 首次升级到课程表版：移除示例日程，保留用户自己创建的日程，再合并课程。
        const custom = events.filter((event) => {
          const id = String(event.id || '');
          return !id.startsWith('demo-') && !id.startsWith('course-');
        });
        events = uniqueEvents(courseEvents.concat(custom));
        try {
          localStorage.setItem(COURSE_SEED_KEY, '1');
          localStorage.setItem(EVENTS_KEY, JSON.stringify({ events, mutationId: record.mutationId }));
        } catch (_) { /* noop */ }
      }
      return events;
    } catch (_) {
      loadWarning = courseSeedEvents()
        ? '本地日程数据损坏，已载入课程表'
        : '本地日程数据损坏，已恢复示例日程';
      const seeded = seedEvents();
      try {
        localStorage.setItem(EVENTS_KEY, JSON.stringify(seeded));
        if (courseSeedEvents()) localStorage.setItem(COURSE_SEED_KEY, '1');
      } catch (_) { /* noop */ }
      return seeded;
    }
  }

  function readEventRecord() {
    try { return localStorage.getItem(EVENTS_KEY); } catch (_) { return null; }
  }

  function parseEventRecord(text) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) {
        const dirty = localStorage.getItem(SYNC_DIRTY_KEY) === '1';
        return { events: parsed, mutationId: dirty ? 'legacy' : null };
      }
      if (!parsed || !Array.isArray(parsed.events)) return null;
      return { events: parsed.events, mutationId: typeof parsed.mutationId === 'string' ? parsed.mutationId : null };
    } catch (_) { return null; }
  }

  function refreshStoredEvents() {
    const current = readEventRecord();
    if (current === lastStoredEvents || current === null) return false;
    const record = parseEventRecord(current);
    if (!record) return false;
    state.events = uniqueEvents(record.events.map(validEvent).filter(Boolean));
    state.eventMutation = record.mutationId;
    lastStoredEvents = current;
    return true;
  }

  function saveEvents(fromSync = false) {
    if (!fromSync) {
      state.eventMutation = makeId();
      Dayflow.sync.markSyncDirty();
    }
    const text = JSON.stringify({ events: state.events, mutationId: state.eventMutation });
    try {
      localStorage.setItem(EVENTS_KEY, text);
      lastStoredEvents = text;
      // The envelope now carries the mutation ID in the same write as the events.
      localStorage.removeItem(SYNC_DIRTY_KEY);
      Dayflow.render.markSaved();
    } catch (_) {
      Dayflow.main.showToast('保存失败：浏览器存储空间可能已满');
    }
  }

  function captureUndo(label) {
    undoStack.push({ label, events: deepClone(state.events) });
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
    updateUndoUI();
  }

  function clearUndoHistory() {
    undoStack = [];
    updateUndoUI();
  }

  function updateUndoUI() {
    if (!Dayflow.dom.el.undoBtn) return;
    const last = undoStack[undoStack.length - 1];
    Dayflow.dom.el.undoBtn.disabled = !last;
    const label = last ? `撤销：${last.label}` : '没有可撤销的操作';
    Dayflow.dom.el.undoBtn.title = last ? `${label}（Ctrl+Z）` : label;
    Dayflow.dom.el.undoBtn.setAttribute('aria-label', label);
  }

  function undoLast() {
    const entry = undoStack.pop();
    if (!entry) {
      Dayflow.main.showToast('没有可撤销的操作');
      updateUndoUI();
      return false;
    }
    state.events = deepClone(entry.events);
    saveEvents();
    Dayflow.render.renderAll();
    updateUndoUI();
    Dayflow.main.hideToast();
    Dayflow.main.showToast(`已撤回：${entry.label}`);
    return true;
  }

  function showUndoToast(message) {
    Dayflow.main.showToast(message, { actionLabel: '撤销', action: undoLast });
  }

  const initialSettings = loadSettings();
  let loadWarning = null;
  const initialEvents = loadEvents();
  let lastStoredEvents = readEventRecord();
  const initialRecord = parseEventRecord(lastStoredEvents);
  const initialAnniversaries = loadAnniversaries();
  const initialCheckIns = loadCheckIns();
  const defaultView = window.__DAYFLOW_COURSE_SEED
    ? 'agenda'
    : (window.matchMedia('(max-width: 760px)').matches ? 'day' : 'week');
  const todayKeyAtStart = dateKey(new Date());
  const state = {
    events: initialEvents,
    eventMutation: initialRecord ? initialRecord.mutationId : null,
    anniversaries: initialAnniversaries,
    checkIns: initialCheckIns,
    settings: initialSettings,
    view: initialSettings.view || defaultView,
    focusDate: startOfDay(new Date()),
    miniMonth: startOfMonth(new Date()),
    yearSelectedKey: todayKeyAtStart
  };
  let undoStack = [];
  Dayflow.store = {
    state, captureUndo, saveEvents, showUndoToast, uniqueEvents, validEvent, saveSettings,
    refreshStoredEvents, clearUndoHistory, undoLast, SYNC_DIRTY_KEY, SETTINGS_KEY, loadSettings,
    EVENTS_KEY, updateUndoUI,
    get loadWarning() { return loadWarning; },
  };
})(globalThis.Dayflow);
