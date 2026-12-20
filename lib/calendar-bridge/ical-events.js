import {DateTime} from 'luxon';
import ICAL from 'ical.js';
import {BridgeError} from './security.js';
import {sourceZone} from './source-timezones.js';
const displayText = (value, fallback = '') => String(value || fallback).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 500);
// Split from dots.js so ical.js is only loaded when an iCloud/holiday
// source is actually read, not on every calendar-widget cold start.
export function icalEvents(objects, source, window) {
  const result = [];
  for (const object of objects) {
    if (typeof object.data !== 'string' || object.data.length > 5000000) throw new BridgeError('invalid_calendar_data',502);
    const root = new ICAL.Component(ICAL.parse(object.data));
    for (const z of root.getAllSubcomponents('vtimezone')) {
      const id = z.getFirstPropertyValue('tzid');
      if (id) ICAL.TimezoneService.register(id, new ICAL.Timezone(z));
    }
    const components = root.getAllSubcomponents('vevent');
    const masters = components.filter(c => !c.hasProperty('recurrence-id'));
    const exceptions = components.filter(c => c.hasProperty('recurrence-id'));
    function append(event, start, end) {
      if (String(event.component.getFirstPropertyValue('status') || '').toUpperCase() === 'CANCELLED') return;
      if (!start || !end) throw new BridgeError('invalid_calendar_data',502);
      const asString = (t,property) => {
        if (t.isDate) return t.toString();
        if (t.zone === ICAL.Timezone.localTimezone) {
          // Floating values have no UTC offset: interpret them in the chosen widget zone.
          const tzid=event.component.getFirstProperty(property)?.getParameter('tzid');
          const dt = DateTime.fromISO(t.toString(),{zone:tzid || window.zone});
          if (!dt.isValid) throw new BridgeError('invalid_calendar_data',502);
          return dt.toISO();
        }
        return t.toJSDate().toISOString();
      };
      const startISO=asString(start,'dtstart'), endISO=asString(end,'dtend');
      const s=DateTime.fromISO(startISO,{zone:window.zone}), e=DateTime.fromISO(endISO,{zone:window.zone});
      if (s >= window.end || e < window.start) return;
      if (result.length >= 20000) throw new BridgeError('event_limit',502);
      result.push({uid:event.uid, source:source.id, provider:source.provider, color:source.color,
        title:displayText(event.summary, '(Untitled event)'), location:displayText(event.location),
        allDay:start.isDate, start:startISO, end:endISO,
        startTimeZone:start.isDate ? '' : sourceZone(event.component.getFirstProperty('dtstart')?.getParameter('tzid') || (start.zone === ICAL.Timezone.utcTimezone ? 'UTC' : '')),
        endTimeZone:end.isDate ? '' : sourceZone(event.component.getFirstProperty('dtend')?.getParameter('tzid') || (end.zone === ICAL.Timezone.utcTimezone ? 'UTC' : ''))});
    }
    for (const component of masters) {
      const event = new ICAL.Event(component);
      if (String(component.getFirstPropertyValue('status') || '').toUpperCase() === 'CANCELLED') continue;
      for (const c of exceptions) if (c.getFirstPropertyValue('uid') === event.uid) event.relateException(new ICAL.Event(c));
      if (!event.isRecurring()) { append(event, event.startDate, event.endDate); continue; }
      const iterator = event.iterator();
      let time, steps = 0;
      while ((time = iterator.next())) {
        if (++steps > 50000) throw new BridgeError('recurrence_limit',502);
        // Include overrides separately below, including ones moved into the window.
        if (time.toJSDate().getTime() >= window.end.toMillis()) break;
        const occurrence = event.getOccurrenceDetails(time);
        append(occurrence.item, occurrence.startDate, occurrence.endDate);
      }
    }
    // Expanded CalDAV responses can consist solely of RECURRENCE-ID components.
    // Also preserve moved exceptions whose original occurrence was beyond the range.
    for (const c of exceptions) { const e = new ICAL.Event(c); append(e,e.startDate,e.endDate); }
  }
  return result;
}
