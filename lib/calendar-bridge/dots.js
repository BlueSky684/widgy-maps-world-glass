import {DateTime} from 'luxon';
import {BridgeError} from './security.js';
import {DOT_FRAME} from './dots-frame.js';
import {eventTimes} from './event-times.js';
import {calendarGrid} from './calendar-grid.js';
import {sourceZone} from './source-timezones.js';

export const COLORS = Object.freeze(['#46A8EF','#B67ADE','#EAB14B','#9ACF68']);
export const DEFAULT_ZONE = 'Asia/Jerusalem';
const displayText = (value, fallback = '') => String(value || fallback).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 500);
// Ignore leading emoji, punctuation and numbers; mixed titles follow their first letter.
// Keep the same language groups in TODAY and dots, before the four-event limit.
function titleLanguageRank(title) {
  const firstLetter = String(title || '').match(/\p{Letter}/u)?.[0] || '';
  if (/\p{Script=Latin}/u.test(firstLetter)) return 0;
  if (/\p{Script=Hebrew}/u.test(firstLetter)) return 1;
  return 2;
}
export function monthWindow({offset = 0, zone = DEFAULT_ZONE, now = new Date()} = {}) {
  if (!Number.isInteger(offset) || offset < -12 || offset > 12) throw new BridgeError('invalid_month');
  const month = DateTime.fromJSDate(now, {zone}).startOf('month').plus({months:offset});
  if (!month.isValid) throw new BridgeError('invalid_timezone');
  const lead = month.weekday % 7;
  const weeks = Math.ceil((lead + month.daysInMonth) / 7);
  const start = month.minus({days:lead});
  const end = start.plus({days:weeks * 7});
  return {month, start, end, weeks, zone};
}
export function googleEvents(items, source) {
  return items.filter(e => e.status !== 'cancelled' && e.start && e.end).map(e => ({
    uid:e.iCalUID || `${source.id}:${e.id}`, source:source.id, color:source.color,
    provider:source.provider, title:displayText(e.summary, '(Untitled event)'), location:displayText(e.location),
    allDay:Boolean(e.start.date), start:e.start.date || e.start.dateTime, end:e.end.date || e.end.dateTime,
    startTimeZone:e.start.date ? '' : sourceZone(e.start.timeZone),
    endTimeZone:e.end.date ? '' : sourceZone(e.end.timeZone),
    providerEventType:typeof e.eventType === 'string' ? e.eventType.slice(0,64) : ''
  }));
}
export function eventsByDay(events, window) {
  const boundaries=calendarGrid(window);
  // Event lists belong solely to this snapshot; never place them in the grid.
  const days=boundaries.map(day=>({date:day.date,events:[]}));
  const seen = new Set();
  const sorted = events.map(event => {
    if (!Number.isInteger(event.color) || !COLORS[event.color]) throw new BridgeError('invalid_color');
    const {start,end,startMs,endMs} = eventTimes(event,window.zone);
    if (!start.isValid || !end.isValid || end < start) throw new BridgeError('invalid_event_dates',502);
    return {event,start,end,startMs,endMs,languageRank:titleLanguageRank(event.title)};
  }).sort((a,b) => a.languageRank-b.languageRank || a.startMs-b.startMs || Number(Boolean(b.event.allDay))-Number(Boolean(a.event.allDay)) || a.event.color-b.event.color ||
    String(a.event.uid).localeCompare(String(b.event.uid)) || String(a.event.source).localeCompare(String(b.event.source)));
  for (const {event,start,end,startMs,endMs} of sorted) {
    // UID + occurrence boundaries deduplicates copies of the same invitation.
    // Distinct holiday publishers remain separate when the owner selects both.
    const key = `${event.uid || event.source}|${start.toISO()}|${end.toISO()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const point = end.equals(start);
    for (const [i,day] of days.entries()) {
      const {startMs:dayStart,endMs:dayEnd}=boundaries[i];
      const overlaps = point ? startMs >= dayStart && startMs < dayEnd : startMs < dayEnd && endMs > dayStart;
      if (overlaps) day.events.push(event);
    }
  }
  return days;
}
export function dayDots(events, window, preparedDays = eventsByDay(events,window)) {
  return preparedDays.map(day => ({date:day.date,count:day.events.length,dots:day.events.slice(0,4).map(e=>e.color)}));
}
export async function renderDots(events, window, {bounds='full',preparedDays}={}) {
  if(!['full','grid'].includes(bounds))throw new BridgeError('invalid_bounds');
  // TODAY and event parsing need no native image engine. Keep the exact same
  // renderer for dots, loading it only when a PNG must be produced.
  const {default:sharp}=await import('sharp');
  const days = dayDots(events,window,preparedDays);
  const circles = days.flatMap((day,i) => day.dots.map((color,j) => {
    const cx = 48 + (i % 7 + .5) * 554/7 + (j - (day.dots.length-1)/2) * 11;
    const cy = 423 + (Math.floor(i/7) + .5) * 560/window.weeks + 42;
    return `<circle cx="${cx}" cy="${cy}" r="3.5" fill="${COLORS[color]}"/>`;
  })).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1135" height="1184" viewBox="0 0 1135 1184">${circles}</svg>`;
  const image=sharp(Buffer.from(svg),{density:144});
  // Crop after the exact original SVG rasterization: preserve every visible
  // pixel, density and subpixel position, including the anti-aliased edges.
  if(bounds==='grid')image.extract({left:DOT_FRAME.left*DOT_FRAME.scale,top:DOT_FRAME.top*DOT_FRAME.scale,
    width:DOT_FRAME.width*DOT_FRAME.scale,height:DOT_FRAME.height*DOT_FRAME.scale});
  return image.png().toBuffer();
}
