((Dayflow) => {
  'use strict';

  const { eventStartDate, eventEndDate, dateKey } = Dayflow.date;
  const { COLOR_NAMES } = Dayflow.config;
  const { state } = Dayflow.store;
  const { isNativeApp } = Dayflow.dom;

  function icsEscape(value) {
    return String(value == null ? '' : value)
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
      .replace(/\\/g, '\\\\')
      .replace(/\r\n?|\n/g, '\\n')
      .replace(/,/g, '\\,')
      .replace(/;/g, '\\;');
  }

  function icsUtc(date) {
    return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  }

  function icsUid(id) {
    if (/^[a-zA-Z0-9-]+$/.test(id)) return `${id}@dayflow.local`;
    // Encode all UTF-16 code units so even differently formed Unicode IDs remain distinct.
    const encoded = Array.from({ length: id.length }, (_, index) => id.charCodeAt(index).toString(16).padStart(4, '0'));
    return `u.${encoded.join('')}@dayflow.local`;
  }

  function icsFold(line) {
    const encoder = new TextEncoder();
    let result = '';
    let current = '';
    let bytes = 0;
    for (const character of line) {
      const size = encoder.encode(character).length;
      if (bytes + size > 75) {
        result += `${current}\r\n `;
        current = character;
        bytes = 1 + size;
      } else {
        current += character;
        bytes += size;
      }
    }
    return result + current;
  }

  function buildIcs(events, now = new Date()) {
    const stamp = icsUtc(now);
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Dayflow//Dayflow Calendar//CN',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'X-WR-CALNAME:时序 Dayflow'
    ];
    if (zone && /^[A-Za-z0-9_+\/-]+$/.test(zone)) lines.push(`X-WR-TIMEZONE:${zone}`);
    const sorted = events.slice().sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
    for (const event of sorted) {
      lines.push(
        'BEGIN:VEVENT',
        `UID:${icsUid(event.id)}`,
        `DTSTAMP:${stamp}`,
        `DTSTART:${icsUtc(eventStartDate(event))}`,
        `DTEND:${icsUtc(eventEndDate(event))}`,
        `SUMMARY:${icsEscape(event.title)}`,
        `CATEGORIES:${icsEscape(COLOR_NAMES[event.color] || '日程')}`
      );
      if (event.notes) lines.push(`DESCRIPTION:${icsEscape(event.notes)}`);
      lines.push('END:VEVENT');
    }
    lines.push('END:VCALENDAR');
    return lines.map(icsFold).join('\r\n') + '\r\n';
  }

  function exportIcs() {
    const now = new Date();
    Dayflow.backup.downloadFile(`dayflow-${dateKey(now)}.ics`, buildIcs(state.events, now), 'text/calendar;charset=utf-8');
    if (!isNativeApp && !window.__dayflowDesktopDownload) Dayflow.main.showToast('日历文件已导出');
  }

  Dayflow.ics = {
    icsFold, buildIcs, exportIcs,
  };
})(globalThis.Dayflow);
