((Dayflow) => {
  'use strict';

  const { state, captureUndo, saveEvents, showUndoToast } = Dayflow.store;
  const { parseDateKey, startOfWeek, addDays, startOfDay, sameDay, clamp, dateKey, minutesToTime,
    toMinutes, lunarLabel, WEEKDAY_CN, normalizeTime, makeId, startOfMonth, formatMonthDay, Lunar,
    formatFullDate, escapeHtml } = Dayflow.date;
  const { el, $$ } = Dayflow.dom;
  const { COLORS } = Dayflow.config;
  const { renderAll, visibleDates } = Dayflow.render;
  const { solarMonthDays, nextAnniversaryOccurrence, anniversaryAgeText, yearOccurrenceNote,
    validAnniversary, loadAnniversaries, saveAnniversaries, anniversaryRuleText } = Dayflow.anniversary;

  let editingId = null;
  let editingAnniversaryId = null;
  const dialogFocus = new WeakMap();

  function selectedColor() {
    const checked = document.querySelector('input[name="color"]:checked');
    return checked ? checked.value : 'coral';
  }

  function quickDraft() {
    const now = new Date();
    const focus = state.focusDate;
    let date = state.view === 'year' ? parseDateKey(state.yearSelectedKey) || focus : focus;
    if (state.view === 'week') {
      const start = startOfWeek(focus, state.settings.weekStart);
      const end = addDays(start, 6);
      const today = startOfDay(now);
      if (today >= start && today <= end) date = today;
    }
    let startMinutes = 9 * 60;
    if (sameDay(date, now)) {
      const nextHalf = Math.ceil((now.getHours() * 60 + now.getMinutes()) / 30) * 30;
      if (nextHalf >= 21 * 60) {
        if (state.view !== 'year') date = addDays(now, 1);
        startMinutes = 9 * 60;
      } else {
        startMinutes = clamp(nextHalf, 8 * 60, 20 * 60);
      }
    }
    const endMinutes = Math.min(startMinutes + state.settings.defaultDuration, 1439);
    return {
      date: dateKey(date),
      start: minutesToTime(startMinutes),
      end: minutesToTime(endMinutes)
    };
  }

  function openQuickEvent() {
    openNewEvent(quickDraft());
  }

  function openNewEvent(draft) {
    editingId = null;
    const date = (draft && draft.date) || dateKey(state.focusDate);
    let startMinutes = toMinutes((draft && draft.start) || '09:00');
    if (startMinutes === null) startMinutes = 9 * 60;
    startMinutes = clamp(startMinutes, 0, 1438);
    let endMinutes = toMinutes((draft && draft.end) || '');
    if (endMinutes === null || endMinutes <= startMinutes) {
      endMinutes = clamp(startMinutes + state.settings.defaultDuration, startMinutes + 1, 1439);
    }
    const start = minutesToTime(startMinutes);
    const end = minutesToTime(endMinutes);
    fillEventForm({
      title: '',
      date,
      start,
      end,
      color: 'coral',
      notes: ''
    });
    el.eventKicker.textContent = '新日程';
    el.eventDialogTitle.textContent = '安排一段时间';
    el.eventDelete.hidden = true;
    el.eventError.hidden = true;
    el.conflictHint.hidden = true;
    openDialog(el.eventDialog, () => {
      if (window.matchMedia('(pointer: fine)').matches) {
        el.eventTitle.focus();
      }
    });
    updateConflictHint();
  }

  function openEventDialog(eventId) {
    const event = state.events.find((item) => item.id === eventId);
    if (!event) return;
    editingId = eventId;
    fillEventForm(event);
    el.eventKicker.textContent = '编辑日程';
    el.eventDialogTitle.textContent = '调整这段安排';
    el.eventDelete.hidden = false;
    el.eventError.hidden = true;
    el.conflictHint.hidden = true;
    openDialog(el.eventDialog, () => {
      if (window.matchMedia('(pointer: fine)').matches) {
        el.eventTitle.focus();
        el.eventTitle.select();
      }
    });
    updateConflictHint();
  }

  function updateEventLunarHint() {
    if (!el.eventLunarHint) return;
    const date = parseDateKey(el.eventDate.value);
    el.eventLunarHint.textContent = date ? `${lunarLabel(date, 'full')} · ${WEEKDAY_CN[date.getDay()]}` : '农历—';
  }

  function fillEventForm(event) {
    el.eventTitle.value = event.title || '';
    el.eventDate.value = event.date;
    el.eventStart.value = event.start;
    el.eventEnd.value = event.end;
    el.eventNotes.value = event.notes || '';
    const color = COLORS.includes(event.color) ? event.color : 'coral';
    const radio = document.querySelector(`input[name="color"][value="${color}"]`);
    if (radio) radio.checked = true;
    updateDurationChips();
    updateEventLunarHint();
  }

  function openDialog(dialog, afterOpen) {
    if (!dialog.open) {
      const focused = document.activeElement;
      dialogFocus.set(dialog, focused && focused.closest('dialog:not([open])') ? el.syncBtn : focused);
      dialog.showModal();
    }
    if (afterOpen) requestAnimationFrame(() => { if (dialog.open) afterOpen(); });
  }

  function restoreDialogFocus(dialog) {
    const target = dialogFocus.get(dialog);
    dialogFocus.delete(dialog);
    requestAnimationFrame(() => {
      if (dialog.open) return;
      const active = document.activeElement;
      if (active && active !== target && active !== document.body && active !== document.documentElement &&
          !dialog.contains(active) && !active.closest('dialog:not([open])')) return;
      const modal = document.querySelector('dialog[open]');
      if (modal && (!target || !modal.contains(target))) return;
      if (target && target.isConnected && !target.closest('dialog:not([open])')) {
        target.focus({ preventScroll: true });
      } else if (!modal) {
        const fallback = dialog === el.syncConflictDialog ? el.syncBtn : el.addEventBtn;
        fallback.focus({ preventScroll: true });
      }
    });
  }

  function closeDialog(dialog) {
    if (dialog.open) dialog.close();
  }

  function updateDurationChips() {
    const start = toMinutes(el.eventStart.value);
    const end = toMinutes(el.eventEnd.value);
    const duration = start !== null && end !== null ? end - start : null;
    $$('#durationChips button').forEach((button) => {
      button.classList.toggle('active', duration !== null && Number(button.dataset.duration) === duration);
    });
  }

  function updateConflictHint() {
    if (!el.conflictHint) return;
    const date = el.eventDate.value;
    const start = toMinutes(el.eventStart.value);
    const end = toMinutes(el.eventEnd.value);
    if (!date || start === null || end === null || end <= start) {
      el.conflictHint.hidden = true;
      return;
    }
    const conflicts = state.events.filter((event) => {
      if (event.id === editingId || event.date !== date) return false;
      const otherStart = toMinutes(event.start);
      const otherEnd = toMinutes(event.end);
      return start < otherEnd && end > otherStart;
    });
    if (!conflicts.length) {
      el.conflictHint.hidden = true;
      return;
    }
    const names = conflicts.slice(0, 2).map((event) => `「${event.title}」`).join('、');
    el.conflictHint.textContent = `与 ${names}${conflicts.length > 2 ? ' 等安排' : ''} 时间重叠，仍可保存。`;
    el.conflictHint.hidden = false;
  }

  function showFormError(message) {
    el.eventError.textContent = message;
    el.eventError.hidden = false;
  }

  function handleEventSubmit(event) {
    event.preventDefault();
    const wasEditing = Boolean(editingId);
    const date = el.eventDate.value;
    const start = normalizeTime(el.eventStart.value);
    const end = normalizeTime(el.eventEnd.value);
    if (!parseDateKey(date)) {
      showFormError('请选择一个有效日期。');
      return;
    }
    if (!start || !end) {
      showFormError('请填写开始和结束时间。');
      return;
    }
    if ((toMinutes(end) || 0) <= (toMinutes(start) || 0)) {
      showFormError('结束时间需要晚于开始时间。');
      return;
    }
    const payload = {
      title: el.eventTitle.value.trim().slice(0, 80) || '未命名日程',
      date,
      start,
      end,
      color: selectedColor(),
      notes: el.eventNotes.value.trim().slice(0, 500)
    };

    captureUndo(wasEditing ? '编辑日程' : '新建日程');
    if (editingId) {
      const index = state.events.findIndex((item) => item.id === editingId);
      if (index !== -1) state.events[index] = { ...state.events[index], ...payload };
    } else {
      state.events.push({
        id: makeId(),
        ...payload
      });
    }

    const dateChanged = !visibleContainsDate(date);
    if (dateChanged) {
      state.focusDate = parseDateKey(date);
      state.miniMonth = startOfMonth(state.focusDate);
    }
    saveEvents();
    closeDialog(el.eventDialog);
    editingId = null;
    if (dateChanged) {
      Dayflow.render.pendingScroll = 'auto';
    }
    renderAll();
    showUndoToast(wasEditing ? '日程已更新' : `${formatMonthDay(parseDateKey(date))} ${lunarLabel(parseDateKey(date), 'short')} · 已保存`);
  }

  function visibleContainsDate(key) {
    if (state.view === 'agenda') {
      const keys = Array.from({ length: 14 }, (_, index) => dateKey(addDays(state.focusDate, index)));
      return keys.includes(key);
    }
    if (state.view === 'year') return String(key).startsWith(`${state.focusDate.getFullYear()}-`);
    return visibleDates().some((date) => dateKey(date) === key);
  }

  function deleteCurrentEvent() {
    if (!editingId) return;
    const index = state.events.findIndex((event) => event.id === editingId);
    if (index === -1) return;
    captureUndo('删除日程');
    const [removed] = state.events.splice(index, 1);
    saveEvents();
    closeDialog(el.eventDialog);
    editingId = null;
    renderAll();
    showUndoToast(`已删除「${removed.title}」`);
  }

  function selectedAnniversaryColor() {
    const checked = document.querySelector('input[name="annivColor"]:checked');
    return checked ? checked.value : 'coral';
  }

  function fillAnniversaryCalendarOptions() {
    const calendar = el.anniversaryCalendar.value;
    const current = Number(el.anniversaryMonth.value) || 1;
    el.anniversaryMonth.innerHTML = Array.from({ length: 12 }, (_, index) => {
      const month = index + 1;
      const label = calendar === 'lunar' && Lunar
        ? Lunar.lunarMonthName(month)
        : `${month}月`;
      return `<option value="${month}">${label}</option>`;
    }).join('');
    el.anniversaryMonth.value = String(current);
  }

  function fillAnniversaryDayOptions(preferred) {
    const calendar = el.anniversaryCalendar.value;
    const month = Number(el.anniversaryMonth.value) || 1;
    const max = calendar === 'solar' ? solarMonthDays(2024, month) : 30;
    const current = Math.min(Number(preferred) || Number(el.anniversaryDay.value) || 1, max);
    el.anniversaryDay.innerHTML = Array.from({ length: max }, (_, index) => {
      const day = index + 1;
      const label = calendar === 'lunar' && Lunar
        ? `${day}（${Lunar.lunarDayName(day)}）`
        : `${day}日`;
      return `<option value="${day}">${label}</option>`;
    }).join('');
    el.anniversaryDay.value = String(current);
  }

  function updateAnniversaryPreview() {
    if (!el.anniversaryPreview) return;
    const calendar = el.anniversaryCalendar.value;
    const month = Number(el.anniversaryMonth.value);
    const day = Number(el.anniversaryDay.value);
    const leap = calendar === 'lunar' && el.anniversaryLeap.checked;
    el.anniversaryLeapField.hidden = calendar !== 'lunar';
    if (!month || !day) {
      el.anniversaryPreview.textContent = '选择日期后显示下一次对应日期';
      return;
    }
    const draft = {
      calendar,
      month,
      day,
      leap,
      sinceYear: Number(el.anniversarySince.value) || 0,
      notes: el.anniversaryNotes.value.trim(),
      remind: el.anniversaryRemind.checked,
      advanceDays: Number(el.anniversaryAdvance.value) || 0,
      color: 'coral'
    };
    const next = nextAnniversaryOccurrence(draft, new Date());
    if (!next) {
      el.anniversaryPreview.textContent = calendar === 'lunar'
        ? '农历日期超出 1900-2100 支持范围'
        : '暂时无法计算下一次日期';
      return;
    }
    const detail = [lunarLabel(next.date), anniversaryAgeText(draft, next),
      yearOccurrenceNote(next), draft.notes].filter(Boolean).join(' · ');
    el.anniversaryPreview.innerHTML = `下一次：<strong>${formatFullDate(next.date)} ${WEEKDAY_CN[next.date.getDay()]}</strong> · ${escapeHtml(detail)}`;
  }

  function anniversaryDraftFromForm() {
    const sinceRaw = el.anniversarySince.value.trim();
    const previous = state.anniversaries.find((item) => item.id === editingAnniversaryId);
    return validAnniversary({
      id: editingAnniversaryId || '',
      title: el.anniversaryTitle.value.trim(),
      calendar: el.anniversaryCalendar.value,
      month: Number(el.anniversaryMonth.value),
      day: Number(el.anniversaryDay.value),
      leap: el.anniversaryLeap.checked,
      sinceYear: sinceRaw ? Number(sinceRaw) : 0,
      remind: el.anniversaryRemind.checked,
      advanceDays: Number(el.anniversaryAdvance.value),
      color: selectedAnniversaryColor(),
      notes: el.anniversaryNotes.value.trim(),
      createdAt: previous ? previous.createdAt : Date.now()
    });
  }

  function openNewAnniversary(date = state.focusDate) {
    editingAnniversaryId = null;
    el.anniversaryKicker.textContent = 'NEW ANNIVERSARY';
    el.anniversaryDialogTitle.textContent = '新建纪念日';
    el.anniversaryTitle.value = '';
    el.anniversaryCalendar.value = 'solar';
    fillAnniversaryCalendarOptions();
    el.anniversaryMonth.value = String(date.getMonth() + 1);
    fillAnniversaryDayOptions(date.getDate());
    el.anniversaryLeap.checked = false;
    el.anniversarySince.value = '';
    el.anniversaryAdvance.value = '0';
    el.anniversaryRemind.checked = true;
    el.anniversaryNotes.value = '';
    const radio = document.querySelector('input[name="annivColor"][value="coral"]');
    if (radio) radio.checked = true;
    el.anniversaryDelete.hidden = true;
    el.anniversaryError.hidden = true;
    updateAnniversaryPreview();
    openDialog(el.anniversaryDialog, () => {
      if (window.matchMedia('(pointer: fine)').matches) el.anniversaryTitle.focus();
    });
  }

  function openAnniversaryDialog(id) {
    const anniversary = state.anniversaries.find((item) => item.id === id);
    if (!anniversary) return;
    editingAnniversaryId = id;
    el.anniversaryKicker.textContent = 'EDIT ANNIVERSARY';
    el.anniversaryDialogTitle.textContent = '编辑纪念日';
    el.anniversaryTitle.value = anniversary.title;
    el.anniversaryCalendar.value = anniversary.calendar;
    fillAnniversaryCalendarOptions();
    el.anniversaryMonth.value = String(anniversary.month);
    fillAnniversaryDayOptions(anniversary.day);
    el.anniversaryLeap.checked = anniversary.leap;
    el.anniversarySince.value = anniversary.sinceYear ? String(anniversary.sinceYear) : '';
    el.anniversaryAdvance.value = String(anniversary.advanceDays);
    el.anniversaryRemind.checked = anniversary.remind;
    el.anniversaryNotes.value = anniversary.notes;
    const radio = document.querySelector(`input[name="annivColor"][value="${anniversary.color}"]`);
    if (radio) radio.checked = true;
    el.anniversaryDelete.hidden = false;
    el.anniversaryError.hidden = true;
    updateAnniversaryPreview();
    openDialog(el.anniversaryDialog, () => {
      if (window.matchMedia('(pointer: fine)').matches) {
        el.anniversaryTitle.focus();
        el.anniversaryTitle.select();
      }
    });
  }

  function handleAnniversarySubmit(event) {
    event.preventDefault();
    const anniversary = anniversaryDraftFromForm();
    if (!anniversary) {
      el.anniversaryError.textContent = '请填写名称，并选择有效的月份和日期。';
      el.anniversaryError.hidden = false;
      return;
    }
    state.anniversaries = loadAnniversaries();
    if (editingAnniversaryId) {
      const index = state.anniversaries.findIndex((item) => item.id === editingAnniversaryId);
      if (index === -1) {
        el.anniversaryError.textContent = '此纪念日已在另一个窗口删除。';
        el.anniversaryError.hidden = false;
        return;
      }
      state.anniversaries[index] = anniversary;
    } else {
      state.anniversaries.push(anniversary);
    }
    saveAnniversaries();
    closeDialog(el.anniversaryDialog);
    editingAnniversaryId = null;
    renderAll();
    Dayflow.main.showToast(anniversary.calendar === 'lunar'
      ? `纪念日已保存：${anniversaryRuleText(anniversary)}`
      : `纪念日已保存：每年 ${anniversary.month} 月 ${anniversary.day} 日`);
  }

  function deleteAnniversary() {
    if (!editingAnniversaryId) return;
    const anniversary = state.anniversaries.find((item) => item.id === editingAnniversaryId);
    if (!anniversary) return;
    if (!window.confirm(`确定删除「${anniversary.title}」吗？删除后不会再提醒。`)) return;
    state.anniversaries = loadAnniversaries().filter((item) => item.id !== editingAnniversaryId);
    saveAnniversaries();
    closeDialog(el.anniversaryDialog);
    editingAnniversaryId = null;
    renderAll();
    Dayflow.main.showToast(`已删除纪念日「${anniversary.title}」`);
  }

  Dayflow.editor = {
    quickDraft, openEventDialog, openNewEvent, closeDialog, openDialog, openQuickEvent,
    openNewAnniversary, openAnniversaryDialog, handleEventSubmit, deleteCurrentEvent, restoreDialogFocus,
    updateDurationChips, updateConflictHint, updateEventLunarHint, handleAnniversarySubmit,
    deleteAnniversary, fillAnniversaryCalendarOptions, fillAnniversaryDayOptions,
    updateAnniversaryPreview,
    get editingId() { return editingId; },
    set editingId(value) { editingId = value; },
    get editingAnniversaryId() { return editingAnniversaryId; },
    set editingAnniversaryId(value) { editingAnniversaryId = value; },
  };
})(globalThis.Dayflow);
