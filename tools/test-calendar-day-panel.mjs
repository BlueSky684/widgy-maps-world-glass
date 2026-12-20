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

// V2 delivers the actual month in 31 reusable slots. No neighboring
// title, duration or color may leak in through the padding cells.
import {monthWindow,eventsByDay} from '../lib/calendar-bridge/dots.js'
import {eventTimes} from '../lib/calendar-bridge/event-times.js'
const v2='day-panel-v2'
const askV2=(extra={},method='GET')=>ask({view:v2,...extra},method)
assert.equal((await askV2({token:'invalid'})).code,401)
assert.equal((await askV2({},'POST')).code,405)
assert.equal((await askV2({bounds:'grid'})).code,400)
assert.equal((await askV2({offset:13})).code,400)
assert.equal((await askV2({day_zone:'unknown_zone'})).code,400)
assert.equal((await ask({view:'day-panel-v3'})).code,400)
const dec=await askV2()
assert.equal(dec.code,200)
assert.equal(dec.headers['X-Calendar-Panel'],v2)
assert.equal(dec.headers['Cache-Control'],'private, no-store')
assert.equal(dec.headers['CDN-Cache-Control'],'no-store')
assert.equal(dec.body.k23.text,'TUE 22 DEC\n\n09:00 – 11:00\nExample appointment')
assert.equal(dec.body.marks,'0'.repeat(23)+'2'+'0'.repeat(18))
assert.equal(dec.body.k0.text,'WED 30 DEC\n\nNo events on this day')
assert.equal(dec.body.k1.text,'THU 31 DEC\n\nNo events on this day')
assert.equal((await askV2({},'HEAD')).ended,true)
const unavailable=await askV2({token:'partial'})
assert.equal(unavailable.code,502)
assert.deepEqual(Object.keys(unavailable.body),['source'])
assert.equal(unavailable.body.source,'unavailable')
for(let offset=0;offset<=12;offset++){
  const [one,two]=await Promise.all([ask({offset}),askV2({offset})])
  assert.equal(two.code,200)
  assert.equal(two.body.source,'ok')
  assert.equal(Object.keys(two.body).length,33)
  assert.match(two.body.marks,/^[0-9a-f]{42}$/)
  const lead=new Date(Date.UTC(2026,11+offset,1)).getUTCDay()
  const count=new Date(Date.UTC(2026,12+offset,0)).getUTCDate()
  for(let i=lead;i<lead+count;i++){
    const {heading,body}=one.body['s'+i]
    assert.equal(two.body['k'+(i%31)].text,heading+'\n\n'+body)
  }
}
const lengths=new Set()
const testZone='Asia/Jerusalem'
for(let y=2026;y<=2037;y++)for(let m=0;m<12;m++){
  const w=monthWindow({now:new Date(Date.UTC(y,m,15,12)),zone:testZone})
  const days=eventsByDay([],w)
  lengths.add(days.length)
  const first=new Date(Date.UTC(y,m,1)).getUTCDay()
  const count=new Date(Date.UTC(y,m+1,0)).getUTCDate()
  const marks=Array(42).fill('0')
  for(let i=0;i<days.length;i++){
    if(i<first||i>=first+count){
      days[i].events=[{allDay:true,title:'PADDING',color:2}]
      continue
    }
    const mask=(i%15)+1
    marks[i]=mask.toString(16)
    for(let c=0;c<4;c++){
      if(mask & (1<<c)) days[i].events.push({allDay:true,title:'Event '+i,color:c})
    }
    days[i].events.push(days[i].events[0])
  }
  const data=dayPanel(days,read,w.month)
  const keys=new Set()
  for(let i=first;i<first+count;i++){
    const key='k'+(i%31)
    assert.ok(!keys.has(key));keys.add(key)
    assert.equal(data[key].text.split(' ')[1],String(i-first+1))
    assert.ok(data[key].text.includes('Event '+i))
  }
  for(let j=0;j<31;j++) if(!keys.has('k'+j)) assert.equal(data['k'+j].text,'Choose a day')
  assert.equal(data.marks,marks.join(''))
  assert.ok(!JSON.stringify(data).includes('PADDING'))
  if(y===2028 && m===1)assert.ok(data['k'+((first+28)%31)].text.startsWith('TUE 29 FEB'))
}
assert.deepEqual([...lengths].sort(),[28,35,42])
for(const [start,end,expected] of [
  ['2027-03-14T06:30:00Z','2027-03-14T07:30:00Z','01:30 – 03:30'],
  ['2027-11-07T04:30:00Z','2027-11-07T07:30:00Z','00:30 – 02:30']
]){
  const zone='America/New_York'
  const w=monthWindow({now:new Date(start),zone})
  const days=eventsByDay([{uid:'dst',color:3,start,end,title:'DST'}],w)
  const panel=dayPanel(days,e=>eventTimes(e,zone),w.month)
  const i=days.findIndex(day=>day.date===start.slice(0,10))
  assert.ok(panel['k'+(i%31)].text.endsWith(expected+'\nDST'))
  assert.equal(panel.marks[i],'8')
}
assert.ok(!/Example appointment|Hidden detail|token=|day_zone=/.test(log.join('\n')))
console.log('PASS V2: 13 service offsets, 144 months, leap years, 4/5/6 rows, 15 masks, DST, partial and unauthorized responses')

