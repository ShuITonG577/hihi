((Dayflow) => {
  'use strict';

  const { clamp, escapeHtml, toMinutes, formatMonthDay, parseDateKey, lunarLabel, minutesToTime, makeId,
    eventDuration, snapMinutes, formatRange, WEEKDAY_CN } = Dayflow.date;
  const { el, $$ } = Dayflow.dom;
  const { renderAll } = Dayflow.render;
  const { captureUndo, state, saveEvents, showUndoToast } = Dayflow.store;

  const DETENT_STEP = 5;
  const LONG_PRESS_MS = 520;

  function detentMinute(value, drag, key, feedback = pulseDetent) {
    const raw = clamp(value, 0, 1439);
    const rounded = Math.round(raw);
    const nearest = Math.round(raw / DETENT_STEP) * DETENT_STEP;
    const previous = drag.detentKey === key ? drag.detentRaw : raw;
    drag.detentKey = key;
    drag.detentRaw = raw;
    const strong = nearest % 10 === 0;
    const hold = strong ? 0.30 : 0.18;
    const inBand = nearest <= 1435 && Math.abs(raw - nearest) <= 0.5 + hold;
    const crossed = raw > previous ? Math.floor(raw / DETENT_STEP) * DETENT_STEP
      : Math.ceil(raw / DETENT_STEP) * DETENT_STEP;
    const passed = crossed <= 1435 && (raw > previous ? crossed > previous : crossed < previous);
    const tick = inBand ? nearest : passed ? crossed : null;
    if (tick !== null && drag.detentToken !== tick) feedback(drag, tick % 10 === 0);
    drag.detentToken = tick;
    return inBand ? nearest : rounded;
  }

  function pulseDetent(drag, strong) {
    try {
      if (navigator.vibrate) navigator.vibrate(strong ? 18 : 9);
    } catch (_) { /* noop */ }
    const node = drag.ghost || drag.card;
    if (!node) return;
    const time = node.querySelector('.event-time');
    const target = time && getComputedStyle(time).display !== 'none'
      ? time
      : node.querySelector('.event-title');
    if (!target) return;
    target.classList.remove('detent-pulse', 'detent-strong');
    void target.offsetWidth;
    target.classList.add('detent-pulse');
    if (strong) target.classList.add('detent-strong');
    clearTimeout(drag.detentTimer);
    drag.detentTimer = window.setTimeout(() => {
      target.classList.remove('detent-pulse', 'detent-strong');
    }, 300);
  }

  let dragState = null;
  let suppressClick = false;
  let clipboard = null;
  let contextMenuItems = [];

  function clearLongPress(drag) {
    if (!drag) return;
    if (drag.longPressTimer) clearTimeout(drag.longPressTimer);
    drag.longPressTimer = null;
  }

  function startLongPress(drag, callback) {
    clearLongPress(drag);
    drag.longPressTimer = window.setTimeout(() => {
      if (!dragState || dragState !== drag || drag.started) return;
      drag.longPressTimer = null;
      callback();
    }, LONG_PRESS_MS);
  }

  function hideContextMenu() {
    if (!el.contextMenu) return;
    el.contextMenu.hidden = true;
    el.contextMenu.classList.remove('open');
    contextMenuItems = [];
  }

  function openContextMenu(clientX, clientY, items) {
    if (!items.length) return;
    contextMenuItems = items;
    el.contextMenu.innerHTML = items.map((item, index) => `
      <button type="button" role="menuitem" data-menu-index="${index}">
        <span>${escapeHtml(item.label)}</span>
        ${item.hint ? `<small>${escapeHtml(item.hint)}</small>` : ''}
      </button>`).join('');
    el.contextMenu.hidden = false;
    el.contextMenu.style.left = '0px';
    el.contextMenu.style.top = '0px';
    requestAnimationFrame(() => {
      if (el.contextMenu.hidden) return;
      const rect = el.contextMenu.getBoundingClientRect();
      el.contextMenu.style.left = `${clamp(clientX, 8, window.innerWidth - rect.width - 8)}px`;
      el.contextMenu.style.top = `${clamp(clientY, 8, window.innerHeight - rect.height - 8)}px`;
      el.contextMenu.classList.add('open');
    });
  }

  function setClipboard(item, mode) {
    if (!item) return;
    clipboard = {
      mode,
      id: item.id,
      data: { ...item }
    };
    hideContextMenu();
    renderAll();
    if (mode === 'cut') {
      Dayflow.main.showToast(`已剪切「${item.title}」 · 长按空白时间粘贴`, {
        actionLabel: '取消',
        action: () => {
          clipboard = null;
          renderAll();
        }
      });
    } else {
      Dayflow.main.showToast(`已复制「${item.title}」 · 长按空白时间粘贴`);
    }
  }

  function pasteClipboard(date, startMinutes) {
    if (!clipboard) return;
    const source = clipboard.data;
    const duration = Math.max(1, (toMinutes(source.end) || 0) - (toMinutes(source.start) || 0));
    const start = clamp(Math.round(startMinutes), 0, 1439 - duration);
    const end = Math.min(1439, start + duration);
    const label = `${formatMonthDay(parseDateKey(date))} ${lunarLabel(parseDateKey(date), 'short')} ${minutesToTime(start)}`;
    hideContextMenu();
    if (clipboard.mode === 'copy') {
      captureUndo('复制日程');
      state.events.push({
        ...source,
        id: makeId(),
        date,
        start: minutesToTime(start),
        end: minutesToTime(end)
      });
      saveEvents();
      renderAll();
      showUndoToast(`已复制到 ${label}`);
    } else {
      const item = state.events.find((entry) => entry.id === clipboard.id);
      if (!item) {
        clipboard = null;
        renderAll();
        Dayflow.main.showToast('原日程已不存在，剪切已取消');
        return;
      }
      captureUndo('剪切日程');
      item.date = date;
      item.start = minutesToTime(start);
      item.end = minutesToTime(end);
      clipboard = null;
      saveEvents();
      renderAll();
      showUndoToast(`已剪切到 ${label}`);
    }
  }

  function openEventActionMenu(item, clientX, clientY) {
    const items = [
      {
        label: '复制日程',
        hint: '保留原日程，粘贴一份副本',
        action: () => setClipboard(item, 'copy')
      },
      {
        label: '剪切日程',
        hint: '长按空白时间移动到这里',
        action: () => setClipboard(item, 'cut')
      }
    ];
    if (clipboard && clipboard.mode === 'cut' && clipboard.id === item.id) {
      items.push({
        label: '取消剪切',
        hint: '恢复原日程外观',
        action: () => {
          clipboard = null;
          hideContextMenu();
          renderAll();
        }
      });
    }
    openContextMenu(clientX, clientY, items);
  }

  function openPasteMenu(date, startMinutes, clientX, clientY) {
    if (!clipboard) return;
    const time = minutesToTime(startMinutes);
    openContextMenu(clientX, clientY, [{
      label: clipboard.mode === 'cut' ? '剪切到这里' : '粘贴到这里',
      hint: `${formatMonthDay(parseDateKey(date))} ${time}`,
      action: () => pasteClipboard(date, startMinutes)
    }]);
  }

  function onDayGridPointerDown(event) {
    if (Dayflow.render.pinchState || dragState) return;
    if (event.isPrimary === false) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const resizeHandle = event.target.closest('[data-resize]');
    if (resizeHandle) {
      const card = resizeHandle.closest('.event');
      if (card) beginResize(event, card, resizeHandle.dataset.resize);
      return;
    }
    const eventCard = event.target.closest('.event');
    if (eventCard) {
      beginMove(event, eventCard);
      return;
    }
    const col = event.target.closest('.day-col');
    if (col) beginCreate(event, col);
  }

  function beginMove(event, card) {
    const item = state.events.find((entry) => entry.id === card.dataset.id);
    if (!item) return;
    const rect = card.getBoundingClientRect();
    dragState = {
      mode: 'move',
      pointerId: event.pointerId,
      id: item.id,
      startX: event.clientX,
      startY: event.clientY,
      grabOffsetY: event.clientY - rect.top,
      card,
      started: false,
      ghost: null,
      duration: eventDuration(item),
      target: null,
      detentToken: null,
      detentTimer: null,
      longPressTimer: null,
      origin: { ...item }
    };
    startLongPress(dragState, () => {
      const snapshot = dragState;
      onDragCancel({ pointerId: snapshot.pointerId });
      suppressClick = true;
      try { if (navigator.vibrate) navigator.vibrate(12); } catch (_) { /* noop */ }
      openEventActionMenu(item, event.clientX, event.clientY);
      window.setTimeout(() => { suppressClick = false; }, 420);
    });
    attachDragListeners(event.target);
  }

  function beginResize(event, card, edge = 'end') {
    const item = state.events.find((entry) => entry.id === card.dataset.id);
    if (!item) return;
    event.preventDefault();
    event.stopPropagation();
    const startMinutes = toMinutes(item.start) || 0;
    const endMinutes = Math.max(startMinutes + 1, toMinutes(item.end) || startMinutes + 1);
    dragState = {
      mode: 'resize',
      edge: edge === 'start' ? 'start' : 'end',
      pointerId: event.pointerId,
      id: item.id,
      startX: event.clientX,
      startY: event.clientY,
      scrollTop: el.calViewport.scrollTop,
      card,
      started: false,
      startMinutes,
      endMinutes,
      originalStart: startMinutes,
      originalEnd: endMinutes,
      columnHeight: card.parentElement.getBoundingClientRect().height,
      detentToken: null,
      detentTimer: null,
      origin: { ...item }
    };
    attachDragListeners(event.target);
  }

  function beginCreate(event, col) {
    const rect = col.getBoundingClientRect();
    const rawMinutes = ((event.clientY - rect.top) / rect.height) * 1440;
    const anchor = clamp(snapMinutes(rawMinutes), 0, 1438);
    dragState = {
      mode: 'create',
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      startX: event.clientX,
      startY: event.clientY,
      col,
      date: col.dataset.date,
      anchor,
      started: false,
      ghost: null,
      draft: null,
      longPressTimer: null
    };
    if (clipboard) {
      startLongPress(dragState, () => {
        const snapshot = dragState;
        onDragCancel({ pointerId: snapshot.pointerId });
        suppressClick = true;
        try { if (navigator.vibrate) navigator.vibrate(10); } catch (_) { /* noop */ }
        openPasteMenu(snapshot.date, snapshot.anchor, event.clientX, event.clientY);
        window.setTimeout(() => { suppressClick = false; }, 420);
      });
    }
    attachDragListeners(event.target);
  }

  function attachDragListeners(target) {
    try {
      target.setPointerCapture(dragState.pointerId);
      dragState.capture = target;
    } catch (_) { /* fall back to document events */ }
    document.addEventListener('pointermove', onDragMove, { passive: false });
    document.addEventListener('pointerup', onDragEnd);
    document.addEventListener('pointercancel', onDragCancel);
    document.addEventListener('lostpointercapture', onDragCancel);
    window.addEventListener('blur', onDragCancel);
  }

  function detachDragListeners(drag) {
    document.removeEventListener('pointermove', onDragMove);
    document.removeEventListener('pointerup', onDragEnd);
    document.removeEventListener('pointercancel', onDragCancel);
    document.removeEventListener('lostpointercapture', onDragCancel);
    window.removeEventListener('blur', onDragCancel);
    clearTimeout(drag.detentTimer);
    if (drag.capture && drag.capture.hasPointerCapture(drag.pointerId)) {
      drag.capture.releasePointerCapture(drag.pointerId);
    }
  }

  function onDragMove(event) {
    if (!dragState || event.pointerId !== dragState.pointerId) return;
    const dx = event.clientX - dragState.startX;
    const dy = event.clientY - dragState.startY;
    if (dragState.longPressTimer && Math.hypot(dx, dy) > 6) clearLongPress(dragState);

    if (dragState.mode === 'create') {
      // 触屏上的拖动用于滚动日历；点按新建即可，避免误触。
      if (dragState.pointerType !== 'mouse') return;
      if (!dragState.started) {
        if (Math.hypot(dx, dy) < 7) return;
        dragState.started = true;
        dragState.ghost = document.createElement('span');
        dragState.ghost.className = 'place-ghost';
        dragState.col.appendChild(dragState.ghost);
      }
      event.preventDefault();
      maybeAutoScroll(event.clientY);
      const rect = dragState.col.getBoundingClientRect();
      const current = clamp(snapMinutes(((event.clientY - rect.top) / rect.height) * 1440), 0, 1439);
      let start = Math.min(dragState.anchor, current);
      let end = Math.max(dragState.anchor, current);
      if (end - start < 1) end = Math.min(1439, start + 1);
      if (end - start < 1) start = Math.max(0, end - 1);
      dragState.draft = {
        date: dragState.date,
        start: minutesToTime(start),
        end: minutesToTime(end)
      };
      dragState.ghost.style.top = `${start / 1440 * 100}%`;
      dragState.ghost.style.height = `${Math.max(0.45, (end - start) / 1440 * 100)}%`;
      dragState.ghost.textContent = formatRange(minutesToTime(start), minutesToTime(end));
      return;
    }

    if (dragState.mode === 'move') {
      if (!dragState.started) {
        if (Math.hypot(dx, dy) < 5) return;
        dragState.started = true;
        suppressClick = true;
        const rect = dragState.card.getBoundingClientRect();
        const ghost = dragState.card.cloneNode(true);
        ghost.classList.add('drag-ghost');
        ghost.style.width = `${rect.width}px`;
        ghost.style.height = `${rect.height}px`;
        ghost.style.left = `${rect.left}px`;
        ghost.style.top = `${rect.top}px`;
        document.body.appendChild(ghost);
        dragState.ghost = ghost;
        dragState.card.classList.add('is-dragging');
      }
      event.preventDefault();
      maybeAutoScroll(event.clientY);
      const target = resolveMoveTarget(event.clientX, event.clientY);
      if (!target) return;
      dragState.target = target;
      const colRect = target.col.getBoundingClientRect();
      const top = colRect.top + (target.start / 1440) * colRect.height;
      dragState.ghost.style.left = `${colRect.left + 3}px`;
      dragState.ghost.style.top = `${top}px`;
      dragState.ghost.style.width = `${colRect.width - 6}px`;
      const ghostTime = dragState.ghost.querySelector('.event-time');
      if (ghostTime) ghostTime.textContent = formatRange(minutesToTime(target.start), minutesToTime(target.end));
      $$('.day-col.is-drop-target').forEach((col) => col.classList.remove('is-drop-target'));
      target.col.classList.add('is-drop-target');
      return;
    }

    if (dragState.mode === 'resize') {
      if (!dragState.started) {
        if (Math.abs(dy) < 2) return;
        dragState.started = true;
        suppressClick = true;
        dragState.card.classList.add('is-resizing');
      }
      event.preventDefault();
      maybeAutoScroll(event.clientY);
      const scrolled = el.calViewport.scrollTop - dragState.scrollTop;
      const delta = ((dy + scrolled) / dragState.columnHeight) * 1440;
      let duration = 0;
      if (dragState.edge === 'start') {
        const nextStart = clamp(detentMinute(dragState.originalStart + delta, dragState, 'start'), 0, dragState.endMinutes - 1);
        dragState.startMinutes = nextStart;
        duration = dragState.endMinutes - nextStart;
        dragState.card.style.top = `${(nextStart / 1440) * 100}%`;
      } else {
        const nextEnd = clamp(detentMinute(dragState.originalEnd + delta, dragState, 'end'), dragState.startMinutes + 1, 1439);
        dragState.endMinutes = nextEnd;
        duration = nextEnd - dragState.startMinutes;
      }
      dragState.card.style.height = `${Math.max(0.55, (duration / 1440) * 100)}%`;
      const time = dragState.card.querySelector('.event-time');
      if (time) time.textContent = formatRange(minutesToTime(dragState.startMinutes), minutesToTime(dragState.endMinutes));
    }
  }

  function resolveMoveTarget(clientX, clientY) {
    const target = document.elementFromPoint(clientX, clientY);
    let col = target && target.closest('.day-col');
    if (!col) col = nearestDayColumn(clientX);
    if (!col) return null;
    const rect = col.getBoundingClientRect();
    const raw = ((clientY - dragState.grabOffsetY - rect.top) / rect.height) * 1440;
    const duration = dragState.duration;
    const start = clamp(detentMinute(raw, dragState, 'move'), 0, 1439 - duration);
    return {
      col,
      date: col.dataset.date,
      start,
      end: Math.min(1439, start + duration)
    };
  }

  function nearestDayColumn(clientX) {
    let best = null;
    let distance = Infinity;
    $$('.day-col').forEach((col) => {
      const rect = col.getBoundingClientRect();
      const center = rect.left + rect.width / 2;
      const current = Math.abs(clientX - center);
      if (current < distance) {
        distance = current;
        best = col;
      }
    });
    return best;
  }

  function maybeAutoScroll(clientY) {
    const rect = el.calViewport.getBoundingClientRect();
    if (clientY < rect.top + 46) el.calViewport.scrollTop -= 16;
    else if (clientY > rect.bottom - 46) el.calViewport.scrollTop += 16;
  }

  function onDragEnd(event) {
    if (!dragState || event.pointerId !== dragState.pointerId) return;
    const stateSnapshot = dragState;
    clearLongPress(stateSnapshot);
    detachDragListeners(stateSnapshot);

    if (stateSnapshot.mode === 'create') {
      cleanCreateVisual(stateSnapshot);
      if (stateSnapshot.started && stateSnapshot.draft) {
        Dayflow.editor.openNewEvent(stateSnapshot.draft);
      } else if (Math.hypot(event.clientX - stateSnapshot.startX, event.clientY - stateSnapshot.startY) < 7) {
        const start = clamp(stateSnapshot.anchor, 0, 1439);
        const end = Math.min(start + state.settings.defaultDuration, 1439);
        Dayflow.editor.openNewEvent({
          date: stateSnapshot.date,
          start: minutesToTime(start),
          end: minutesToTime(end)
        });
      }
      dragState = null;
      return;
    }

    if (stateSnapshot.mode === 'move') {
      const moved = stateSnapshot.started && stateSnapshot.target;
      const target = stateSnapshot.target;
      cleanupMoveVisual(stateSnapshot);
      dragState = null;
      if (moved) {
        const item = state.events.find((entry) => entry.id === stateSnapshot.id);
        if (item) {
          const changed = item.date !== target.date || item.start !== minutesToTime(target.start);
          if (changed) captureUndo('移动日程');
          item.date = target.date;
          item.start = minutesToTime(target.start);
          item.end = minutesToTime(target.end);
          saveEvents();
          renderAll();
          if (changed) {
            const date = parseDateKey(target.date);
            showUndoToast(`已移到 ${formatMonthDay(date)} ${WEEKDAY_CN[date.getDay()]} ${minutesToTime(target.start)} · ${lunarLabel(date, 'short')}`);
          }
        }
      }
      window.setTimeout(() => { suppressClick = false; }, 260);
      return;
    }

    if (stateSnapshot.mode === 'resize') {
      const item = state.events.find((entry) => entry.id === stateSnapshot.id);
      let changed = false;
      if (item && stateSnapshot.started) {
        const nextStart = stateSnapshot.edge === 'start'
          ? minutesToTime(stateSnapshot.startMinutes)
          : item.start;
        const nextEnd = stateSnapshot.edge === 'end'
          ? minutesToTime(stateSnapshot.endMinutes)
          : item.end;
        changed = nextStart !== item.start || nextEnd !== item.end;
        if (changed) captureUndo('调整时长');
        item.start = nextStart;
        item.end = nextEnd;
        saveEvents();
      }
      if (stateSnapshot.card) stateSnapshot.card.classList.remove('is-resizing');
      dragState = null;
      renderAll();
      if (changed) showUndoToast('已调整时长');
      window.setTimeout(() => { suppressClick = false; }, 260);
    }
  }

  function onDragCancel(event) {
    if (!dragState || (event && event.pointerId != null && event.pointerId !== dragState.pointerId)) return;
    const snapshot = dragState;
    clearLongPress(snapshot);
    detachDragListeners(snapshot);
    if (snapshot.mode === 'create') cleanCreateVisual(snapshot);
    if (snapshot.mode === 'move') cleanupMoveVisual(snapshot);
    if (snapshot.mode === 'resize' && snapshot.card) snapshot.card.classList.remove('is-resizing');
    dragState = null;
    suppressClick = false;
    // 单纯滚动日历时的 pointercancel 不需要重绘；只有真正开始的拖拽才复原 DOM。
    if (snapshot.started && (snapshot.mode === 'move' || snapshot.mode === 'resize')) {
      renderAll();
    }
  }

  function cleanupMoveVisual(drag) {
    if (drag.ghost) drag.ghost.remove();
    if (drag.card) {
      drag.card.classList.remove('is-dragging');
      const pulse = drag.card.querySelector('.detent-pulse');
      if (pulse) pulse.classList.remove('detent-pulse', 'detent-strong');
    }
    $$('.day-col.is-drop-target').forEach((col) => col.classList.remove('is-drop-target'));
  }

  function cleanCreateVisual(drag) {
    if (drag.ghost) drag.ghost.remove();
  }

  Dayflow.drag = {
    detentMinute, onDragCancel, hideContextMenu, onDayGridPointerDown,
    get dragState() { return dragState; },
    get suppressClick() { return suppressClick; },
    set suppressClick(value) { suppressClick = value; },
    get clipboard() { return clipboard; },
    get contextMenuItems() { return contextMenuItems; },
  };
})(globalThis.Dayflow);
