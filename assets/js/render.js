((Dayflow) => {
  'use strict';

  const { dateKey, lunarYearRangeLabel, solarTermMapForYear, startOfWeek, addDays, isoWeekNumber,
    lunarRangeLabel, WEEKDAY_CN, lunarLabel, isToday, formatMonthDay, eventDuration, formatDurationShort,
    clamp, minutesToTime, lunarYearName, WEEKDAY_SHORT, startOfMonth, escapeHtml, formatDateWithLunar,
    toMinutes, startOfDay, eventStartDate, eventEndDate, sameDay, pad2, formatRange, formatDuration,
    parseDateKey, formatFullDate, lunarMonthLabel } = Dayflow.date;
  const { state } = Dayflow.store;
  const { isNativeApp, nativeBridge, el, $$ } = Dayflow.dom;
  const { anniversaryOccurrencesByDay, anniversaryRuleText, anniversaryAgeText, yearOccurrenceNote } = Dayflow.anniversary;
  const { COLOR_HEX } = Dayflow.config;

  const TABLE_ZOOM_KEY = 'dayflow.table.zoom.v1';
  const TABLE_ZOOM_MIN = 0.6;
  const TABLE_ZOOM_MAX = 2.4;
  let tableZoom = 1;
  try {
    const savedZoom = Number(localStorage.getItem(TABLE_ZOOM_KEY));
    if (Number.isFinite(savedZoom) && savedZoom >= TABLE_ZOOM_MIN && savedZoom <= TABLE_ZOOM_MAX) tableZoom = savedZoom;
  } catch (_) { /* noop */ }
  let pendingScroll = 'auto';
  let pinchState = null;
  let savedTimer = null;
  let lastTodayKey = dateKey(new Date());

  function resolvedTheme() {
    if (state.settings.theme === 'auto') {
      if (isNativeApp && typeof nativeBridge.isSystemDark === 'function') {
        try { return nativeBridge.isSystemDark() ? 'dark' : 'light'; } catch (_) { /* noop */ }
      }
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    return state.settings.theme;
  }

  let appliedTheme = null;

  function applyTheme() {
    const theme = resolvedTheme();
    updateSettingsUI();
    if (appliedTheme === theme) return;
    appliedTheme = theme;
    document.documentElement.dataset.theme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#171613' : '#f2ede4');
    if (el.themeIcon) el.themeIcon.setAttribute('href', theme === 'dark' ? '#i-sun' : '#i-moon');
    if (el.themeBtn) el.themeBtn.title = theme === 'dark' ? '切换到明亮主题' : '切换到深色主题';
    if (Dayflow.pip.pipWindow && !Dayflow.pip.pipWindow.closed) {
      Dayflow.pip.pipWindow.document.documentElement.dataset.theme = theme;
    }
    if (isNativeApp) {
      try { nativeBridge.setTheme(theme === 'dark'); } catch (_) { /* noop */ }
    }
  }

  function updateSettingsUI() {
    $$('#themeOptions button').forEach((button) => {
      button.classList.toggle('active', button.dataset.themeMode === state.settings.theme);
    });
    $$('#weekStartOptions button').forEach((button) => {
      button.classList.toggle('active', Number(button.dataset.weekStart) === state.settings.weekStart);
    });
    if (el.defaultDuration) el.defaultDuration.value = String(state.settings.defaultDuration);
  }

  function renderAll() {
    el.app.dataset.view = state.view;
    renderHeader();
    renderMiniMonth();
    renderUpcoming();
    renderCurrentView();
    Dayflow.pip.renderPip();
    updateViewSwitch();
    updateFootStatus();
    applyTheme();
  }

  function renderHeader() {
    const focus = state.focusDate;
    let title = '';
    let eyebrow = '';
    let sub = '';
    let scope = [];

    if (state.view === 'year') {
      title = `${focus.getFullYear()} 年`;
      const year = focus.getFullYear();
      eyebrow = lunarYearRangeLabel(new Date(year, 0, 1), new Date(year, 11, 31)) || '全年';
      const terms = solarTermMapForYear(year);
      const yearAnniversaries = anniversaryOccurrencesByDay(focus.getFullYear());
      const anniversaryCount = Array.from(yearAnniversaries.values()).reduce((sum, list) => sum + list.length, 0);
      const checkInCount = Object.keys(state.checkIns).filter((key) => key.startsWith(`${focus.getFullYear()}-`)).length;
      sub = `${anniversaryCount} 次纪念日 · ${checkInCount} 次打卡 · ${terms.size} 个节气`;
      if (year === new Date().getFullYear()) scope = [dateKey(new Date())];
      el.prevBtn.setAttribute('aria-label', '上一年');
      el.nextBtn.setAttribute('aria-label', '下一年');
    } else if (state.view === 'week') {
      const start = startOfWeek(focus, state.settings.weekStart);
      const end = addDays(start, 6);
      const sameMonth = start.getMonth() === end.getMonth();
      title = sameMonth
        ? `${start.getMonth() + 1}月 ${start.getDate()}日 — ${end.getDate()}日`
        : `${start.getMonth() + 1}月${start.getDate()}日 — ${end.getMonth() + 1}月${end.getDate()}日`;
      eyebrow = [`${start.getFullYear()}年 · 第 ${isoWeekNumber(addDays(start, 3))} 周`,
        lunarYearRangeLabel(start, end)].filter(Boolean).join(' · ');
      scope = Array.from({ length: 7 }, (_, index) => dateKey(addDays(start, index)));
      const inWeek = scope.includes(dateKey(new Date()));
      sub = `${inWeek ? '本周' : '这一周'} · ${summarize(scope)} · ${lunarRangeLabel(start, end)}`;
      el.prevBtn.setAttribute('aria-label', '上一周');
      el.nextBtn.setAttribute('aria-label', '下一周');
    } else if (state.view === 'day') {
      title = `${focus.getMonth() + 1}月${focus.getDate()}日 ${WEEKDAY_CN[focus.getDay()]} · ${lunarLabel(focus, 'short')}`;
      eyebrow = [`${focus.getFullYear()}年 · 第 ${isoWeekNumber(focus)} 周`,
        lunarYearRangeLabel(focus, focus)].filter(Boolean).join(' · ');
      scope = [dateKey(focus)];
      const dayLabel = isToday(focus) ? '今天' : WEEKDAY_CN[focus.getDay()];
      sub = `${dayLabel} · ${summarize(scope)}`;
      el.prevBtn.setAttribute('aria-label', '前一天');
      el.nextBtn.setAttribute('aria-label', '后一天');
    } else {
      const end = addDays(focus, 13);
      title = '未来十四天';
      eyebrow = `${formatMonthDay(focus)} — ${formatMonthDay(end)} · ${lunarRangeLabel(focus, end)}`;
      scope = Array.from({ length: 14 }, (_, index) => dateKey(addDays(focus, index)));
      sub = `${summarize(scope)}`;
      el.prevBtn.setAttribute('aria-label', '前十四天');
      el.nextBtn.setAttribute('aria-label', '后十四天');
    }

    el.headerEyebrow.textContent = eyebrow;
    el.headerTitle.textContent = title;
    el.headerSub.textContent = sub;
    el.todayBtn.classList.toggle('is-current', scope.includes(dateKey(new Date())));
    document.title = `${title} · 时序 Dayflow`;
  }

  function summarize(keys) {
    const keySet = new Set(keys);
    const list = state.events.filter((event) => keySet.has(event.date));
    if (!list.length) return '没有安排，留白也很好';
    const total = list.reduce((sum, event) => sum + eventDuration(event), 0);
    return `${list.length} 个安排 · ${formatDurationShort(total)}`;
  }

  function updateViewSwitch() {
    $$('.view-switch button').forEach((button) => {
      const active = button.dataset.view === state.view;
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
      if (active && ['day', 'week'].includes(state.view)) el.calViewport.setAttribute('aria-labelledby', button.id);
    });
  }

  function saveTableZoom() {
    try { localStorage.setItem(TABLE_ZOOM_KEY, String(tableZoom)); } catch (_) { /* noop */ }
  }

  function applyTableZoom(value, persist = true, anchor = null) {
    const parsed = Number(value);
    const next = clamp(Number.isFinite(parsed) ? parsed : 1, TABLE_ZOOM_MIN, TABLE_ZOOM_MAX);
    const normalized = Math.round(next * 1000) / 1000;
    const viewport = el.calViewport;
    let restore = null;

    if (anchor && viewport) {
      const rect = viewport.getBoundingClientRect();
      const localX = anchor.clientX - rect.left;
      const localY = anchor.clientY - rect.top;
      const headHeight = el.calHead ? el.calHead.offsetHeight : 0;
      const bodyY = Math.max(0, anchor.scrollTop + localY - headHeight);
      const ratio = normalized / anchor.zoom;
      restore = {
        left: (anchor.scrollLeft + localX) * ratio - localX,
        top: headHeight + bodyY * ratio - localY
      };
    }

    const beforeHeight = viewport ? viewport.scrollHeight : 1;
    const centerRatio = !anchor && viewport && beforeHeight
      ? (viewport.scrollTop + viewport.clientHeight / 2) / beforeHeight
      : 0;
    tableZoom = normalized;
    if (el.calSurface) el.calSurface.style.setProperty('--table-zoom', String(normalized));
    updateEventDensity();
    if (el.zoomValue) el.zoomValue.textContent = `${Math.round(normalized * 100)}%`;
    if (el.zoomOutBtn) el.zoomOutBtn.disabled = normalized <= TABLE_ZOOM_MIN + 0.0001;
    if (el.zoomInBtn) el.zoomInBtn.disabled = normalized >= TABLE_ZOOM_MAX - 0.0001;
    if (persist) saveTableZoom();

    if (!viewport) return;
    if (restore) {
      // 让双指中点下的表格内容保持在手指下方。
      viewport.scrollLeft = Math.max(0, restore.left);
      viewport.scrollTop = Math.max(0, restore.top);
    } else {
      requestAnimationFrame(() => {
        viewport.scrollTop = Math.max(0, centerRatio * viewport.scrollHeight - viewport.clientHeight / 2);
      });
    }
  }

  function touchDistance(a, b) {
    return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  }

  function touchMidpoint(a, b) {
    return {
      clientX: (a.clientX + b.clientX) / 2,
      clientY: (a.clientY + b.clientY) / 2
    };
  }

  function onTablePinchStart(event) {
    if (state.view === 'agenda' || event.touches.length !== 2 || pinchState) return;
    if (Dayflow.drag.dragState) Dayflow.drag.onDragCancel({ pointerId: Dayflow.drag.dragState.pointerId });
    const first = event.touches[0];
    const second = event.touches[1];
    const distance = Math.max(1, touchDistance(first, second));
    const midpoint = touchMidpoint(first, second);
    pinchState = {
      startDistance: distance,
      startZoom: tableZoom,
      anchor: {
        zoom: tableZoom,
        scrollLeft: el.calViewport.scrollLeft,
        scrollTop: el.calViewport.scrollTop,
        clientX: midpoint.clientX,
        clientY: midpoint.clientY
      }
    };
    Dayflow.drag.suppressClick = true;
    event.preventDefault();
  }

  function onTablePinchMove(event) {
    if (!pinchState || event.touches.length < 2) return;
    event.preventDefault();
    const first = event.touches[0];
    const second = event.touches[1];
    const ratio = touchDistance(first, second) / pinchState.startDistance;
    applyTableZoom(pinchState.startZoom * ratio, false, pinchState.anchor);
  }

  function onTablePinchEnd() {
    if (!pinchState) return;
    pinchState = null;
    saveTableZoom();
    window.setTimeout(() => { Dayflow.drag.suppressClick = false; }, 320);
  }

  function renderCurrentView() {
    const agenda = state.view === 'agenda';
    const year = state.view === 'year';
    el.calViewport.hidden = agenda || year;
    el.agendaView.hidden = !agenda;
    el.yearView.hidden = !year;
    if (el.tableZoomControl) el.tableZoomControl.hidden = agenda || year;
    if (agenda) {
      renderAgenda();
      el.agendaView.scrollTop = 0;
    } else if (year) {
      renderYearView();
    } else {
      renderCalendar();
    }
  }

  function updateFootStatus() {
    if (el.footStatus) el.footStatus.textContent = `${state.events.length} 个日程 · 所有更改自动保存`;
  }

  function markSaved() {
    if (!el.footStatus) return;
    el.footStatus.textContent = `${state.events.length} 个日程 · 已保存 ${minutesToTime(new Date().getHours() * 60 + new Date().getMinutes())}`;
    clearTimeout(savedTimer);
    savedTimer = setTimeout(updateFootStatus, 3500);
  }

  function renderMiniMonth() {
    const month = state.miniMonth;
    el.miniMonthTitle.textContent = `${month.getFullYear()} 年 · ${month.getMonth() + 1} 月`;
    el.miniMonthTitle.title = `${lunarYearName(month)} · 回到本月`;

    const weekdays = Array.from({ length: 7 }, (_, index) => WEEKDAY_SHORT[(state.settings.weekStart + index) % 7]);
    el.miniWeekdays.innerHTML = weekdays.map((name) => `<span>${name}</span>`).join('');

    const first = startOfMonth(month);
    const gridStart = startOfWeek(first, state.settings.weekStart);
    const weekSet = new Set();
    if (state.view === 'week') {
      const weekStart = startOfWeek(state.focusDate, state.settings.weekStart);
      for (let i = 0; i < 7; i += 1) weekSet.add(dateKey(addDays(weekStart, i)));
    }
    const selectedKey = state.view === 'year' ? state.yearSelectedKey : dateKey(state.focusDate);
    const todayKey = dateKey(new Date());
    const eventsByDay = groupEventsByDay();
    const html = [];

    for (let index = 0; index < 42; index += 1) {
      const date = addDays(gridStart, index);
      const key = dateKey(date);
      const outside = date.getMonth() !== month.getMonth();
      const eventList = eventsByDay.get(key) || [];
      const classes = ['mini-day'];
      if (outside) classes.push('outside');
      if (key === todayKey) classes.push('today');
      if (key === selectedKey) classes.push('selected');
      if (weekSet.has(key)) classes.push('in-week');
      const dots = eventList.slice(0, 3).map((event) => `<i style="--dot:${COLOR_HEX[event.color] || COLOR_HEX.coral}"></i>`).join('');
      html.push(`
        <button type="button" class="${classes.join(' ')}" data-date="${key}"
          aria-label="${escapeHtml(`${formatDateWithLunar(date)} ${WEEKDAY_CN[date.getDay()]}${eventList.length ? `，${eventList.length} 个日程` : ''}`)}"
          title="${escapeHtml(formatDateWithLunar(date))}"
          aria-current="${key === todayKey ? 'date' : 'false'}">
          <span class="mini-num">${date.getDate()}</span>
          <span class="mini-lunar" aria-hidden="true">${escapeHtml(lunarLabel(date, 'short'))}</span>
          ${dots ? `<span class="mini-dots" aria-hidden="true">${dots}</span>` : ''}
        </button>`);
    }
    el.miniGrid.innerHTML = html.join('');
  }

  function groupEventsByDay() {
    const map = new Map();
    for (const event of state.events) {
      if (!map.has(event.date)) map.set(event.date, []);
      map.get(event.date).push(event);
    }
    for (const list of map.values()) {
      list.sort((a, b) => (toMinutes(a.start) || 0) - (toMinutes(b.start) || 0));
    }
    return map;
  }

  function upcomingEntries(limit = 3) {
    const now = new Date();
    const horizon = addDays(startOfDay(now), 15);
    return state.events
      .map((event) => ({ event, start: eventStartDate(event), end: eventEndDate(event) }))
      .filter((entry) => entry.start && entry.end && entry.end > now && entry.start < horizon)
      .sort((a, b) => a.start - b.start)
      .slice(0, limit);
  }

  function relativeDay(date, now = new Date()) {
    const lunar = lunarLabel(date, 'short');
    if (sameDay(date, now)) return `今天 · ${lunar}`;
    if (sameDay(date, addDays(now, 1))) return `明天 · ${lunar}`;
    return `${date.getMonth() + 1}月${date.getDate()}日 ${WEEKDAY_CN[date.getDay()]} · ${lunar}`;
  }

  function renderUpcoming() {
    const entries = upcomingEntries(3);
    const now = new Date();
    el.upcomingCount.textContent = entries.length ? `未来 14 天` : '';
    if (!entries.length) {
      el.upcomingList.innerHTML = `<div class="up-empty"><strong>近期留白</strong>没有待开始的安排。给自己倒杯茶，或者新建一件事。</div>`;
      return;
    }
    el.upcomingList.innerHTML = entries.map(({ event, start, end }) => {
      const live = start <= now && end > now;
      const when = live
        ? `<span class="live">进行中</span><span>${relativeDay(start, now)}</span>`
        : `<span>${relativeDay(start, now)}</span>`;
      return `
        <button type="button" class="up-item color-${event.color}" data-id="${escapeHtml(event.id)}" title="${escapeHtml(event.title)}">
          <span class="up-bar"></span>
          <span class="up-body">
            <span class="up-when">${when}</span>
            <span class="up-title">${escapeHtml(event.title)}</span>
          </span>
          <span class="up-time">${escapeHtml(event.start.slice(0, 5))}</span>
        </button>`;
    }).join('');
  }

  function visibleDates() {
    if (state.view === 'day') return [startOfDay(state.focusDate)];
    const start = startOfWeek(state.focusDate, state.settings.weekStart);
    return Array.from({ length: 7 }, (_, index) => addDays(start, index));
  }

  function renderCalendar() {
    const dates = visibleDates();
    const count = dates.length;
    el.calSurface.style.setProperty('--days', count);
    el.calSurface.dataset.days = String(count);
    const now = new Date();
    const todayKey = dateKey(now);
    const eventsByDay = groupEventsByDay();
    const headHtml = [];
    const gridHtml = [];

    for (const date of dates) {
      const key = dateKey(date);
      const eventList = eventsByDay.get(key) || [];
      const isCurrent = key === todayKey;
      const weekend = date.getDay() === 0 || date.getDay() === 6;
      const dots = eventList.slice(0, 3).map((event) => `<i style="--dot:${COLOR_HEX[event.color] || COLOR_HEX.coral}"></i>`).join('');
      headHtml.push(`
        <button type="button" class="day-head${isCurrent ? ' today' : ''}${weekend ? ' is-weekend' : ''}" data-date="${key}"
          aria-label="${escapeHtml(`${formatDateWithLunar(date)} ${WEEKDAY_CN[date.getDay()]}${isCurrent ? '，今天' : ''}，${eventList.length} 个日程，点击查看单日`)}">
          <span class="weekday">${WEEKDAY_CN[date.getDay()]}</span>
          <span class="date-num">${date.getDate()}</span>
          <span class="day-lunar">${escapeHtml(lunarLabel(date, 'monthDay'))}</span>
          <span class="head-event-dots" aria-hidden="true">${dots}</span>
        </button>`);

      const positioned = layoutEvents(eventList);
      const eventHtml = positioned.map(({ event, lane, lanes }) => renderEventCard(event, lane, lanes)).join('');
      const nowLine = isCurrent
        ? `<div class="now-line" data-time="${minutesToTime(now.getHours() * 60 + now.getMinutes())}" style="top:${((now.getHours() * 60 + now.getMinutes()) / 1440 * 100).toFixed(4)}%"></div>`
        : '';
      gridHtml.push(`
        <div class="day-col${isCurrent ? ' today' : ''}${weekend ? ' weekend' : ''}" data-date="${key}"
          role="group" aria-label="${escapeHtml(`${formatDateWithLunar(date)} ${WEEKDAY_CN[date.getDay()]}，${eventList.length} 个日程`)}">
          ${eventHtml}
          ${nowLine}
        </div>`);
    }

    el.headDays.innerHTML = headHtml.join('');
    el.dayGrid.innerHTML = gridHtml.join('');
    updateEventDensity();
    renderTimeRuler();

    if (pendingScroll) {
      const mode = pendingScroll;
      pendingScroll = null;
      requestAnimationFrame(() => scrollCalendarTo(mode));
    }
  }

  function renderTimeRuler() {
    const labels = [];
    for (let hour = 0; hour < 24; hour += 1) {
      const top = hour === 0 ? 6 : (hour / 24) * 100;
      labels.push(`<span style="top:${hour === 0 ? '6px' : `${(hour / 24 * 100).toFixed(4)}%`}">${pad2(hour)}:00</span>`);
    }
    el.timeRuler.innerHTML = labels.join('');
  }

  function layoutEvents(events) {
    const sorted = events
      .slice()
      .sort((a, b) => (toMinutes(a.start) - toMinutes(b.start)) || (toMinutes(b.end) - toMinutes(a.end)));
    const result = [];
    let cluster = [];
    let clusterEnd = -1;

    const flush = () => {
      if (!cluster.length) return;
      const laneEnds = [];
      for (const event of cluster) {
        const start = toMinutes(event.start);
        const end = toMinutes(event.end);
        let lane = laneEnds.findIndex((laneEnd) => laneEnd <= start);
        if (lane === -1) {
          lane = laneEnds.length;
          laneEnds.push(end);
        } else {
          laneEnds[lane] = end;
        }
        result.push({ event, lane, lanes: laneEnds.length, pending: true });
      }
      const laneCount = laneEnds.length;
      for (const item of result) {
        if (item.pending) {
          item.lanes = laneCount;
          item.pending = false;
        }
      }
      cluster = [];
      clusterEnd = -1;
    };

    for (const event of sorted) {
      const start = toMinutes(event.start);
      const end = toMinutes(event.end);
      if (cluster.length && start >= clusterEnd) flush();
      cluster.push(event);
      clusterEnd = Math.max(clusterEnd, end);
    }
    flush();
    return result;
  }

  function updateEventDensity() {
    const hour = Number.parseFloat(getComputedStyle(el.calSurface).getPropertyValue('--hour-h')) || 64;
    const title = Math.max(12, 12 * tableZoom) * 1.3;
    const secondary = Math.max(10, 10 * tableZoom) * 1.35;
    for (const card of $$('.event', el.dayGrid)) {
      const minutes = Number(card.dataset.minutes);
      const height = minutes * hour * tableZoom / 60;
      card.classList.toggle('is-short', height < 8 + title + secondary);
      card.classList.toggle('is-compact', height < 12 + title + 2 * secondary);
    }
  }

  function renderEventCard(event, lane, lanes) {
    const start = toMinutes(event.start);
    const end = toMinutes(event.end);
    const duration = end - start;
    const top = start / 1440 * 100;
    const height = Math.max(0.55, duration / 1440 * 100);
    const laneWidth = 100 / lanes;
    const classes = ['event', `color-${event.color}`];
    if (duration <= 30) classes.push('is-tiny');
    if (lanes > 1) classes.push('is-narrow');
    if (Dayflow.drag.clipboard && Dayflow.drag.clipboard.mode === 'cut' && Dayflow.drag.clipboard.id === event.id) classes.push('is-cut');
    const label = `${event.start} 到 ${event.end}，${event.title}${event.notes ? `，备注：${event.notes}` : ''}，点击编辑`;
    return `
      <button type="button" class="${classes.join(' ')}" data-id="${escapeHtml(event.id)}" data-minutes="${duration}" draggable="false"
        style="top:${top.toFixed(4)}%;height:${height.toFixed(4)}%;left:calc(${(lane * laneWidth).toFixed(4)}% + 3px);width:calc(${laneWidth.toFixed(4)}% - 6px)"
        aria-label="${escapeHtml(label)}" title="${escapeHtml(`${event.title}\n${formatRange(event.start, event.end)}${event.notes ? `\n${event.notes}` : ''}`)}">
        <span class="event-time">${escapeHtml(formatRange(event.start, event.end))}</span>
        <span class="event-title">${escapeHtml(event.title)}</span>
        ${event.notes ? `<span class="event-note">${escapeHtml(event.notes)}</span>` : ''}
        <span class="event-resize event-resize-start" data-resize="start" aria-hidden="true"></span>
        <span class="event-resize event-resize-end" data-resize="end" aria-hidden="true"></span>
      </button>`;
  }

  function scrollCalendarTo(mode = 'auto') {
    if (state.view === 'agenda' || state.view === 'year') return;
    const viewport = el.calViewport;
    const grid = el.dayGrid;
    if (!viewport || !grid) return;
    const gridHeight = grid.offsetHeight || 24 * 64;
    const now = new Date();
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    const todayKey = dateKey(now);
    const visibleKeys = visibleDates().map(dateKey);
    let targetMinute = 7 * 60;

    if (mode === 'auto' && visibleKeys.includes(todayKey)) {
      targetMinute = clamp(nowMinutes - 90, 0, 1440);
    }

    const header = el.calHead ? el.calHead.offsetHeight : 73;
    const target = header + (targetMinute / 1440) * gridHeight - Math.min(60, viewport.clientHeight * 0.08);
    viewport.scrollTop = clamp(target, 0, Math.max(0, viewport.scrollHeight - viewport.clientHeight));

    if (visibleKeys.length > 1 && viewport.clientWidth < 760) {
      const focusKey = dateKey(state.focusDate);
      const col = el.dayGrid.querySelector(`.day-col[data-date="${focusKey}"]`);
      if (col) {
        viewport.scrollLeft = Math.max(0, col.offsetLeft - 18);
      }
    }
  }

  function updateNowIndicator() {
    const now = new Date();
    const todayKey = dateKey(now);
    if (todayKey !== lastTodayKey) {
      lastTodayKey = todayKey;
      renderAll();
      return;
    }
    const minutes = now.getHours() * 60 + now.getMinutes();
    const top = (minutes / 1440 * 100).toFixed(4);
    $$('.now-line').forEach((line) => {
      line.style.top = `${top}%`;
      line.dataset.time = minutesToTime(minutes);
    });
    $$('.day-col[data-date="' + todayKey + '"]').forEach((col) => {
      if (!col.querySelector('.now-line') && !Dayflow.drag.dragState) {
        const line = document.createElement('div');
        line.className = 'now-line';
        line.dataset.time = minutesToTime(minutes);
        line.style.top = `${top}%`;
        col.appendChild(line);
      }
    });
  }

  function renderAgenda() {
    const start = state.focusDate;
    const dates = Array.from({ length: 14 }, (_, index) => addDays(start, index));
    const keySet = new Set(dates.map(dateKey));
    const list = state.events.filter((event) => keySet.has(event.date));
    const totalMinutes = list.reduce((sum, event) => sum + eventDuration(event), 0);
    const eventsByDay = groupEventsByDay();
    const now = new Date();
    const todayKey = dateKey(now);
    const rows = [];

    for (const date of dates) {
      const key = dateKey(date);
      const events = eventsByDay.get(key) || [];
      if (!events.length && key !== todayKey) continue;
      const duration = events.reduce((sum, event) => sum + eventDuration(event), 0);
      const eventRows = events.length
        ? events.map((event) => `
          <button type="button" class="agenda-event color-${event.color}" data-id="${escapeHtml(event.id)}">
            <span class="agenda-bar"></span>
            <span class="agenda-time">${escapeHtml(event.start)}<br><small style="color:var(--muted);font-size:8.5px">${escapeHtml(event.end)}</small></span>
            <span class="agenda-body">
              <span class="agenda-title">${escapeHtml(event.title)}</span>
              ${event.notes ? `<span class="agenda-note">${escapeHtml(event.notes)}</span>` : ''}
            </span>
            <span class="agenda-duration">${formatDuration(eventDuration(event))}</span>
          </button>`).join('')
        : `<div class="agenda-empty-day">今天没有安排。留白，也是一种计划。</div>`;

      rows.push(`
        <section class="agenda-day${key === todayKey ? ' is-today' : ''}">
          <div class="agenda-date">
            <span class="dow">${WEEKDAY_CN[date.getDay()]}</span>
            <div class="dnum">${date.getDate()}<small>${date.getMonth() + 1}月</small></div>
            <span class="agenda-lunar">${escapeHtml(lunarLabel(date, 'full'))}</span>
            ${key === todayKey ? '<span class="today-tag">今天</span>' : ''}
            ${events.length ? `<div style="margin-top:7px;color:var(--muted);font-size:8.5px">${formatDurationShort(duration)}</div>` : ''}
          </div>
          <div class="agenda-events">${eventRows}</div>
        </section>`);
    }

    const summary = `
      <div class="agenda-summary">
        <div>
          <h2>${formatMonthDay(start)} 起 <small class="agenda-lunar-title">${escapeHtml(lunarLabel(start, 'short'))}</small></h2>
          <p>${list.length ? `共 ${list.length} 个安排，慢慢来，比较快。` : '接下来的两周还没有安排。'}</p>
        </div>
        <div class="agenda-total"><strong>${list.length}</strong><span>个安排 · ${formatDurationShort(totalMinutes)}</span></div>
      </div>`;

    if (!list.length) {
      el.agendaView.innerHTML = `<div class="agenda-inner">${summary}
        <div class="agenda-blank">
          <svg><use href="#i-spark"/></svg>
          <h3>未来是一张白纸</h3>
          <p>先放下一件真正重要的事。日程不必填满，留白也是计划的一部分。</p>
          <button class="btn primary" type="button" data-agenda-new><svg><use href="#i-plus"/></svg>新建日程</button>
        </div>
      </div>`;
      return;
    }

    el.agendaView.innerHTML = `<div class="agenda-inner">${summary}${rows.join('')}</div>`;
  }

  function renderYearDetail(date, anniversaries, term, events) {
    const key = dateKey(date);
    const checkIn = state.checkIns[key];
    const rows = anniversaries.length
      ? anniversaries.map((entry) => `
        <button type="button" class="year-anniv-row color-${entry.anniversary.color}" data-year-anniv-id="${escapeHtml(entry.anniversary.id)}">
          <span class="year-anniv-dot"></span>
          <span class="year-anniv-main">
            <strong>${escapeHtml(entry.anniversary.title)}</strong>
            <small>${escapeHtml([anniversaryRuleText(entry.anniversary), anniversaryAgeText(entry.anniversary, entry), yearOccurrenceNote(entry)].filter(Boolean).join(' · '))}</small>
            ${entry.anniversary.notes ? `<small class="year-anniv-note">${escapeHtml(entry.anniversary.notes)}</small>` : ''}
          </span>
          <svg><use href="#i-arrow"/></svg>
        </button>`).join('')
      : '<p class="year-detail-empty">这一天还没有纪念日。</p>';
    return `
      <aside class="year-detail" aria-label="选中日期详情">
        <h3>${date.getMonth() + 1}月${date.getDate()}日 <small>${WEEKDAY_CN[date.getDay()]}</small></h3>
        <p class="year-detail-lunar">${escapeHtml(lunarLabel(date, 'full'))}</p>
        ${term ? `<p class="year-detail-term"><span>节气</span>${escapeHtml(term.name)}</p>` : ''}
        <div class="year-detail-section">
          <div class="year-detail-head"><span>纪念日</span><button type="button" class="link-button" data-year-add-anniv>新建</button></div>
          ${rows}
        </div>
        <div class="year-detail-section">
          <div class="year-detail-head"><span>打卡</span><span class="year-detail-status">${checkIn ? '已打卡' : '未打卡'}</span></div>
          <button type="button" class="year-checkin-btn${checkIn ? ' is-on' : ''}" data-year-checkin>
            <svg><use href="#i-check"/></svg>
            <span>${checkIn ? '取消这一天的打卡' : '为这一天打卡'}</span>
          </button>
          ${checkIn ? `<small class="year-checkin-time">记录于 ${minutesToTime(new Date(checkIn.at).getHours() * 60 + new Date(checkIn.at).getMinutes())}</small>
            <label class="year-checkin-note">打卡备注
              <input type="text" maxlength="120" data-year-checkin-note value="${escapeHtml(checkIn.note)}" placeholder="添加简短备注">
            </label>` : ''}
        </div>
        <div class="year-detail-section">
          <div class="year-detail-head"><span>日程</span><span class="year-detail-status">${events.length} 项</span></div>
          ${events.length ? `<div class="year-detail-events">${events.map((event) => `<button type="button" class="year-event-row color-${event.color}" data-year-event-id="${escapeHtml(event.id)}"><span>${escapeHtml(event.start)}</span>${escapeHtml(event.title)}</button>`).join('')}</div>` : '<p class="year-detail-empty">这一天没有日程。</p>'}
        </div>
        <div class="year-detail-actions">
          <button type="button" class="btn ghost" data-year-open-day>查看当天</button>
          <button type="button" class="btn primary" data-year-add-anniv><svg><use href="#i-plus"/></svg>纪念日</button>
        </div>
      </aside>`;
  }

  function renderYearView() {
    const year = state.focusDate.getFullYear();
    const today = new Date();
    const todayKey = dateKey(today);
    let selectedKey = state.yearSelectedKey;
    if (!selectedKey || !selectedKey.startsWith(`${year}-`)) {
      selectedKey = today.getFullYear() === year ? todayKey : `${year}-01-01`;
    }
    let selectedDate = parseDateKey(selectedKey);
    if (!selectedDate) {
      selectedKey = `${year}-01-01`;
      selectedDate = parseDateKey(selectedKey);
    }
    state.yearSelectedKey = selectedKey;

    const anniversariesByDay = anniversaryOccurrencesByDay(year);
    const terms = solarTermMapForYear(year);
    const eventsByDay = groupEventsByDay();
    const months = [];

    for (let month = 0; month < 12; month += 1) {
      const first = new Date(year, month, 1, 12, 0, 0, 0);
      const offset = (first.getDay() - state.settings.weekStart + 7) % 7;
      const gridStart = addDays(first, -offset);
      const weekdays = Array.from({ length: 7 }, (_, index) => WEEKDAY_SHORT[(state.settings.weekStart + index) % 7]);
      const cells = [];
      for (let index = 0; index < 42; index += 1) {
        const date = addDays(gridStart, index);
        if (date.getMonth() !== month) {
          cells.push('<span class="year-day is-blank" aria-hidden="true"></span>');
          continue;
        }
        const key = dateKey(date);
        const term = terms.get(key);
        const dayAnniversaries = anniversariesByDay.get(key) || [];
        const dayEvents = eventsByDay.get(key) || [];
        const checkIn = state.checkIns[key];
        const classes = ['year-day'];
        if (key === todayKey) classes.push('is-today');
        if (key === selectedKey) classes.push('is-selected');
        if (term) classes.push('has-term');
        if (dayAnniversaries.length) classes.push('has-anniv');
        if (checkIn) classes.push('has-checkin');
        const marks = [];
        if (term) marks.push(`<i class="yd-term">${escapeHtml(term.name)}</i>`);
        if (dayAnniversaries.length) {
          const color = COLOR_HEX[dayAnniversaries[0].anniversary.color] || COLOR_HEX.coral;
          marks.push(`<i class="yd-anniv" style="--dot:${color}" title="${escapeHtml(dayAnniversaries.map((entry) => entry.anniversary.title).join('、'))}">${dayAnniversaries.length > 1 ? dayAnniversaries.length : ''}</i>`);
        }
        if (checkIn) marks.push('<i class="yd-check" aria-label="已打卡">✓</i>');
        if (dayEvents.length) marks.push('<i class="yd-event" aria-hidden="true"></i>');
        const details = [
          formatFullDate(date),
          WEEKDAY_CN[date.getDay()],
          lunarLabel(date, 'full'),
          term ? `节气 ${term.name}` : '',
          dayAnniversaries.length ? `纪念日：${dayAnniversaries.map((entry) => entry.anniversary.title).join('、')}` : '',
          checkIn ? '已打卡' : '',
          dayEvents.length ? `${dayEvents.length} 个日程` : ''
        ].filter(Boolean).join('，');
        cells.push(`
          <button type="button" class="${classes.join(' ')}" data-year-date="${key}" aria-label="${escapeHtml(details)}" aria-pressed="${key === selectedKey}">
            <span class="yd-top"><b>${date.getDate()}</b><span class="yd-lunar">${escapeHtml(lunarLabel(date, 'short'))}</span></span>
            <span class="yd-marks">${marks.join('')}</span>
          </button>`);
      }
      months.push(`
        <section class="year-month" aria-label="${year} 年 ${month + 1} 月">
          <header class="year-month-head">
            <h3>${month + 1} 月</h3>
            <span>${escapeHtml(lunarMonthLabel(first))}</span>
          </header>
          <div class="year-weekdays" aria-hidden="true">${weekdays.map((name) => `<span>${name}</span>`).join('')}</div>
          <div class="year-days">${cells.join('')}</div>
        </section>`);
    }

    const selectedAnniversaries = anniversariesByDay.get(selectedKey) || [];
    const selectedTerm = terms.get(selectedKey);
    const scrollTop = el.yearView.scrollTop;
    el.yearView.innerHTML = `
      <div class="year-inner">
        <div class="year-legend">
          <span><i class="legend-term"></i>节气</span>
          <span><i class="legend-anniv"></i>纪念日</span>
          <span><i class="legend-check">✓</i>打卡</span>
          <span><i class="legend-event"></i>日程</span>
          <span class="year-hint">点日期查看农历、纪念日与打卡</span>
        </div>
        <div class="year-layout">
          <div class="year-months">${months.join('')}</div>
          ${renderYearDetail(selectedDate, selectedAnniversaries, selectedTerm, eventsByDay.get(selectedKey) || [])}
        </div>
      </div>`;
    el.yearView.scrollTop = scrollTop;
  }

  Dayflow.render = {
    markSaved, renderAll, resolvedTheme, visibleDates, applyTheme, updateSettingsUI, renderMiniMonth,
    renderYearView, applyTableZoom, onTablePinchStart, onTablePinchMove, onTablePinchEnd, TABLE_ZOOM_KEY,
    updateNowIndicator, renderUpcoming,
    get pendingScroll() { return pendingScroll; },
    set pendingScroll(value) { pendingScroll = value; },
    get pinchState() { return pinchState; },
    get tableZoom() { return tableZoom; },
  };
})(globalThis.Dayflow);