// V3 uses the actual grid slots. No modulo mapping and no neighbor events.
const v3='day-panel-v3'
const askV3=(extra={},method='GET')=>ask({view:v3,refresh:'202612192117',...extra},method)
const beforeValidation=calls
assert.equal((await askV3({token:'invalid'})).code,401)
assert.equal((await askV3({},'POST')).code,405)
for (const extra of [
  {bounds:'grid'},{offset:13},{offset:-1},{offset:'00'},{offset:''},{day_zone:''},{day_zone:'unknown_zone'},
  {day_zone:'Asia/Tokyo'},{refresh:'202612182117'},{refresh:'202612202117'},{refresh:'202612192400'},
  {refresh:'202612192160'},{refresh:'20261219'},{refresh:'20261219211a'},{refresh:'202602302117'}
]) assert.equal((await askV3(extra)).code,400)
assert.equal(calls,beforeValidation)
const december=await askV3({refresh:'202612190001'})
assert.equal(december.code,200)
assert.equal(december.headers['X-Calendar-Panel'],v3)
assert.equal(december.headers['Cache-Control'],'private, no-store')
assert.equal(december.headers['CDN-Cache-Control'],'no-store')
assert.equal(december.body.s23.date,'2026-12-22')
assert.equal(december.body.s23.text,'TUE 22 DEC 2026\n\n09:00 – 11:00\nExample appointment\nHidden detail')
assert.equal(december.body.marks,dec.body.marks)
assert.equal((await askV3({},'HEAD')).ended,true)
assert.ok(!/sample|mock|icloud/.test(JSON.stringify(december.body)))
const partialV3=await askV3({token:'partial'})
assert.equal(partialV3.code,502)
assert.equal(JSON.stringify(partialV3.body),'{"source":"unavailable"}')
const tokyo=await askV3({day_zone:'Asia/Tokyo',refresh:'202612200417'})
assert.equal(tokyo.code,200)
assert.equal(tokyo.body.scope,'20261220')
assert.equal(tokyo.body.zone,'Asia/Tokyo')
assert.match(tokyo.body.s23.text,/16:00 – 18:00/)
for(let offset=0;offset<=12;offset++) {
  const result=await askV3({offset})
  assert.equal(result.code,200)
  const panel=result.body
  assert.equal(panel.source,'ok')
  assert.equal(panel.scope,'20261219')
  assert.equal(panel.zone,testZone)
  const first=new Date(Date.UTC(2026,11+offset,1)),lead=first.getUTCDay()
  const count=new Date(Date.UTC(2026,12+offset,0)).getUTCDate()
  assert.equal(panel.month,first.toISOString().slice(0,7))
  assert.equal(panel.weeks,Math.ceil((lead+count)/7))
  assert.match(panel.marks,/^[0-9a-f]{42}$/)
  assert.equal(Object.keys(panel).length,48)
  for(let i=0;i<42;i++) {
    const cell=panel['s'+i]
    if(i<lead || i>=lead+count){
      assert.deepEqual(cell,{date:'',text:'Choose a day'})
      assert.equal(panel.marks[i],'0')
    }else{
      const date=new Date(Date.UTC(2026,11+offset,i-lead+1))
      assert.equal(cell.date,date.toISOString().slice(0,10))
      assert.equal(cell.text.split('\n')[0],date.toUTCString().slice(0,16).replace(', 0',' ').replace(',','').toUpperCase())
    }
  }
}

const sampleSources=Array.from({length:4},(_,color)=>({provider:'icloud',id:'sample-'+color,color}))
const makeOptions=w=>({version:3,window:w,scope:w.month.toFormat('yyyyMMdd'),offset:0,sources:sampleSources})
const precise=(w,events,options={},data=eventsByDay(events,w))=>
  dayPanel(data,e=>eventTimes(e,w.zone),w.month,{...makeOptions(w),...options})
const sample=(uid,start,end,title=uid,color=0,location='')=>({uid,start,end,title,location,
  allDay:!start.includes('T'),color,source:sampleSources[color].id,provider:'icloud'})
