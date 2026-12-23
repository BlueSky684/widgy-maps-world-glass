import {calendarGrid} from './calendar-grid.js'
import {automaticFlight} from './flight-route.js'

// Presentation only. The caller supplies validated, deduplicated days in widget time.
const weekdays = 'SUN MON TUE WED THU FRI SAT'.split(' ')
const months = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ')
const graphemes = new Intl.Segmenter('he', {granularity: 'grapheme'})

function plain(value) {
  return String(value || '').replace(/[\p{Cc}\s\u202a-\u202e\u2066-\u2069]+/gu, ' ')
    .replace(/\$\{/gu, '＄{').trim()
}

function title(value) {
  const clean = plain(value) || 'Untitled event'
  const chars = Array.from(graphemes.segment(clean), part => part.segment)
  return chars.length > 45 ? chars.slice(0, 44).join('') + '…' : clean
}

function label(time, date) {
  if (!time) return 'ALL DAY'
  const from = time.start.toISODate() < date ? '00:00' : time.start.toFormat('HH:mm')
  const to = time.end.toISODate() > date ? '24:00' : time.end.toFormat('HH:mm')
  return from === to ? from : from + ' – ' + to
}

// V1 uses absolute grid slots, including padding. V2 uses only the
// requested month. Its 28–31 consecutive slots never collide modulo 31.
export function dayPanel(days, readTime, month = null, options = null) {
  if (options?.version === 5) {
    const panel = precisePanel(days, readTime, month, {...options, version:4})
    return packedMonth(panel, options.offset)
  }
  if (options?.version === 3 || options?.version === 4) return precisePanel(days, readTime, month, options)
  if (![28, 35, 42].includes(days.length)) throw Error('Invalid calendar grid')
  const panel = {source: 'ok'}
  const first = month ? month.weekday % 7 : 0
  const count = month ? month.daysInMonth : days.length
  const start = month?.toISODate()
  const marks = month ? Array(42).fill('0') : null
  if (month) {
    if (!month.isValid || month.day !== 1 || days[first]?.date !== start ||
        Math.ceil((first + count) / 7) * 7 !== days.length)
      throw Error('Invalid month window')
    for (let k = 0; k < 31; k++) panel['k' + k] = {text: 'Choose a day'}
  }
  for (let i = first; i < first + count; i++) {
    const {date, events} = days[i]
    if (month && date !== start.slice(0, 8) + String(i - first + 1).padStart(2, '0'))
      throw Error('Invalid month sequence')
    const d = new Date(date + 'T12:00:00Z')
    if (d.getUTCDay() !== i % 7 || d.toISOString().slice(0, 10) !== date)
      throw Error('Invalid calendar date')
    const heading = weekdays[i % 7] + ' ' + d.getUTCDate() + ' ' + months[d.getUTCMonth()]
    const rows = events.map(event => ({event, time: event.allDay ? null : readTime(event)}))
      .sort((a, b) => Number(!!a.time) - Number(!!b.time) || (a.time?.startMs ?? 0) - (b.time?.startMs ?? 0))
      .slice(0, 4).map(({event, time}) => label(time, date) + '\n' + title(event.title))
    let body = rows.join('\n\n') || 'No events on this day'
    if (events.length > 4) body += '\n+' + (events.length - 4) + ' more'
    if (month) {
      let mask = 0
      // eventsByDay validated the 0..3 color index. One bit per source color.
      for (const event of events) mask |= 1 << event.color
      marks[i] = mask.toString(16)
      panel['k' + (i % 31)] = {text: heading + '\n\n' + body}
    } else {
      panel['s' + i] = {heading, body}
    }
  }
  if (month) panel.marks = marks.join('')
  return panel
}

// Only ASCII data without script delimiters may enter the widget template.
// A malformed lone surrogate becomes U+FFFD. Valid pairs stay intact.
function packedMonth(panel, offset) {
  const fields = ['V5',panel.scope,offset,panel.month.replace('-',''),panel.weeks,panel.marks]
  for (let i = 0; i < 35; i++) {
    const {date,text} = panel['g' + i]
    if (!date) {
      fields.push('-')
      continue
    }
    const separator = text.indexOf('\n\n')
    if (separator < 1 || date.slice(0,7) !== panel.month) throw Error('Invalid month body')
    const body = text.slice(separator + 2)
    const encoded = body === 'No events on this day' ? '' :
      encodeURIComponent(body.replace(/\p{Cs}/gu,'\uFFFD')).replace(/'/g,'%27')
    fields.push(date.slice(8) + ':' + encoded)
  }
  fields.push('Z')
  const value = fields.join('|')
  if (/[^A-Za-z0-9!~_.*%():|-]/.test(value)) throw Error('Invalid panel encoding')
  return value
}

// V3 keeps full provider text. The heading and the event list travel together
// so the widget cannot pair a title field with a separately refreshed date.
function fullTime(event, time, date) {
  const {start, end, startMs, endMs} = time
  const civil = t => t.toFormat('d LLL yyyy', {locale:'en'}).toUpperCase()
  if (event.allDay) {
    const last = end.minus({days:1})
    return last.toISODate() <= start.toISODate() ? 'ALL DAY' : 'ALL DAY · ' + civil(start) + ' – ' + civil(last)
  }
  const clock = t => t.toFormat(t.second || t.millisecond ? 'HH:mm:ss' : 'HH:mm')
  const route = automaticFlight(event)
  if (route?.departure && route.arrival) {
    const endpoint = (t, airport) => {
      const local = t.setZone(airport.zone)
      if (!local.isValid) throw Error('Invalid route zone')
      return plain(airport.label || airport.airport) + ' · ' + civil(local) + ' ' + clock(local) + ' ' + local.toFormat('ZZ')
    }
    return endpoint(start, route.departure) + '\n→ ' + endpoint(end, route.arrival)
  }
  // Incomplete route recognition never justifies inferring an airport clock.
  // Preserve both actual dates for events spanning a local midnight.
  const dates = start.toISODate() !== date || end.toISODate() !== date
  const offsets = start.offset !== end.offset || start.getPossibleOffsets().length > 1 || end.getPossibleOffsets().length > 1
  const local = t => (dates ? civil(t) + ' ' : '') + clock(t) + (offsets ? ' ' + t.toFormat('ZZ') : '')
  const times = startMs === endMs ? local(start) : local(start) + ' – ' + local(end)
  return route ? times + ' · ' + time.zone : times
}

// V4 uses 35 reusable text fields. Map a validated, in-month grid position
// to its field. The 42 marker positions always stay in calendar order.
function displayField(weeks, position) {
  if (weeks === 4) return position < 14 ? position : position + 7
  if (weeks === 5) return position
  // Six-week months always have a Friday or Saturday start and end by
  // Monday. Reuse the seven otherwise unreachable fields for week four.
  if (weeks !== 6 || position < 5 || position > 36) throw Error('Invalid display position')
  if (position < 21) return position
  if (position < 28) return [0,1,2,3,4,30,31][position - 21]
  return position - 7
}

// Offset is signed months from the scope month (-12..12 for the packed
// year panels); the handler still restricts day-panel-v3/v4 to 0..12.
function precisePanel(days, readTime, month, {version, window, scope, offset, sources}) {
  const {zone, weeks} = window
  const first = month.weekday % 7
  if (!month.isValid || month.day !== 1 || month.zoneName !== month.setZone(zone).zoneName || !month.equals(window.month) ||
      !Number.isInteger(offset) || offset < -12 || offset > 12 || !/^\d{8}$/.test(scope) ||
      month.minus({months:offset}).set({day:Number(scope.slice(6))}).toFormat('yyyyMMdd') !== scope ||
      weeks !== Math.ceil((first + month.daysInMonth) / 7) || days.length !== weeks * 7)
    throw Error('Invalid panel window')
  const grid = calendarGrid(window)
  const allowed = new Map()
  for (const source of sources) {
    if (!source.id || allowed.has(source.id) || !['google','icloud','apple-holidays'].includes(source.provider) ||
        !Number.isInteger(source.color) || source.color < 0 || source.color > 3)
      throw Error('Invalid panel source')
    allowed.set(source.id, source)
  }
  if (!allowed.size) throw Error('Missing panel sources')
  const panel = {source:'ok', scope, month:month.toFormat('yyyy-MM'), zone, weeks}
  if (version === 4) {
    for (let i = 0; i < 35; i++) panel['g' + i] = {date:'',text:'Select a day'}
  }
  const marks = Array(42).fill('0')
  let bytes = 0
  for (let i = 0; i < 42; i++) {
    const cell = grid[i]
    if (i < days.length && (!cell || days[i].date !== cell.date || !Array.isArray(days[i].events) ||
        cell.date !== month.plus({days:i-first}).toISODate() ||
        new Date(cell.date + 'T12:00:00Z').getUTCDay() !== i % 7))
      throw Error('Invalid panel grid')
    if (i < first || i >= first + month.daysInMonth) {
      if (version === 3) panel['s' + i] = {date:'',text:'Choose a day'}
      continue
    }
    const {date,events} = days[i]
    const heading = weekdays[i % 7] + ' ' + (i-first+1) + ' ' + months[month.month-1] + ' ' + month.year
    let mask = 0
    const rows = events.map(event => {
      const source = allowed.get(event.source)
      if (!source || event.color !== source.color || (event.provider !== undefined && event.provider !== source.provider))
        throw Error('Unexpected panel source')
      const time = readTime(event)
      const {startMs,endMs} = time
      if (time.zone !== zone || !Number.isFinite(startMs) || !Number.isFinite(endMs) ||
          endMs < startMs || startMs >= cell.endMs ||
          (startMs === endMs ? startMs < cell.startMs : endMs <= cell.startMs))
        throw Error('Unexpected panel date')
      mask |= 1 << event.color
      return {event,time}
    }).sort((a,b) => Number(!!b.event.allDay) - Number(!!a.event.allDay) || a.time.startMs - b.time.startMs)
    marks[i] = mask.toString(16)
    const entries = rows.map(({event,time}) => {
      const content = [fullTime(event,time,date), plain(event.title) || 'Untitled event', plain(event.location)]
        .filter(Boolean).join('\n')
      // Fail the request as a whole if the service cannot deliver the body.
      // Leave room for the 42 headers and JSON envelope.
      bytes += Buffer.byteLength(JSON.stringify(content)) + 4
      if (bytes > 4_000_000) throw Error('Panel too large')
      return content
    })
    const key = version === 4 ? 'g' + displayField(weeks, i) : 's' + i
    if (version === 4 && panel[key]?.date !== '') throw Error('Invalid display field')
    panel[key] = {date, text:heading + '\n\n' + (entries.join('\n\n') || 'No events on this day')}
  }
  panel.marks = marks.join('')
  return panel
}
