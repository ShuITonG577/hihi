((Dayflow) => {
  'use strict';

  const { el, APP_VERSION, isNativeApp, $$ } = Dayflow.dom;
  const { state, saveSettings, undoLast, SYNC_DIRTY_KEY, SETTINGS_KEY, loadSettings, EVENTS_KEY,
    updateUndoUI } = Dayflow.store;
  const { startOfMonth, dateKey, addDays, startOfDay, parseDateKey, addMonths, toMinutes, minutesToTime } = Dayflow.date;
  const { renderAll, applyTheme, resolvedTheme, updateSettingsUI, renderMiniMonth, renderYearView,
    applyTableZoom, onTablePinchStart, onTablePinchMove, onTablePinchEnd, TABLE_ZOOM_KEY,
    updateNowIndicator, renderUpcoming } = Dayflow.render;
  const { solarMonthDays, toggleCheckIn, setCheckInNote, ANNIVERSARY_KEY, CHECKIN_KEY, loadAnniversaries,
    loadCheckIns, checkAnniversaryReminders } = Dayflow.anniversary;
  const { renderPip, openPip, openPopupWindow } = Dayflow.pip;
  const { openDialog, closeDialog, openQuickEvent, openEventDialog, openNewAnniversary,
    openAnniversaryDialog, handleEventSubmit, deleteCurrentEvent, restoreDialogFocus, updateDurationChips,
    updateConflictHint, updateEventLunarHint, handleAnniversarySubmit, deleteAnniversary,
    fillAnniversaryCalendarOptions, fillAnniversaryDayOptions, updateAnniversaryPreview } = Dayflow.editor;
  const { hideContextMenu, onDayGridPointerDown } = Dayflow.drag;
  const { exportJson, importJsonFile, clearAllData } = Dayflow.backup;
  const { exportIcs } = Dayflow.ics;
  const { SYNC_KEY, handleSyncStorageChange, observeStoredEvents, setupSync, updateSyncUI, syncPulse } = Dayflow.sync;

  let deferredInstallPrompt = null;
  let toastTimer = null;

  function showToast(message, options = {}) {
    const { action, actionLabel } = options;
    clearTimeout(toastTimer);
    el.toastText.textContent = message;
    if (action && actionLabel) {
      el.toastAction.hidden = false;
      el.toastAction.textContent = actionLabel;
      el.toastAction.onclick = () => {
        hideToast();
        action();
      };
    } else {
      el.toastAction.hidden = true;
      el.toastAction.onclick = null;
    }
    el.toast.hidden = false;
    toastTimer = setTimeout(hideToast, action ? 7000 : 3600);
  }

  function hideToast() {
    el.toast.hidden = true;
    clearTimeout(toastTimer);
  }

  function openDrawer() {
    if (window.innerWidth > 960) return;
    el.sidebar.classList.add('open');
    el.drawerScrim.hidden = false;
    requestAnimationFrame(() => el.drawerScrim.classList.add('visible'));
    el.menuBtn.setAttribute('aria-expanded', 'true');
  }

  function closeDrawer() {
    if (!el.sidebar.classList.contains('open')) return;
    el.sidebar.classList.remove('open');
    el.drawerScrim.classList.remove('visible');
    el.menuBtn.setAttribute('aria-expanded', 'false');
    setTimeout(() => {
      if (!el.sidebar.classList.contains('open')) el.drawerScrim.hidden = true;
    }, 280);
  }

  function setView(view) {
    if (!['day', 'week', 'agenda', 'year'].includes(view) || state.view === view) return;
    state.view = view;
    state.settings.view = view;
    saveSettings();
    state.miniMonth = startOfMonth(state.focusDate);
    if (view === 'year') state.yearSelectedKey = dateKey(state.focusDate);
    Dayflow.render.pendingScroll = 'auto';
    renderAll();
    closeDrawer();
  }

  function navigate(direction) {
    if (state.view === 'year') {
      const nextYear = state.focusDate.getFullYear() + direction;
      const month = state.focusDate.getMonth();
      const day = Math.min(state.focusDate.getDate(), solarMonthDays(nextYear, month + 1));
      state.focusDate = new Date(nextYear, month, day, 12, 0, 0, 0);
      state.yearSelectedKey = dateKey(state.focusDate);
    } else if (state.view === 'agenda') {
      state.focusDate = addDays(state.focusDate, direction * 14);
    } else if (state.view === 'day') {
      state.focusDate = addDays(state.focusDate, direction);
    } else {
      state.focusDate = addDays(state.focusDate, direction * 7);
    }
    state.miniMonth = startOfMonth(state.focusDate);
    Dayflow.render.pendingScroll = 'morning';
    renderAll();
  }

  function goToday() {
    state.focusDate = startOfDay(new Date());
    state.miniMonth = startOfMonth(new Date());
    state.yearSelectedKey = dateKey(state.focusDate);
    Dayflow.render.pendingScroll = 'auto';
    renderAll();
    closeDrawer();
  }

  function jumpToDate(key) {
    const date = parseDateKey(key);
    if (!date) return;
    state.focusDate = startOfDay(date);
    state.miniMonth = startOfMonth(date);
    state.yearSelectedKey = key;
    Dayflow.render.pendingScroll = 'auto';
    renderAll();
    closeDrawer();
  }

  function jumpToDayView(key) {
    const date = parseDateKey(key);
    if (!date) return;
    state.focusDate = startOfDay(date);
    state.miniMonth = startOfMonth(date);
    if (state.view !== 'day') {
      state.view = 'day';
      state.settings.view = 'day';
      saveSettings();
    }
    Dayflow.render.pendingScroll = 'auto';
    renderAll();
    closeDrawer();
  }

  function setTheme(mode) {
    if (!['light', 'dark', 'auto'].includes(mode)) return;
    state.settings.theme = mode;
    saveSettings();
    applyTheme();
    renderPip();
  }

  function toggleTheme() {
    setTheme(resolvedTheme() === 'dark' ? 'light' : 'dark');
  }

  function openSettings() {
    updateSettingsUI();
    openDialog(el.settingsDialog);
  }

  function setupNativeMode() {
    const version = document.querySelector('#aboutVersion');
    if (version) version.textContent = `v${APP_VERSION}`;
    if (!isNativeApp) return;
    document.documentElement.classList.add('native-app');
    const windowSettings = document.querySelector('#windowSettings');
    if (windowSettings) windowSettings.hidden = true;
    const platform = document.querySelector('#aboutPlatform');
    if (platform) platform.textContent = 'Android';
  }

  window.dayflowHandleBack = function dayflowHandleBack() {
    if (!el.contextMenu.hidden) {
      hideContextMenu();
      return true;
    }
    if (el.anniversaryDialog.open) {
      closeDialog(el.anniversaryDialog);
      return true;
    }
    if (el.syncConflictDialog && el.syncConflictDialog.open) {
      closeDialog(el.syncConflictDialog);
      return true;
    }
    if (el.syncDialog && el.syncDialog.open) {
      closeDialog(el.syncDialog);
      return true;
    }
    if (el.eventDialog && el.eventDialog.open) {
      closeDialog(el.eventDialog);
      return true;
    }
    if (el.settingsDialog && el.settingsDialog.open) {
      closeDialog(el.settingsDialog);
      return true;
    }
    if (el.sidebar && el.sidebar.classList.contains('open')) {
      closeDrawer();
      return true;
    }
    if (el.toast && !el.toast.hidden) {
      hideToast();
      return true;
    }
    return false;
  };

  window.dayflowSystemThemeChanged = function dayflowSystemThemeChanged() {
    if (state.settings.theme !== 'auto') return;
    applyTheme();
    renderPip();
  };

  function setupInstallPrompt() {
    if (isNativeApp) return;
    if (window.matchMedia('(display-mode: standalone)').matches) return;
    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      deferredInstallPrompt = event;
      el.installBtn.hidden = false;
    });
    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      el.installBtn.hidden = true;
      showToast('已安装到时序 Dayflow');
    });
  }

  async function installApp() {
    if (!deferredInstallPrompt) {
      showToast('请使用浏览器菜单中的“安装应用”或“添加到主屏幕”');
      return;
    }
    deferredInstallPrompt.prompt();
    try {
      await deferredInstallPrompt.userChoice;
    } catch (_) { /* noop */ }
    deferredInstallPrompt = null;
    el.installBtn.hidden = true;
  }

  function setupServiceWorker() {
    if (isNativeApp) return;
    if (!('serviceWorker' in navigator)) return;
    if (!['http:', 'https:'].includes(window.location.protocol)) return;
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => { /* file mode */ });
    });
  }

  function handleKeyboard(event) {
    if (event.defaultPrevented) return;
    if (event.key === 'Escape' && !el.contextMenu.hidden) {
      hideContextMenu();
      return;
    }
    const target = event.target;
    if (target && (target.matches('input, textarea, select') || target.isContentEditable)) return;
    if (document.querySelector('dialog[open]')) return;
    if (event.altKey) return;

    const key = event.key.toLowerCase();
    if (event.ctrlKey || event.metaKey) {
      if (key === 'z' && !event.shiftKey) {
        event.preventDefault();
        undoLast();
      }
      return;
    }
    if (key === 'n') {
      event.preventDefault();
      openQuickEvent();
    } else if (key === 't') {
      event.preventDefault();
      goToday();
    } else if (key === 'w') {
      event.preventDefault();
      setView('week');
    } else if (key === 'd') {
      event.preventDefault();
      setView('day');
    } else if (key === 'a') {
      event.preventDefault();
      setView('agenda');
    } else if (key === 'y') {
      event.preventDefault();
      setView('year');
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      navigate(-1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      navigate(1);
    } else if (event.key === 'Escape') {
      closeDrawer();
    }
  }

  function bindEvents() {
    el.newEventBtn.addEventListener('click', openQuickEvent);
    el.addEventBtn.addEventListener('click', openQuickEvent);
    el.fab.addEventListener('click', openQuickEvent);
    const brand = document.querySelector('.brand');
    if (brand) brand.addEventListener('click', (event) => {
      event.preventDefault();
      closeDrawer();
      goToday();
    });
    el.themeBtn.addEventListener('click', toggleTheme);
    el.pipBtn.addEventListener('click', openPip);
    el.settingsPip.addEventListener('click', openPip);
    el.settingsBtn.addEventListener('click', openSettings);
    el.menuBtn.addEventListener('click', openDrawer);
    el.sidebarClose.addEventListener('click', closeDrawer);
    el.drawerScrim.addEventListener('click', closeDrawer);

    el.prevBtn.addEventListener('click', () => navigate(-1));
    el.nextBtn.addEventListener('click', () => navigate(1));
    el.todayBtn.addEventListener('click', goToday);
    el.undoBtn.addEventListener('click', undoLast);
    el.viewSwitch.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-view]');
      if (button) setView(button.dataset.view);
    });

    el.viewSwitch.addEventListener('keydown', (event) => {
      const buttons = $$('button[role="tab"]', el.viewSwitch);
      const current = buttons.indexOf(event.target);
      if (current < 0) return;
      const targets = { ArrowLeft: (current + buttons.length - 1) % buttons.length,
        ArrowRight: (current + 1) % buttons.length, Home: 0, End: buttons.length - 1 };
      if (!Object.prototype.hasOwnProperty.call(targets, event.key)) return;
      event.preventDefault();
      const target = buttons[targets[event.key]];
      setView(target.dataset.view);
      target.focus();
    });

    el.miniPrev.addEventListener('click', () => {
      state.miniMonth = addMonths(state.miniMonth, -1);
      renderMiniMonth();
    });
    el.miniNext.addEventListener('click', () => {
      state.miniMonth = addMonths(state.miniMonth, 1);
      renderMiniMonth();
    });
    el.miniMonthTitle.addEventListener('click', () => {
      state.miniMonth = startOfMonth(new Date());
      renderMiniMonth();
    });
    el.miniGrid.addEventListener('click', (event) => {
      const button = event.target.closest('.mini-day');
      if (button) jumpToDate(button.dataset.date);
    });

    el.headDays.addEventListener('click', (event) => {
      const button = event.target.closest('.day-head');
      if (!button) return;
      jumpToDayView(button.dataset.date);
    });

    el.dayGrid.addEventListener('pointerdown', onDayGridPointerDown);
    el.contextMenu.addEventListener('click', (event) => {
      const button = event.target.closest('[data-menu-index]');
      if (!button) return;
      const item = Dayflow.drag.contextMenuItems[Number(button.dataset.menuIndex)];
      hideContextMenu();
      if (item && typeof item.action === 'function') item.action();
    });
    document.addEventListener('pointerdown', (event) => {
      if (!el.contextMenu.hidden && !el.contextMenu.contains(event.target)) hideContextMenu();
    }, true);
    el.calViewport.addEventListener('scroll', hideContextMenu, { passive: true });
    el.dayGrid.addEventListener('click', (event) => {
      if (Dayflow.drag.suppressClick) {
        event.preventDefault();
        return;
      }
      const card = event.target.closest('.event');
      if (card) openEventDialog(card.dataset.id);
    });

    el.agendaView.addEventListener('click', (event) => {
      if (event.target.closest('[data-agenda-new]')) {
        openQuickEvent();
        return;
      }
      const card = event.target.closest('[data-id]');
      if (card) openEventDialog(card.dataset.id);
    });

    el.yearView.addEventListener('click', (event) => {
      if (event.target.closest('[data-year-add-anniv]')) {
        openNewAnniversary(parseDateKey(state.yearSelectedKey) || state.focusDate);
        return;
      }
      if (event.target.closest('[data-year-checkin]')) {
        toggleCheckIn(state.yearSelectedKey);
        return;
      }
      if (event.target.closest('[data-year-open-day]')) {
        jumpToDayView(state.yearSelectedKey);
        return;
      }
      const anniversaryButton = event.target.closest('[data-year-anniv-id]');
      if (anniversaryButton) {
        openAnniversaryDialog(anniversaryButton.dataset.yearAnnivId);
        return;
      }
      const eventButton = event.target.closest('[data-year-event-id]');
      if (eventButton) {
        openEventDialog(eventButton.dataset.yearEventId);
        return;
      }
      const dayButton = event.target.closest('[data-year-date]');
      if (dayButton) {
        state.yearSelectedKey = dayButton.dataset.yearDate;
        renderMiniMonth();
        renderYearView();
      }
    });

    el.yearView.addEventListener('change', (event) => {
      if (event.target.matches('[data-year-checkin-note]')) setCheckInNote(state.yearSelectedKey, event.target.value);
    });

    el.upcomingList.addEventListener('click', (event) => {
      const button = event.target.closest('[data-id]');
      if (button) openEventDialog(button.dataset.id);
    });

    el.eventClose.addEventListener('click', () => closeDialog(el.eventDialog));
    el.eventCancel.addEventListener('click', () => closeDialog(el.eventDialog));
    el.eventForm.addEventListener('submit', handleEventSubmit);
    el.eventDelete.addEventListener('click', deleteCurrentEvent);
    el.eventDialog.addEventListener('click', (event) => {
      if (event.target === el.eventDialog) closeDialog(el.eventDialog);
    });
    el.eventDialog.addEventListener('close', () => { Dayflow.editor.editingId = null; });
    $$('dialog').forEach((dialog) => dialog.addEventListener('close', () => restoreDialogFocus(dialog)));

    el.eventStart.addEventListener('input', () => {
      updateDurationChips();
      updateConflictHint();
    });
    el.eventEnd.addEventListener('input', () => {
      updateDurationChips();
      updateConflictHint();
    });
    el.eventDate.addEventListener('input', () => {
      updateConflictHint();
      updateEventLunarHint();
    });

    el.anniversaryClose.addEventListener('click', () => closeDialog(el.anniversaryDialog));
    el.anniversaryCancel.addEventListener('click', () => closeDialog(el.anniversaryDialog));
    el.anniversaryForm.addEventListener('submit', handleAnniversarySubmit);
    el.anniversaryDelete.addEventListener('click', deleteAnniversary);
    el.anniversaryDialog.addEventListener('click', (event) => {
      if (event.target === el.anniversaryDialog) closeDialog(el.anniversaryDialog);
    });
    el.anniversaryDialog.addEventListener('close', () => {
      Dayflow.editor.editingAnniversaryId = null;
    });
    el.anniversaryCalendar.addEventListener('change', () => {
      fillAnniversaryCalendarOptions();
      fillAnniversaryDayOptions(1);
      updateAnniversaryPreview();
    });
    el.anniversaryMonth.addEventListener('change', () => {
      fillAnniversaryDayOptions(1);
      updateAnniversaryPreview();
    });
    el.anniversaryDay.addEventListener('change', updateAnniversaryPreview);
    el.anniversaryLeap.addEventListener('change', updateAnniversaryPreview);
    el.anniversarySince.addEventListener('input', updateAnniversaryPreview);
    el.anniversaryNotes.addEventListener('input', updateAnniversaryPreview);
    el.anniversaryAdvance.addEventListener('change', updateAnniversaryPreview);
    el.anniversaryRemind.addEventListener('change', updateAnniversaryPreview);
    el.durationChips.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-duration]');
      if (!button) return;
      const start = toMinutes(el.eventStart.value);
      if (start === null) return;
      let duration = Number(button.dataset.duration);
      let newStart = start;
      if (start + duration > 1439) {
        newStart = Math.max(0, 1439 - duration);
        el.eventStart.value = minutesToTime(newStart);
      }
      el.eventEnd.value = minutesToTime(newStart + duration);
      updateDurationChips();
      updateConflictHint();
    });

    el.settingsClose.addEventListener('click', () => closeDialog(el.settingsDialog));
    el.settingsDialog.addEventListener('click', (event) => {
      if (event.target === el.settingsDialog) closeDialog(el.settingsDialog);
    });
    el.themeOptions.addEventListener('click', (event) => {
      const button = event.target.closest('[data-theme-mode]');
      if (button) setTheme(button.dataset.themeMode);
    });
    el.weekStartOptions.addEventListener('click', (event) => {
      const button = event.target.closest('[data-week-start]');
      if (!button) return;
      state.settings.weekStart = Number(button.dataset.weekStart);
      saveSettings();
      state.miniMonth = startOfMonth(state.focusDate);
      renderAll();
    });
    el.defaultDuration.addEventListener('change', () => {
      state.settings.defaultDuration = Number(el.defaultDuration.value) || 60;
      saveSettings();
    });
    el.exportJsonBtn.addEventListener('click', exportJson);
    el.exportIcsBtn.addEventListener('click', exportIcs);
    el.importJsonBtn.addEventListener('click', () => el.importFile.click());
    el.importFile.addEventListener('change', () => importJsonFile(el.importFile.files && el.importFile.files[0]));
    el.clearDataBtn.addEventListener('click', clearAllData);
    el.installBtn.addEventListener('click', installApp);
    el.popupBtn.addEventListener('click', openPopupWindow);
    el.zoomOutBtn.addEventListener('click', () => applyTableZoom(Dayflow.render.tableZoom - 0.1));
    el.zoomInBtn.addEventListener('click', () => applyTableZoom(Dayflow.render.tableZoom + 0.1));
    el.zoomResetBtn.addEventListener('click', () => applyTableZoom(1));
    el.calViewport.addEventListener('touchstart', onTablePinchStart, { passive: false });
    el.calViewport.addEventListener('touchmove', onTablePinchMove, { passive: false });
    el.calViewport.addEventListener('touchend', onTablePinchEnd);
    el.calViewport.addEventListener('touchcancel', onTablePinchEnd);
    el.calViewport.addEventListener('wheel', (event) => {
      if (!event.ctrlKey || state.view === 'agenda') return;
      event.preventDefault();
      const factor = Math.exp(-event.deltaY * 0.0015);
      applyTableZoom(Dayflow.render.tableZoom * factor);
    }, { passive: false });

    el.toastClose.addEventListener('click', hideToast);

    document.addEventListener('keydown', handleKeyboard);
    window.addEventListener('storage', handleStorageChange);
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const changeTheme = () => {
      if (state.settings.theme === 'auto') {
        applyTheme();
        renderPip();
      }
    };
    if (media.addEventListener) media.addEventListener('change', changeTheme);
    else media.addListener(changeTheme);
    window.addEventListener('resize', () => {
      hideContextMenu();
      if (window.innerWidth > 960) closeDrawer();
    });
  }

  function handleStorageChange(event) {
    if (event.key === ANNIVERSARY_KEY || event.key === CHECKIN_KEY) {
      if (event.key === ANNIVERSARY_KEY) state.anniversaries = loadAnniversaries();
      else state.checkIns = loadCheckIns();
      if (state.view === 'year') renderAll();
      return;
    }
    if (event.key === TABLE_ZOOM_KEY) {
      applyTableZoom(Number(event.newValue) || 1, false);
      return;
    }
    if (event.key === SYNC_KEY || event.key === SYNC_DIRTY_KEY) {
      handleSyncStorageChange();
      return;
    }
    if (event.key === SETTINGS_KEY) {
      state.settings = loadSettings();
      applyTheme();
      renderAll();
      return;
    }
    if (event.key === EVENTS_KEY) observeStoredEvents();
  }

  function init() {
    window.dayflowToast = showToast;
    if (Dayflow.store.loadWarning) {
      setTimeout(() => showToast(Dayflow.store.loadWarning), 700);
    }
    setupNativeMode();
    bindEvents();
    updateUndoUI();
    setupSync();
    applyTheme();
    applyTableZoom(Dayflow.render.tableZoom, false);
    renderAll();
    updateSyncUI();
    setupInstallPrompt();
    setupServiceWorker();
    window.setTimeout(checkAnniversaryReminders, 1800);

    window.setTimeout(syncPulse, 1500);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') syncPulse();
    });
    window.setInterval(syncPulse, 5 * 60 * 1000);

    window.setInterval(() => {
      updateNowIndicator();
      renderUpcoming();
      renderPip();
      checkAnniversaryReminders();
    }, 30000);

    const params = new URLSearchParams(window.location.search);
    if (params.get('action') === 'new') {
      window.setTimeout(() => openQuickEvent(), 250);
      try {
        params.delete('action');
        const next = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}${window.location.hash}`;
        window.history.replaceState(null, '', next);
      } catch (_) { /* noop */ }
    }
  }

  Dayflow.main = {
    showToast, hideToast, setView, jumpToDate,
  };

  init();
})(globalThis.Dayflow);