const dw=monthWindow({zone:testZone,now:new Date(fakeTime)})
const longTitle='כותרת '.repeat(42)+'FINISH',longLocation='כתובת '.repeat(40)+'END'
const fullEvents=[
  sample('long','2026-12-22T07:00:00Z','2026-12-22T08:00:00Z',longTitle,1,longLocation),
  sample('multi','2026-12-21','2026-12-23','MULTI',2),
  sample('overnight','2026-12-21T21:30:00Z','2026-12-21T23:00:00Z','OVERNIGHT',3),
  sample('flight','2026-12-22T20:00:00Z','2026-12-23T08:00:00Z','Flight from TLV to JFK (LY 1)'),
  sample('unknown','2026-12-22T11:00:00Z','2026-12-22T13:00:00Z','Flight to Unknown City'),
  sample('point','2026-12-22T16:00:00Z','2026-12-22T16:00:00Z','POINT\n${widgy.example}'),
  sample('cutoff','2026-12-21T20:00:00Z','2026-12-21T22:00:00Z','CUTOFF'),
  sample('edge','2026-11-30','2026-12-01','PADDING')
]
const fullPanel=precise(dw,fullEvents)
assert.equal(fullPanel.marks[23],'f')
assert.equal(fullPanel.marks[1],'0')
assert.ok(!JSON.stringify(fullPanel).includes('PADDING'))
assert.ok(!fullPanel.s24.text.includes('MULTI'))
assert.ok(!fullPanel.s23.text.includes('CUTOFF'))
assert.ok(fullPanel.s22.text.includes('CUTOFF'))
for(const detail of [
  longTitle,longLocation,'ALL DAY · 21 DEC 2026 – 22 DEC 2026\nMULTI',
  '21 DEC 2026 23:30 – 22 DEC 2026 01:00\nOVERNIGHT',
  'TLV · 22 DEC 2026 22:00 +02:00\n→ JFK · 23 DEC 2026 03:00 -05:00',
  'Flight from TLV to JFK (LY 1)','13:00 – 15:00 · Asia/Jerusalem\nFlight to Unknown City',
  '18:00\nPOINT ＄{widgy.example}'
]) assert.ok(fullPanel.s23.text.includes(detail),detail)
assert.ok(!/…|\+\d+ more/.test(fullPanel.s23.text))
const mixed=eventsByDay(fullEvents,dw)
mixed[22].date=mixed[23].date
assert.throws(()=>precise(dw,[],{},mixed),/grid/)
const misplaced=eventsByDay([],dw)
misplaced[22].events=[fullEvents[0]]
assert.throws(()=>precise(dw,[],{},misplaced),/date/)
for(const bad of [{color:2},{source:'other'},{provider:'google'}])
  assert.throws(()=>precise(dw,[{...fullEvents[0],...bad}]),/source/)
for(const bad of [{scope:'20261232'},{scope:'20261122'},{offset:1},{window:{...dw,zone:'Asia/Tokyo'}}])
  assert.throws(()=>precise(dw,[],bad),/window/)
for (const [instant,expect] of [
  ['2027-03-14T06:30:00Z','01:30 -05:00 – 03:30 -04:00'],
  ['2027-11-07T05:30:00Z','01:30 -04:00 – 01:30 -05:00']
]) {
  const w=monthWindow({zone:'America/New_York',now:new Date(instant)})
  const e=sample('DST',instant,new Date(Date.parse(instant)+3600000).toISOString())
  const panel=precise(w,[e])
  const selected=Object.values(panel).find(s=>s.date===instant.slice(0,10))
  assert.ok(selected.text.includes(expect))
}
for(const [start,expected] of [['2026-02-10',4],['2028-02-12',5],['2026-08-20',6]]) {
  const w=monthWindow({zone:testZone,now:new Date(start+'T12:00:00Z')})
  const panel=precise(w,[])
  assert.equal(panel.weeks,expected)
  if(start.startsWith('2028'))assert.equal(panel.s30.date,'2028-02-29')
}
assert.ok(!/Example appointment|Hidden detail|token=|day_zone=|mock|refresh=|20261219/.test(log.join('\n')))
console.log('PASS V3: full details, 13 months, 42 slots, stale date, source guards, flights, DST and privacy')

// Validate the day before contacting providers and again after async work.
async function guardedRead(instant,zone,refresh,edit=()=>{},delay=0) {
  let time=Date.parse(instant),reads=0
  const route=calendarHandler({
    now:()=>time,background:()=>{},remote:()=>({get:async()=>null,set:async()=>{}}),renderDots,
    unseal:async()=>({zone,sources:[sampleSources[0]]}),
    readEvents:async()=>{reads++;time+=delay;return []}
  })
  const params=new URLSearchParams({view:v3,token:'fixture',day_zone:zone,offset:'0',refresh})
  edit(params)
  const res={setHeader(){},status(code){this.code=code;return this},json(body){this.body=body}}
  await route({method:'GET',url:'/api/calendar-widget?'+params},res)
  return [res.code,reads,res.body.source]
}
for(const key of ['token','view','day_zone','offset','refresh']){
  const duplicate=await guardedRead('2026-12-19T19:17Z',testZone,'202612192117',p=>p.append(key,p.get(key)))
  assert.deepEqual(duplicate,[400,0,undefined])
}
for(const key of ['day_zone','offset','refresh']){
  const absent=await guardedRead('2026-12-19T19:17Z',testZone,'202612192117',p=>p.delete(key))
  assert.deepEqual(absent,[400,0,undefined])
}
assert.deepEqual(await guardedRead('2027-03-14T08:00Z','America/New_York','202703140230'),[400,0,undefined])
assert.deepEqual(await guardedRead('2027-11-07T06:30Z','America/New_York','202711070130'),[200,1,'ok'])
assert.deepEqual(await guardedRead('2026-12-31T21:59:59Z',testZone,'202612312359',undefined,2000),[502,1,'unavailable'])
console.log('PASS V3: missing and duplicate parameters, DST gap/fold, in-flight year rollover')
