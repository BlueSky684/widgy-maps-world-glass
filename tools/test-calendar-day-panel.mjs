import assert from 'node:assert/strict'
import {dayPanel} from '../lib/calendar-bridge/day-panel.js'

function grid(start, count) {
  const dayZero = Date.parse(start + 'T12:00:00Z')
  return Array.from({length: count}, (_, i) => ({
    date: new Date(dayZero + i * 86400000).toISOString().slice(0, 10), events: []
  }))
}
const local = iso => ({
  toISODate: () => iso.slice(0, 10),
  toFormat: fmt => { assert.equal(fmt, 'HH:mm'); return iso.slice(11, 16) }
})
function event(title, start, end) {
  return {title, uid: 'PRIVATE_ID', location: 'PRIVATE_PLACE', source: 'PRIVATE_SOURCE',
    time: {startMs: Date.parse(start), start: local(start), end: local(end)}}
}
const read = e => { assert.ok(!e.allDay); return e.time }
for (const [start, length] of [['2026-02-01', 28], ['2026-11-29', 35], ['2026-08-30', 42]]) {
  const panel = dayPanel(grid(start, length), read)
  assert.equal(panel.source, 'ok')
  assert.equal(Object.keys(panel).length, length + 1)
  for (let i = 0; i < length; i++) {
    const row = panel['s' + i]
    assert.deepEqual(Object.keys(row).sort(), ['body', 'heading'])
    assert.equal(row.body, 'No events on this day')
    assert.ok(row.heading)
  }
}
const days = grid('2026-11-29', 35)
const morning = event('ישיבה\n\t בחדר \u202eהחדש', '2026-12-22T09:00+02:00', '2026-12-22T11:00+02:00')
days[23].events = [morning]
const selected = () => dayPanel(days, read).s23
assert.equal(selected().heading+'\n\n'+selected().body, 'TUE 22 DEC\n\n09:00 – 11:00\nישיבה בחדר החדש')
assert.doesNotMatch(JSON.stringify(dayPanel(days, read)), /PRIVATE|startMs|location|uid/)
const late = event('Overnight', '2026-12-22T23:30+02:00', '2026-12-23T01:10+02:00')
days[23].events = days[24].events = [late]
assert.equal(selected().body, '23:30 – 24:00\nOvernight')
assert.equal(dayPanel(days, read).s24.body, '00:00 – 01:10\nOvernight')
const all = {title: 'חג', allDay: true}
days[23].events = [late, morning, all, morning, morning, morning]
assert.equal(selected().body, 'ALL DAY\nחג' + '\n\n09:00 – 11:00\nישיבה בחדר החדש'.repeat(3) + '\n+2 more')
days[23].events = [{...all, title: '${widgy.example}'}, {...all, title: '\t'}, {...all, title: 'אֲ'.repeat(46)}]
assert.equal(selected().body, 'ALL DAY\n＄{widgy.example}\n\nALL DAY\nUntitled event\n\nALL DAY\n' + 'אֲ'.repeat(44) + '…')
assert.throws(() => dayPanel(days.slice(1), read), /grid/)
assert.throws(() => dayPanel(grid('2026-12-01', 35), read), /date/)
console.log('Day panel checks passed: 105 slots, Dec 22, empty, Hebrew, all-day, midnight, overflow and privacy.')

import {calendarHandler} from './fixtures/calendar-handler.mjs'
import {BridgeError} from '../lib/calendar-bridge/security.js'
import {renderDots} from '../lib/calendar-bridge/dots.js'
const fakeTime = Date.parse('2026-12-19T19:17:00Z')
const store = new Map(), log = []
let calls=0
const handler=calendarHandler({
  now:()=>fakeTime,remote:()=>({get:async k=>store.get(k),set:async(k,v)=>store.set(k,v)}),
  background:()=>{},info:value=>log.push(value),renderDots,
  unseal:async (token,audience)=>{
    assert.equal(audience,'calendar-widget')
    if(token!=='mock' && token!=='partial')throw new BridgeError('unauthorized',401)
    const sources=[{provider:'icloud',id:'sample',color:1}]
    if(token==='partial')sources.push({provider:'google',id:'bad',color:0})
    return {zone:'Asia/Jerusalem',sources}
  },
  readEvents:async state=>{
    calls++
    if (state.sources[0].id==='bad')throw new BridgeError('google_read_failed',502)
    return [{source:'sample',color:1,uid:'sample',start:'2026-12-22T07:00:00Z',
      end:'2026-12-22T09:00:00Z',title:'Example appointment',location:'Hidden detail'}]
  }
})
async function ask(extra={},method='GET'){
  const res={headers:{},setHeader(k,v){this.headers[k]=v},status(n){this.code=n;return this},
    end(){this.ended=true},send(b){this.body=b},json(b){this.body=b}}
  const q=new URLSearchParams({view:'day-panel-v1',token:'mock',day_zone:'Asia/Jerusalem',offset:'0',...extra})
  await handler({method,url:'/api/calendar-widget?'+q},res)
  return res
}
assert.equal((await ask({token:'invalid'})).code,401)
assert.equal((await ask({},'POST')).code,405)
assert.equal((await ask({offset:13})).code,400)
assert.equal((await ask({day_zone:'bad_zone'})).code,400)
assert.equal((await ask({bounds:'grid'})).code,400)
assert.equal(calls,0)
const picked=await ask()
assert.equal(picked.code,200)
assert.equal(picked.headers['Cache-Control'],'private, no-store')
assert.equal(picked.headers['CDN-Cache-Control'],'no-store')
assert.equal(picked.body.source,'ok')
assert.equal(picked.body.s23.heading+'\n\n'+picked.body.s23.body,'TUE 22 DEC\n\n09:00 – 11:00\nExample appointment')
assert.equal(picked.body.s24.body,'No events on this day')
assert.ok(!JSON.stringify(picked.body).includes('Hidden detail'))
assert.ok((await ask({},'HEAD')).ended)
assert.ok(Buffer.isBuffer((await ask({view:'dots',bounds:'grid'})).body))
assert.equal(calls,1)
for(let offset=0;offset<=12;offset++){
  const response = await ask({offset})
  assert.equal(response.code,200)
  assert.equal(response.body.source,'ok')
  const first=new Date(Date.UTC(2026,11+offset,1))
  const total=new Date(Date.UTC(2026,12+offset,0)).getUTCDate()
  for(let j=0;j<total;j++){
    const data=response.body['s'+(first.getUTCDay()+j)]
    assert.equal(data.heading.split(' ')[1],String(j+1))
  }
}
const partial=await ask({token:'partial'})
assert.equal(partial.code,502)
assert.equal(partial.body.source,'unavailable')
assert.equal(partial.body.s23,undefined)
assert.ok(!/Example appointment|Hidden detail|token=|day_zone=/.test(log.join('\n')))
console.log('PASS authenticated handler fixture, 13 months, partial source, cache, no private data in logs')
