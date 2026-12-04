((Dayflow) => {
  'use strict';

  const { COLORS } = Dayflow.config;
  const { parseDateKey, Lunar, dateKey, startOfDay } = Dayflow.date;

  const ANNIVERSARY_KEY = 'dayflow.anniversaries.v1';
  const CHECKIN_KEY = 'dayflow.checkins.v1';
  const ANNIVERSARY_NOTICE_KEY = 'dayflow.anniversary.notice.v1';

  function makeAnniversaryId() {
    return `ann-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  }

  function solarMonthDays(year, month) {
    return new Date(year, month, 0, 12, 0, 0, 0).getDate();
  }

  function validAnniversary(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const title = String(raw.title || '').trim().slice(0, 60);
    if (!title) return null;
    const calendar = raw.calendar === 'lunar' ? 'lunar' : 'solar';
    const month = Number(raw.month);
    const day = Number(raw.day);
    if (!Number.isInteger(month) || month < 1 || month > 12) return null;
    if (!Number.isInteger(day) || day < 1) return null;
    if (calendar === 'solar') {
      if (day > solarMonthDays(2024, month)) return null;
    } else if (day > 30) {
      return null;
    }
    const sinceYear = Number(raw.sinceYear);
    const advanceRaw = Number(raw.advanceDays);
    return {
      id: String(raw.id || makeAnniversaryId()),
      title,
      calendar,
      month,
      day,
      leap: calendar === 'lunar' && raw.leap === true,
      sinceYear: Number.isInteger(sinceYear) && sinceYear >= 1900 && sinceYear <= 2100 ? sinceYear : 0,
      remind: raw.remind !== false,
      advanceDays: [0, 1, 3, 7].includes(advanceRaw) ? advanceRaw : 0,
      color: COLORS.includes(raw.color) ? raw.color : 'coral',
      notes: String(raw.notes || '').slice(0, 300),
      createdAt: Number(raw.createdAt) || Date.now()
    };
  }

  function loadAnniversaries() {
    try {
      const parsed = JSON.parse(localStorage.getItem(ANNIVERSARY_KEY) || '[]');
      if (!Array.isArray(parsed)) return [];
      return parsed.map(validAnniversary).filter(Boolean);
    } catch (_) {
      return [];
    }
  }

  function saveAnniversaries() {
    try {
      localStorage.setItem(ANNIVERSARY_KEY, JSON.stringify(Dayflow.store.state.anniversaries));
    } catch (_) {
      Dayflow.main.showToast('纪念日保存失败：存储空间可能已满');
    }
  }

  function loadCheckIns() {
    try {
      const parsed = JSON.parse(localStorage.getItem(CHECKIN_KEY) || '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      const clean = {};
      for (const [key, value] of Object.entries(parsed)) {
        if (!parseDateKey(key) || !value || typeof value !== 'object') continue;
        clean[key] = {
          at: Number(value.at) || Date.now(),
          note: String(value.note || '').slice(0, 120)
        };
      }
      return clean;
    } catch (_) {
      return {};
    }
  }

  function saveCheckIns() {
    try {
      localStorage.setItem(CHECKIN_KEY, JSON.stringify(Dayflow.store.state.checkIns));
    } catch (_) {
      Dayflow.main.showToast('打卡保存失败：存储空间可能已满');
    }
  }

  function anniversaryRuleText(anniversary) {
    const calendar = anniversary.calendar === 'lunar' ? '农历' : '公历';
    const leap = anniversary.calendar === 'lunar' && anniversary.leap ? '闰' : '';
    if (anniversary.calendar === 'lunar' && Lunar) {
      return `${calendar}${leap}${Lunar.lunarMonthName(anniversary.month)}${Lunar.lunarDayName(anniversary.day)}`;
    }
    return `${calendar}${anniversary.month}月${anniversary.day}日`;
  }

  function lunarAnniversaryOccurrence(anniversary, lunarYear) {
    if (!Lunar || lunarYear < Lunar.MIN_YEAR || lunarYear > Lunar.MAX_YEAR) return null;
    let isLeap = anniversary.leap && Lunar.leapMonth(lunarYear) === anniversary.month;
    let leapAdjusted = false;
    if (anniversary.leap && !isLeap) leapAdjusted = true;
    let days = Lunar.daysInLunarMonth(lunarYear, anniversary.month, isLeap);
    if (!days && isLeap) {
      isLeap = false;
      leapAdjusted = true;
      days = Lunar.daysInLunarMonth(lunarYear, anniversary.month, false);
    }
    if (!days) return null;
    const day = Math.min(anniversary.day, days);
    const date = Lunar.lunarToSolar(lunarYear, anniversary.month, day, isLeap);
    if (!date) return null;
    return {
      date,
      calendarYear: lunarYear,
      leap: isLeap,
      dayAdjusted: day !== anniversary.day,
      leapAdjusted
    };
  }

  function anniversaryOccurrencesInYear(anniversary, year) {
    if (!anniversary) return [];
    if (anniversary.calendar === 'solar') {
      const day = anniversary.month === 2 && anniversary.day === 29 && solarMonthDays(year, 2) === 28
        ? 28
        : anniversary.day;
      return [{
        date: new Date(year, anniversary.month - 1, day, 12, 0, 0, 0),
        calendarYear: year,
        dayAdjusted: day !== anniversary.day,
        solarFallback: day !== anniversary.day,
        leapAdjusted: false,
        leap: false
      }];
    }
    const results = [];
    const seen = new Set();
    for (let lunarYear = year - 1; lunarYear <= year + 1; lunarYear += 1) {
      const occurrence = lunarAnniversaryOccurrence(anniversary, lunarYear);
      if (!occurrence || occurrence.date.getFullYear() !== year) continue;
      const key = dateKey(occurrence.date);
      if (seen.has(key)) continue;
      seen.add(key);
      results.push(occurrence);
    }
    return results.sort((a, b) => a.date - b.date);
  }

  function nextAnniversaryOccurrence(anniversary, fromDate = new Date()) {
    const start = startOfDay(fromDate);
    for (let year = start.getFullYear(); year <= start.getFullYear() + 2; year += 1) {
      const occurrences = anniversaryOccurrencesInYear(anniversary, year)
        .filter((entry) => startOfDay(entry.date) >= start);
      if (occurrences.length) return occurrences[0];
    }
    return null;
  }

  function anniversaryOccurrencesByDay(year) {
    const map = new Map();
    for (const anniversary of Dayflow.store.state.anniversaries) {
      for (const occurrence of anniversaryOccurrencesInYear(anniversary, year)) {
        const key = dateKey(occurrence.date);
        if (!map.has(key)) map.set(key, []);
        map.get(key).push({ anniversary, ...occurrence });
      }
    }
    return map;
  }

  function anniversaryAgeText(anniversary, occurrence) {
    if (!anniversary.sinceYear || occurrence.calendarYear < anniversary.sinceYear) return '';
    return `第 ${occurrence.calendarYear - anniversary.sinceYear} 周年`;
  }

  function anniversaryDayDifference(date, today) {
    const utcDay = (value) => Date.UTC(value.getFullYear(), value.getMonth(), value.getDate());
    return (utcDay(date) - utcDay(today)) / 86400000;
  }

  function dueAnniversaries(anniversaries, today, notified = new Set()) {
    const due = [];
    for (const anniversary of anniversaries) {
      if (!anniversary.remind || notified.has(anniversary.id)) continue;
      const occurrence = nextAnniversaryOccurrence(anniversary, today);
      if (!occurrence) continue;
      const diff = anniversaryDayDifference(occurrence.date, today);
      if (diff >= 0 && diff <= anniversary.advanceDays) due.push({ anniversary, occurrence, diff });
    }
    return due.sort((a, b) => a.diff - b.diff);
  }

  function anniversaryReminderText(due) {
    const names = due.slice(0, 3).map(({ anniversary, occurrence, diff }) => [
      anniversary.title, diff === 0 ? '今天' : diff === 1 ? '明天' : `${diff} 天后`,
      anniversaryAgeText(anniversary, occurrence), anniversary.notes
    ].filter(Boolean).join(' · '));
    const count = due.length > 1 ? `（共 ${due.length} 个）` : '';
    return `纪念日提醒${count}：${names.join('；')}`;
  }

  function checkAnniversaryReminders() {
    if (!Dayflow.store.state.anniversaries.length) return;
    const today = new Date();
    const todayKey = dateKey(today);
    let notified = new Set();
    try {
      const saved = JSON.parse(localStorage.getItem(ANNIVERSARY_NOTICE_KEY) || '{}');
      if (saved && saved.date === todayKey && Array.isArray(saved.ids)) notified = new Set(saved.ids);
    } catch (_) { /* use today */ }
    const due = dueAnniversaries(Dayflow.store.state.anniversaries, today, notified);
    if (!due.length) return;
    for (const entry of due) notified.add(entry.anniversary.id);
    try {
      localStorage.setItem(ANNIVERSARY_NOTICE_KEY, JSON.stringify({ date: todayKey, ids: [...notified] }));
    } catch (_) { /* storage is optional */ }
    const key = dateKey(due[0].occurrence.date);
    Dayflow.main.showToast(anniversaryReminderText(due), {
      actionLabel: '查看日期',
      action: () => {
        Dayflow.main.setView('year');
        Dayflow.main.jumpToDate(key);
      }
    });
  }

  function yearOccurrenceNote(entry) {
    const notes = [];
    if (entry.leapAdjusted) notes.push('本年无该闰月，按同月同日');
    if (entry.solarFallback) notes.push('平年 2 月按 28 日');
    else if (entry.dayAdjusted) notes.push('该月为小月，按月末');
    return notes.join('；');
  }

  function toggleCheckIn(key) {
    const date = parseDateKey(key);
    if (!date) return;
    Dayflow.store.state.checkIns = loadCheckIns();
    if (Dayflow.store.state.checkIns[key]) {
      delete Dayflow.store.state.checkIns[key];
      saveCheckIns();
      Dayflow.render.renderAll();
      Dayflow.main.showToast(`已取消 ${date.getMonth() + 1}月${date.getDate()}日 的打卡`);
    } else {
      Dayflow.store.state.checkIns[key] = { at: Date.now(), note: '' };
      saveCheckIns();
      Dayflow.render.renderAll();
      Dayflow.main.showToast(`已在 ${date.getMonth() + 1}月${date.getDate()}日 打卡`);
    }
  }

  function setCheckInNote(key, note) {
    const checkIns = loadCheckIns();
    if (!checkIns[key]) return;
    checkIns[key].note = note.trim().slice(0, 120);
    Dayflow.store.state.checkIns = checkIns;
    saveCheckIns();
  }

  Dayflow.anniversary = {
    anniversaryOccurrencesInYear, dueAnniversaries, anniversaryReminderText, anniversaryAgeText,
    loadAnniversaries, loadCheckIns, anniversaryOccurrencesByDay, anniversaryRuleText, yearOccurrenceNote,
    solarMonthDays, nextAnniversaryOccurrence, validAnniversary, saveAnniversaries, toggleCheckIn,
    setCheckInNote, ANNIVERSARY_KEY, CHECKIN_KEY, checkAnniversaryReminders,
  };
})(globalThis.Dayflow);
