((Dayflow) => {
  'use strict';

  const WEEKDAY_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const WEEKDAY_SHORT = ['日', '一', '二', '三', '四', '五', '六'];
  const MINUTE = 60 * 1000;
  const Lunar = globalThis.DayflowLunar || null;
  const pad2 = (value) => String(value).padStart(2, '0');

  function dateKey(date) {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  }

  function parseDateKey(key) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
    if (!match) return null;
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0, 0);
    if (Number.isNaN(date.getTime())) return null;
    if (date.getFullYear() !== Number(match[1]) || date.getMonth() !== Number(match[2]) - 1 || date.getDate() !== Number(match[3])) return null;
    return date;
  }

  function startOfDay(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
  }

  function startOfMonth(date) {
    return new Date(date.getFullYear(), date.getMonth(), 1, 12, 0, 0, 0);
  }

  function addDays(date, count) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + count, 12, 0, 0, 0);
  }

  function addMonths(date, count) {
    return new Date(date.getFullYear(), date.getMonth() + count, 1, 12, 0, 0, 0);
  }

  function startOfWeek(date, weekStart = 1) {
    const day = date.getDay();
    const diff = (day - weekStart + 7) % 7;
    return addDays(date, -diff);
  }

  function sameDay(a, b) {
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  }

  function isToday(date) {
    return sameDay(date, new Date());
  }

  function toMinutes(time) {
    const match = /^(\d{1,2}):(\d{2})$/.exec(String(time || ''));
    if (!match) return null;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (hours > 24 || minutes > 59) return null;
    if (hours === 24 && minutes !== 0) return null;
    return hours * 60 + minutes;
  }

  function normalizeTime(time, fallback = '') {
    const total = toMinutes(time);
    if (total === null) return fallback;
    if (total >= 1440) return '23:59';
    return `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`;
  }

  function minutesToTime(total) {
    const safe = Math.max(0, Math.min(1439, Math.round(total)));
    return `${pad2(Math.floor(safe / 60))}:${pad2(safe % 60)}`;
  }

  function formatRange(start, end) {
    return `${start}–${end}`;
  }

  function formatMonthDay(date) {
    return `${date.getMonth() + 1}月${date.getDate()}日`;
  }

  function formatFullDate(date) {
    return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
  }

  function lunarOf(date) {
    if (!Lunar || !date) return null;
    return Lunar.solarToLunar(date.getFullYear(), date.getMonth() + 1, date.getDate());
  }

  function lunarLabel(date, style = 'full') {
    if (!Lunar || !date) return '农历—';
    return Lunar.formatSolarLunar(date.getFullYear(), date.getMonth() + 1, date.getDate(), style);
  }

  function lunarMonthLabel(date) {
    const lunar = lunarOf(date);
    return lunar && Lunar ? Lunar.lunarMonthName(lunar.month, lunar.isLeap) : '农历—';
  }

  function formatDateWithLunar(date) {
    return `${formatFullDate(date)} · ${lunarLabel(date, 'full')}`;
  }

  function lunarYearName(date) {
    const lunar = lunarOf(date);
    if (!lunar) return '';
    const stems = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'];
    const branches = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
    const index = ((lunar.year - 4) % 60 + 60) % 60;
    return `${stems[index % 10]}${branches[index % 12]}年`;
  }

  function lunarYearRangeLabel(start, end) {
    const names = [...new Set([lunarYearName(start), lunarYearName(end)].filter(Boolean))];
    return names.length ? `农历${names.map((name, index) => index + 1 === names.length ? name : name.slice(0, -1)).join(' / ')}` : '';
  }

  function lunarRangeLabel(start, end) {
    const first = lunarOf(start);
    const last = lunarOf(end);
    if (!first || !last) return '农历—';
    const sameMonth = first.year === last.year && first.month === last.month && first.isLeap === last.isLeap;
    return `${lunarLabel(start)}—${lunarLabel(end, sameMonth ? 'day' : 'monthDay')}`;
  }

  const solarTermCache = new Map();

  function solarTermMapForYear(year) {
    if (!Lunar) return new Map();
    if (solarTermCache.has(year)) return solarTermCache.get(year);
    const map = Lunar.solarTermMap(year);
    solarTermCache.set(year, map);
    return map;
  }

  function solarTermForDate(date) {
    return solarTermMapForYear(date.getFullYear()).get(dateKey(date)) || null;
  }

  function formatDuration(minutes) {
    if (minutes <= 0) return '0 分钟';
    if (minutes < 60) return `${minutes} 分钟`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
  }

  function formatDurationShort(minutes) {
    if (!minutes) return '0';
    if (minutes < 60) return `${minutes} 分`;
    const hours = minutes / 60;
    return Number.isInteger(hours) ? `${hours} 小时` : `${Math.floor(hours)} 小时 ${minutes % 60} 分`;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function makeId() {
    try {
      if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    } catch (_) { /* noop */ }
    return `ev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function snapMinutes(value, step = 1) {
    return Math.round(value / step) * step;
  }

  function isoWeekNumber(date) {
    const target = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    const dayNum = (target.getUTCDay() + 6) % 7;
    target.setUTCDate(target.getUTCDate() - dayNum + 3);
    const firstThursday = new Date(Date.UTC(target.getUTCFullYear(), 0, 4));
    const firstDayNum = (firstThursday.getUTCDay() + 6) % 7;
    firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDayNum + 3);
    return 1 + Math.round((target - firstThursday) / (7 * 86400000));
  }

  function eventStartDate(event) {
    const date = parseDateKey(event.date);
    if (!date) return null;
    const mins = toMinutes(event.start) || 0;
    date.setHours(Math.floor(mins / 60), mins % 60, 0, 0);
    return date;
  }

  function eventEndDate(event) {
    const date = parseDateKey(event.date);
    if (!date) return null;
    const mins = toMinutes(event.end) || 0;
    date.setHours(Math.floor(mins / 60), mins % 60, 0, 0);
    return date;
  }

  function eventDuration(event) {
    return Math.max(0, (toMinutes(event.end) || 0) - (toMinutes(event.start) || 0));
  }

  Dayflow.date = {
    lunarYearName, lunarRangeLabel, lunarYearRangeLabel, clamp, parseDateKey, normalizeTime, toMinutes,
    startOfWeek, dateKey, addDays, makeId, Lunar, startOfDay, startOfMonth, solarTermMapForYear,
    isoWeekNumber, WEEKDAY_CN, lunarLabel, isToday, formatMonthDay, eventDuration, formatDurationShort,
    minutesToTime, WEEKDAY_SHORT, escapeHtml, formatDateWithLunar, eventStartDate, eventEndDate, sameDay,
    pad2, formatRange, formatDuration, formatFullDate, lunarMonthLabel, snapMinutes, addMonths,
  };
})(globalThis.Dayflow);
