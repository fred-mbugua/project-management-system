// ══════════════════════════════════════════════════════════════════════
// RFC 5545 iCalendar (.ics) Generator & External Calendar Deep-Link Utils
// Works universally with Google Calendar, Apple Calendar, Outlook,
// Thunderbird, Fastmail, and Nextcloud Calendar.
// ══════════════════════════════════════════════════════════════════════

export interface IcsEventInput {
  uid: string;
  title: string;
  description?: string;
  location?: string;
  url?: string;
  category?: string;
  start: Date;
  end?: Date | null;
  allDay?: boolean;
  alarmMinutesBefore?: number;
}

/**
 * Escape text per RFC 5545 Section 3.3.11
 */
export function escapeIcsText(raw: string | null | undefined): string {
  if (!raw) return '';
  return String(raw)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

/**
 * Fold long iCalendar lines to <= 75 characters using CRLF + space continuation
 */
export function foldIcsLine(line: string): string {
  if (line.length <= 75) return line;
  const parts: string[] = [];
  let remaining = line;
  parts.push(remaining.slice(0, 75));
  remaining = remaining.slice(75);
  while (remaining.length > 0) {
    parts.push(' ' + remaining.slice(0, 74));
    remaining = remaining.slice(74);
  }
  return parts.join('\r\n');
}

export function formatIcsDateOnly(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

export function formatIcsDateTimeUtc(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return `${y}${m}${d}T${hh}${mm}${ss}Z`;
}

function addDaysUtc(date: Date, days: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days));
}

function sanitizeUid(raw: string): string {
  return String(raw || 'event').replace(/[^A-Za-z0-9@._-]/g, '-');
}

/**
 * Generate a complete RFC 5545 VCALENDAR string
 */
export function buildIcsCalendar(params: {
  calendarName: string;
  calendarDescription?: string;
  prodId?: string;
  events: IcsEventInput[];
}): string {
  const nowStamp = formatIcsDateTimeUtc(new Date());
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${escapeIcsText(params.prodId || '-//PM & ERP SaaS//Operations Calendar//EN')}`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(params.calendarName)}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
  ];

  if (params.calendarDescription) {
    lines.push(`X-WR-CALDESC:${escapeIcsText(params.calendarDescription)}`);
  }

  for (const ev of params.events) {
    if (!ev.start || isNaN(ev.start.getTime())) continue;
    const isAllDay = ev.allDay !== false;
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${sanitizeUid(ev.uid)}`);
    lines.push(`DTSTAMP:${nowStamp}`);

    if (isAllDay) {
      const startDay = formatIcsDateOnly(ev.start);
      const endDateObj =
        ev.end && !isNaN(ev.end.getTime()) && ev.end.getTime() > ev.start.getTime()
          ? ev.end
          : addDaysUtc(ev.start, 1);
      lines.push(`DTSTART;VALUE=DATE:${startDay}`);
      lines.push(`DTEND;VALUE=DATE:${formatIcsDateOnly(endDateObj)}`);
    } else {
      const endDateObj =
        ev.end && !isNaN(ev.end.getTime()) && ev.end.getTime() > ev.start.getTime()
          ? ev.end
          : new Date(ev.start.getTime() + 60 * 60 * 1000);
      lines.push(`DTSTART:${formatIcsDateTimeUtc(ev.start)}`);
      lines.push(`DTEND:${formatIcsDateTimeUtc(endDateObj)}`);
    }

    lines.push(`SUMMARY:${escapeIcsText(ev.title)}`);
    if (ev.description) {
      lines.push(`DESCRIPTION:${escapeIcsText(ev.description)}`);
    }
    if (ev.location) {
      lines.push(`LOCATION:${escapeIcsText(ev.location)}`);
    }
    if (ev.url && /^https?:\/\//i.test(ev.url)) {
      lines.push(`URL:${ev.url.replace(/[\r\n]/g, '')}`);
    }
    if (ev.category) {
      lines.push(`CATEGORIES:${escapeIcsText(ev.category)}`);
    }

    if (typeof ev.alarmMinutesBefore === 'number' && ev.alarmMinutesBefore > 0) {
      lines.push('BEGIN:VALARM');
      lines.push('ACTION:DISPLAY');
      lines.push(`DESCRIPTION:${escapeIcsText(ev.title)}`);
      lines.push(`TRIGGER:-PT${Math.round(ev.alarmMinutesBefore)}M`);
      lines.push('END:VALARM');
    }

    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return lines.map(foldIcsLine).join('\r\n') + '\r\n';
}

/**
 * Build a direct "Add to Google Calendar" URL for a single event
 */
export function buildGoogleCalendarAddUrl(ev: {
  title: string;
  description?: string;
  location?: string;
  start: Date;
  end?: Date | null;
  allDay?: boolean;
}): string {
  const url = new URL('https://calendar.google.com/calendar/render');
  url.searchParams.set('action', 'TEMPLATE');
  url.searchParams.set('text', ev.title);

  if (ev.allDay !== false) {
    const startStr = formatIcsDateOnly(ev.start);
    const endDate =
      ev.end && !isNaN(ev.end.getTime()) && ev.end.getTime() > ev.start.getTime()
        ? ev.end
        : addDaysUtc(ev.start, 1);
    url.searchParams.set('dates', `${startStr}/${formatIcsDateOnly(endDate)}`);
  } else {
    const endDate =
      ev.end && !isNaN(ev.end.getTime()) && ev.end.getTime() > ev.start.getTime()
        ? ev.end
        : new Date(ev.start.getTime() + 60 * 60 * 1000);
    url.searchParams.set('dates', `${formatIcsDateTimeUtc(ev.start)}/${formatIcsDateTimeUtc(endDate)}`);
  }

  if (ev.description) url.searchParams.set('details', ev.description);
  if (ev.location) url.searchParams.set('location', ev.location);
  return url.toString();
}

/**
 * Build a direct "Add to Outlook Web" URL for a single event
 */
export function buildOutlookCalendarAddUrl(ev: {
  title: string;
  description?: string;
  location?: string;
  start: Date;
  end?: Date | null;
  allDay?: boolean;
}): string {
  const url = new URL('https://outlook.live.com/calendar/0/deeplink/compose');
  url.searchParams.set('path', '/calendar/action/compose');
  url.searchParams.set('rru', 'addevent');
  url.searchParams.set('subject', ev.title);

  const isAllDay = ev.allDay !== false;
  url.searchParams.set('allday', isAllDay ? 'true' : 'false');

  if (isAllDay) {
    const startIso = ev.start.toISOString().split('T')[0];
    const endDate =
      ev.end && !isNaN(ev.end.getTime()) && ev.end.getTime() > ev.start.getTime()
        ? ev.end
        : addDaysUtc(ev.start, 1);
    url.searchParams.set('startdt', startIso);
    url.searchParams.set('enddt', endDate.toISOString().split('T')[0]);
  } else {
    const endDate =
      ev.end && !isNaN(ev.end.getTime()) && ev.end.getTime() > ev.start.getTime()
        ? ev.end
        : new Date(ev.start.getTime() + 60 * 60 * 1000);
    url.searchParams.set('startdt', ev.start.toISOString());
    url.searchParams.set('enddt', endDate.toISOString());
  }

  if (ev.description) url.searchParams.set('body', ev.description);
  if (ev.location) url.searchParams.set('location', ev.location);
  return url.toString();
}
