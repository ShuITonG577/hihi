((Dayflow) => {
  'use strict';

  const { resolvedTheme } = Dayflow.render;
  const { el, $$ } = Dayflow.dom;
  const { openEventDialog, openNewEvent, quickDraft } = Dayflow.editor;
  const { dateKey, toMinutes, escapeHtml, pad2, WEEKDAY_CN, isoWeekNumber, lunarLabel, formatRange } = Dayflow.date;
  const { state } = Dayflow.store;

  let pipWindow = null;

  function isPipSupported() {
    return 'documentPictureInPicture' in window;
  }

  async function openPip() {
    if (isPipSupported() && pipWindow && !pipWindow.closed) {
      pipWindow.focus();
      return;
    }
    if (!isPipSupported()) {
      openPopupWindow();
      Dayflow.main.showToast('此浏览器不支持桌面浮窗，已打开独立窗口');
      return;
    }
    try {
      const win = await window.documentPictureInPicture.requestWindow({ width: 356, height: 580 });
      pipWindow = win;
      win.document.title = '时序 · 今日';
      win.document.documentElement.lang = 'zh-CN';
      const meta = win.document.createElement('meta');
      meta.name = 'viewport';
      meta.content = 'width=device-width, initial-scale=1';
      win.document.head.appendChild(meta);
      const link = win.document.createElement('link');
      link.rel = 'stylesheet';
      link.href = new URL('assets/app.css', window.location.href).href;
      win.document.head.appendChild(link);
      win.document.documentElement.dataset.theme = resolvedTheme();
      win.document.body.className = 'pip-body';
      win.addEventListener('pagehide', () => {
        pipWindow = null;
        el.pipBtn.classList.remove('active');
        el.settingsPip.classList.remove('active');
      });
      win.document.addEventListener('click', handlePipClick);
      el.pipBtn.classList.add('active');
      el.settingsPip.classList.add('active');
      renderPip();
      Dayflow.main.showToast('今日日程已放入桌面浮窗，可拖动窗口调整位置');
    } catch (error) {
      openPopupWindow();
      Dayflow.main.showToast('桌面浮窗未能打开，已切换为独立窗口');
    }
  }

  function handlePipClick(event) {
    const eventButton = event.target.closest('[data-pip-id]');
    if (eventButton) {
      const eventId = eventButton.dataset.pipId;
      window.focus();
      openEventDialog(eventId);
      return;
    }
    if (event.target.closest('[data-pip-add]')) {
      window.focus();
      openNewEvent(quickDraft());
      return;
    }
    if (event.target.closest('[data-pip-open]')) {
      window.focus();
    }
  }

  function renderPip() {
    if (!pipWindow || pipWindow.closed) return;
    const doc = pipWindow.document;
    const now = new Date();
    const todayKey = dateKey(now);
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    const events = state.events
      .filter((event) => event.date === todayKey)
      .sort((a, b) => (toMinutes(a.start) - toMinutes(b.start)));
    const next = events.find((event) => (toMinutes(event.end) || 0) > nowMinutes);
    const nextLive = next && (toMinutes(next.start) || 0) <= nowMinutes;
    const previousList = doc.querySelector('.pip-list');
    const scrollTop = previousList ? previousList.scrollTop : 0;
    const focused = doc.activeElement && doc.activeElement.dataset.pipId;
    const nextCardFocused = doc.activeElement && doc.activeElement.classList.contains('pip-next-card');
    const sourceSprite = document.querySelector('.svg-sprite');
    const sprite = sourceSprite ? sourceSprite.outerHTML : '';

    const list = events.length
      ? events.map((event) => {
        const start = toMinutes(event.start) || 0;
        const end = toMinutes(event.end) || 0;
        const live = start <= nowMinutes && end > nowMinutes;
        const past = end <= nowMinutes;
        return `
          <button type="button" class="pip-event color-${event.color}${live ? ' is-now' : ''}${past ? ' is-past' : ''}" data-pip-id="${escapeHtml(event.id)}">
            <span class="bar"></span>
            <span class="time">${escapeHtml(event.start)}</span>
            <span class="title">${escapeHtml(event.title)}</span>
          </button>`;
      }).join('')
      : '';

    doc.body.innerHTML = `
      ${sprite}
      <div class="pip">
        <header class="pip-header">
          <span class="pip-brand"><span class="brand-mark" aria-hidden="true"><svg viewBox="0 0 40 40"><path d="M11 13.5h18M11 20h12M11 26.5h7" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/><circle cx="29" cy="26.5" r="4.2" fill="none" stroke="currentColor" stroke-width="2"/></svg></span>时序</span>
          <span class="pip-clock">${pad2(now.getHours())}:${pad2(now.getMinutes())}</span>
        </header>
        <div class="pip-date-row">
          <span class="pip-day">${now.getDate()}</span>
          <span class="pip-meta"><strong>${WEEKDAY_CN[now.getDay()]} · 今天</strong>${now.getMonth() + 1} 月 · 第 ${isoWeekNumber(now)} 周<br>${escapeHtml(lunarLabel(now, 'full'))}</span>
        </div>
        ${next ? `
          <div class="pip-next">
            <div class="pip-next-label"><span class="status-dot"></span>${nextLive ? '正在进行' : '接下来'}</div>
            <button type="button" class="pip-next-card color-${next.color}" data-pip-id="${escapeHtml(next.id)}">
              <span class="pip-next-title">${escapeHtml(next.title)}</span>
              <span class="pip-next-time">${escapeHtml(formatRange(next.start, next.end))}${next.notes ? ` · ${escapeHtml(next.notes.slice(0, 22))}` : ''}</span>
            </button>
          </div>` : ''}
        <div class="pip-section-head">
          <h3>今日安排</h3>
          <span>${events.length ? `${events.length} 项` : '留白'}</span>
        </div>
        ${events.length
          ? `<div class="pip-list">${list}</div>`
          : `<div class="pip-empty"><svg><use href="#i-spark"/></svg><p>今日留白</p><span>没有安排，也是一种安排。</span></div>`}
        <div class="pip-actions">
          <button type="button" data-pip-add><svg><use href="#i-plus"/></svg>新建</button>
          <button type="button" class="primary" data-pip-open>打开主窗口</button>
        </div>
      </div>`;
    const newList = doc.querySelector('.pip-list');
    if (newList) newList.scrollTop = scrollTop;
    if (focused) {
      const selector = nextCardFocused ? '.pip-next-card' : '.pip-event';
      const matching = $$(selector, doc).find((button) => button.dataset.pipId === focused);
      if (matching) matching.focus({ preventScroll: true });
    }
  }

  function openPopupWindow() {
    const win = window.open(window.location.href, 'dayflow-window', 'popup=yes,width=1240,height=840');
    if (!win) {
      Dayflow.main.showToast('窗口被浏览器拦截，请允许本站弹出窗口');
      return;
    }
    win.focus();
  }

  Dayflow.pip = {
    renderPip, openPip, openPopupWindow,
    get pipWindow() { return pipWindow; },
  };
})(globalThis.Dayflow);
