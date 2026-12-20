// Presentation only. The caller supplies validated, deduplicated days in widget time.
const weekdays = 'SUN MON TUE WED THU FRI SAT'.split(' ')
const months = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ')
const graphemes = new Intl.Segmenter('he', {granularity: 'grapheme'})

function title(value) {
  const clean = String(value || '').replace(/[\p{Cc}\s\u202a-\u202e\u2066-\u2069]+/gu, ' ')
    .replace(/\$\{/gu, '＄{').trim() || 'Untitled event'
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
export function dayPanel(days, readTime, month = null) {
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
