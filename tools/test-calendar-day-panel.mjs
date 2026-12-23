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

// V4 shares the V3 response contract except for the lookup table. These
// independently specified rows are the button IDs from the device layout.
// Nulls have no button. A button facing a gray cell has no event text.
const v4='day-panel-v4'
const askV4=(extra={},method='GET')=>ask({view:v4,refresh:'202612192117',...extra},method)
const rowAt=n=>Array.from({length:7},(_,k)=>7*n+k)
const fieldTable={
  4:[rowAt(0),rowAt(1),rowAt(3),rowAt(4)].flat(),
  5:[rowAt(0),rowAt(1),rowAt(2),rowAt(3),rowAt(4)].flat(),
  6:[[null,null,null,null,null,5,6],rowAt(1),rowAt(2),[0,1,2,3,4,30,31],rowAt(3),[28,29,null,null,null,null,null]].flat()
}
function verifyV4(legacy,panel,first,length) {
  const weeks=Math.ceil((first+length)/7)
  assert.equal(panel.weeks,weeks)
  const metadata=['source','scope','month','zone','weeks','marks']
  for(const key of metadata)assert.equal(panel[key],legacy[key])
  assert.equal(Object.keys(panel).length,metadata.length+35)
  const buttons=new Set(),valid=new Set(),dates=new Set()
  for(let pos=0;pos<weeks*7;pos++) {
    const key=fieldTable[weeks][pos]
    const inside=pos>=first&&pos<first+length
    if(key===null) {
      assert.ok(!inside)
      assert.equal(panel.marks[pos],'0')
      continue
    }
    assert.ok(!buttons.has(key));buttons.add(key)
    if(!inside){
      assert.equal(panel.marks[pos],'0')
      continue
    }
    valid.add(key)
    const field=panel['g'+key]
    assert.deepEqual(field,legacy['s'+pos])
    assert.equal(field.date,panel.month+'-'+String(pos-first+1).padStart(2,'0'))
    dates.add(field.date)
  }
  assert.equal(valid.size,length)
  assert.equal(dates.size,length)
  for(let k=0;k<35;k++)if(!valid.has(k))assert.deepEqual(panel['g'+k],{date:'',text:'Select a day'})
}
assert.equal((await askV4({token:'invalid'})).code,401)
assert.equal((await askV4({},'POST')).code,405)
assert.equal((await askV4({},'HEAD')).ended,true)
for(const extra of [{offset:13},{offset:'00'},{day_zone:'Bad'},{refresh:'202612182117'}])
  assert.equal((await askV4(extra)).code,400)
const partialV4=await askV4({token:'partial'})
assert.equal(partialV4.code,502)
assert.equal(JSON.stringify(partialV4.body),'{"source":"unavailable"}')
for(let offset=0;offset<=12;offset++){
  const [legacy,current]=await Promise.all([askV3({offset}),askV4({offset})])
  assert.equal(legacy.code,200)
  assert.equal(current.code,200)
  assert.equal(current.headers['X-Calendar-Panel'],v4)
  assert.equal(current.headers['Cache-Control'],'private, no-store')
  assert.equal(current.headers['CDN-Cache-Control'],'no-store')
  const lead=new Date(Date.UTC(2026,11+offset,1)).getUTCDay()
  const count=new Date(Date.UTC(2026,12+offset,0)).getUTCDate()
  verifyV4(legacy.body,current.body,lead,count)
}
verifyV4(fullPanel,precise(dw,fullEvents,{version:4}),2,31)
assert.throws(()=>precise(dw,[],{version:4},mixed),/grid/)
assert.throws(()=>precise(dw,[],{version:4},misplaced),/date/)
for(const options of [{scope:'20261232'},{scope:'20261122'},{offset:1},{window:{...dw,zone:'Asia/Tokyo'}}])
  assert.throws(()=>precise(dw,[],{version:4,...options}),/window/)
const monthPatterns=new Set()
for(let year=2000;year<2400&&monthPatterns.size<28;year++)for(let m=0;m<12;m++){
  const lead=new Date(Date.UTC(year,m,1)).getUTCDay(),length=new Date(Date.UTC(year,m+1,0)).getUTCDate()
  const shape=lead+'-'+length
  if(monthPatterns.has(shape))continue
  monthPatterns.add(shape)
  const when=Date.UTC(year,m,15,12)
  const w=monthWindow({now:new Date(when),zone:testZone})
  const fixtureEvents=Array.from({length},(_,n)=>{
    const d=w.month.plus({days:n}).toISODate()
    return sample(d,d,w.month.plus({days:n+1}).toISODate(),'Example appointment '+d,0)
  })
  const route=calendarHandler({
    now:()=>when,background:()=>{},remote:()=>({get:async()=>null,set:async()=>{}}),renderDots,
    unseal:async(key,audience)=>{
      assert.equal(key,'fixture')
      assert.equal(audience,'calendar-widget')
      return {zone:testZone,sources:[sampleSources[0]]}
    },
    readEvents:async()=>fixtureEvents,info:value=>log.push(value)
  })
  const both=[]
  for(const view of [v3,v4]){
    const refresh=w.month.set({day:15}).toFormat('yyyyMMdd')+'1200'
    const params=new URLSearchParams({view,token:'fixture',day_zone:testZone,offset:'0',refresh})
    const res={setHeader(){},status(code){this.code=code;return this},json(body){this.body=body}}
    await route({method:'GET',url:'/api/calendar-widget?'+params},res)
    assert.equal(res.code,200)
    both.push(res.body)
  }
  verifyV4(...both,lead,length)
  verifyMonth5(precise(w,fixtureEvents,{version:5,scope:both[1].scope}),both[1],0)
  for(let i=0;i<length;i++){
    const entry=both[1]['g'+fieldTable[w.weeks][i+lead]]
    assert.equal(both[1].marks[i+lead],'1')
    assert.ok(entry.text.endsWith('ALL DAY\nExample appointment '+entry.date))
  }
}
assert.equal(monthPatterns.size,28)
for(const key of ['token','view','day_zone','offset','refresh']){
  const duplicate=await guardedRead('2026-12-19T19:17Z',testZone,'202612192117',p=>{p.set('view',v4);p.append(key,p.get(key))})
  assert.deepEqual(duplicate,[400,0,undefined])
}
const useV4=p=>p.set('view',v4)
assert.deepEqual(await guardedRead('2027-03-14T08:00Z','America/New_York','202703140230',useV4),[400,0,undefined])
assert.deepEqual(await guardedRead('2026-12-31T21:59:59Z',testZone,'202612312359',useV4,2000),[502,1,'unavailable'])
assert.ok(!/Example appointment|Hidden detail|token=|day_zone=|mock|refresh=|20261219/.test(log.join('\n')))
console.log('PASS V4: 28 authenticated Gregorian layouts, 13 offsets, 35 fields, exact V3 events, empty padding, invalid grids, stale responses and access controls')

// V5 packs one string per month. Verify the entire contract directly
// against V4, including the empty cells and the non-compacted mark array.
const v5='year-panel-v5'
function verifyMonth5(encoded,original,offset) {
  assert.match(encoded,/^[A-Za-z0-9!~_.*%():|-]+$/)
  const tokens=encoded.split('|')
  assert.equal(tokens.length,42)
  assert.deepEqual(tokens.slice(0,6),['V5',original.scope,String(offset),original.month.replace('-',''),String(original.weeks),original.marks])
  assert.equal(tokens[41],'Z')
  for(let i=0;i<35;i++){
    const {date,text}=original['g'+i],value=tokens[6+i]
    if(!date) {
      assert.equal(value,'-')
      continue
    }
    assert.equal(value.slice(0,3),date.slice(8)+':')
    const body=text.split('\n\n').slice(1).join('\n\n')
    const expected=body==='No events on this day'?'':body.toWellFormed()
    assert.equal(decodeURIComponent(value.slice(3)),expected)
    assert.equal(value.slice(3),encodeURIComponent(expected).replace(/'/g,'%27'))
  }
}
const monthValues=body=>Array.from({length:13},(_,i)=>body['m'+i])
function verifyYear5(body){
  assert.deepEqual(Object.keys(body),[...Array.from({length:13},(_,i)=>'m'+i),'all'])
  assert.ok(monthValues(body).every(x=>x==='OFF'||x.startsWith('V5|')))
  // Packed transport: `all` is exactly m0..m12 joined by '§'.
  assert.deepEqual(body.all.split('§'),monthValues(body))
}
const askV5=(extra={},method='GET')=>ask({view:v5,refresh:'202612192117',...extra},method)
const beforeV5=calls
for(const extra of [{offset:1},{offset:12},{offset:'00'},{offset:-1},{bounds:'grid'},{day_zone:'bad'},{refresh:'202612200001'}])
  assert.equal((await askV5(extra)).code,400)
assert.equal((await askV5({token:'invalid'})).code,401)
assert.equal((await askV5({},'POST')).code,405)
assert.equal(calls,beforeV5)
const packed=await askV5()
assert.equal(packed.code,200)
verifyYear5(packed.body)
assert.equal(packed.headers['X-Calendar-Panel'],v5)
assert.equal(packed.headers['Cache-Control'],'private, no-store')
assert.equal(packed.headers['CDN-Cache-Control'],'no-store')
assert.equal(packed.headers['X-Calendar-Data-State'],'current')
assert.equal((await askV5({},'HEAD')).ended,true)
for(let i=0;i<=12;i++)verifyMonth5(packed.body['m'+i],(await askV4({offset:i})).body,i)
assert.equal(calls,beforeV5)
const noSources=await askV5({token:'partial'})
verifyYear5(noSources.body)
assert.ok(monthValues(noSources.body).every(v=>v==='OFF'))
assert.equal(noSources.headers['X-Calendar-Data-State'],'unavailable')
const invalidText=String.fromCharCode(34,39,36,96,92,124,58,0xd800)+'😀'+String.fromCharCode(0xdc00)
const unsafeEvents=[...fullEvents,sample('escape','2026-12-03','2026-12-04',invalidText,0,invalidText)]
const unsafe=precise(dw,unsafeEvents,{version:5})
verifyMonth5(unsafe,precise(dw,unsafeEvents,{version:4}),0)
for(const token of ['%22','%27','%24','%60','%5C','%7C','%3A','%EF%BF%BD','%F0%9F%98%80'])assert.ok(unsafe.includes(token))
for(const key of ['token','view','day_zone','offset','refresh']){
  const duplicate=await guardedRead('2026-12-19T19:17Z',testZone,'202612192117',p=>{p.set('view',v5);p.append(key,p.get(key))})
  assert.deepEqual(duplicate,[400,0,undefined])
}
console.log('PASS V5: 28 layouts, 13 month signatures, V4 parity, full text, safe Unicode, source and access checks')

// Cold fetch, sequential reuse, concurrent reuse, provider capacity fallback,
// stale snapshots, and requests crossing a local date or year boundary.
function yearRoute(read,instant=fakeTime) {
  let clock=instant,loads=0
  const advance=ms=>{clock+=ms}
  const route=calendarHandler({
    now:()=>clock,background:()=>{},remote:()=>({get:async()=>null,set:async()=>{}}),renderDots,
    unseal:async(token,audience)=>{
      assert.equal(token,'fixture')
      assert.equal(audience,'calendar-widget')
      return {zone:testZone,sources:[sampleSources[0]]}
    },
    readEvents:async(state,range)=>{loads++;return read(range,advance)},info:s=>log.push(s)
  })
  const request=async(refresh='202612192117')=>{
    const params=new URLSearchParams({view:v5,token:'fixture',day_zone:testZone,offset:'0',refresh})
    const res={setHeader(){},status(code){this.code=code;return this},json(body){this.body=body}}
    await route({method:'GET',url:'/api/calendar-widget?'+params},res)
    assert.equal(res.code,200)
    verifyYear5(res.body)
    return res.body
  }
  return {advance,request,loads:()=>loads}
}
const annualStart=performance.now()
let block=false
const standard=yearRoute(range=>{
  assert.ok(range.weeks>50)
  if(block)throw new BridgeError('unavailable',502)
  return []
})
const [initial,twin]=await Promise.all([standard.request(),standard.request()])
assert.deepEqual(initial,twin)
assert.ok(monthValues(initial).every(v=>v!=='OFF'))
assert.deepEqual(await standard.request(),twin)
assert.equal(standard.loads(),2)
const elapsed=performance.now()-annualStart
block=true
standard.advance(61000)
const staleBody=await standard.request()
assert.ok(monthValues(staleBody).every(v=>v==='OFF'))
const dense=yearRoute(range=>{
  if(range.weeks>50)throw new BridgeError('event_limit',502)
  if(range.month.toFormat('yyyy-MM')==='2027-01')throw new BridgeError('provider_response_too_large',502)
  return [sample('safe',range.month.toISODate(),range.month.plus({days:1}).toISODate())]
})
const denseBody=await dense.request()
assert.equal(dense.loads(),15)
assert.equal(denseBody.m1,'OFF')
for(let i=0;i<13;i++)if(i!==1)assert.ok(denseBody['m'+i].includes('01:ALL%20DAY%0Asafe'))
const crossing=yearRoute((range,advance)=>{advance(2000);return []},Date.parse('2026-12-31T21:59:59Z'))
assert.ok(monthValues(await crossing.request('202612312359')).every(v=>v==='OFF'))
const delayed=yearRoute((range,advance)=>{advance(65000);return []})
assert.ok(monthValues(await delayed.request()).every(v=>v==='OFF'))
assert.ok(!/Example appointment|Hidden detail|token=|day_zone=|mock|refresh=|20261219|fixture/.test(log.join('\n')))
console.log('PASS V5: two source reads, cold+concurrent+warm in '+Math.round(elapsed)+'ms locally, fallback isolation, stale data, rollover, private logs')


// V6 packs twenty-five months: p12..p1 (offsets -12..-1), then m0..m12,
// with `all` joining the same values chronologically. The m0..m12 values
// must stay byte-identical to year-panel-v5.
const v6='year-panel-v6'
const offsets6=Array.from({length:25},(_,i)=>i-12)
const key6=offset=>offset<0?'p'+(-offset):'m'+offset
const values6=body=>offsets6.map(offset=>body[key6(offset)])
function verifyYear6(body){
  assert.deepEqual(Object.keys(body),[...offsets6.map(key6),'all'])
  assert.ok(values6(body).every(x=>x==='OFF'||x.startsWith('V5|')))
  assert.deepEqual(body.all.split('§'),values6(body))
  values6(body).forEach((value,i)=>{
    if(value==='OFF')return
    const tokens=value.split('|'),offset=offsets6[i]
    const month=new Date(Date.UTC(2026,11+offset,1))
    assert.equal(tokens.length,42)
    assert.equal(tokens[1],'20261219')
    assert.equal(tokens[2],String(offset))
    assert.equal(tokens[3],month.toISOString().slice(0,7).replace('-',''))
    assert.equal(tokens[41],'Z')
  })
}
const askV6=(extra={},method='GET')=>ask({view:v6,refresh:'202612192117',...extra},method)
const beforeV6=calls
for(const extra of [{offset:1},{offset:-1},{offset:12},{offset:-12},{offset:'00'},{bounds:'grid'},{day_zone:'bad'},{refresh:'202612200001'}])
  assert.equal((await askV6(extra)).code,400)
assert.equal((await askV6({token:'invalid'})).code,401)
assert.equal((await askV6({},'POST')).code,405)
assert.equal((await askV4({offset:-1})).code,400)
assert.equal(calls,beforeV6)
const packed6=await askV6()
assert.equal(packed6.code,200)
verifyYear6(packed6.body)
assert.equal(packed6.headers['X-Calendar-Panel'],v6)
assert.equal(packed6.headers['Cache-Control'],'private, no-store')
assert.equal(packed6.headers['CDN-Cache-Control'],'no-store')
assert.equal(packed6.headers['X-Calendar-Data-State'],'current')
assert.ok(values6(packed6.body).every(v=>v!=='OFF'))
const head6=await askV6({},'HEAD')
assert.equal(head6.code,200)
assert.equal(head6.ended,true)
assert.equal(head6.headers['X-Calendar-Data-State'],'current')
// V5 is unchanged: same keys, and its thirteen values (and `all`) match the
// m0..m12 slice of V6 byte for byte.
const packed5again=await askV5()
verifyYear5(packed5again.body)
for(let i=0;i<=12;i++)assert.equal(packed6.body['m'+i],packed5again.body['m'+i])
assert.equal(packed6.body.all.split('§').slice(12).join('§'),packed5again.body.all)
// Only the new 2025 provider year was read; HEAD and the repeat V5 reused it.
assert.equal(calls,beforeV6+1)
// Negative packed offsets directly against V4, including a leap-day scope.
for(const offset of [-12,-1]){
  const w=monthWindow({offset,zone:testZone,now:new Date(fakeTime)})
  const events=[sample('past',w.month.toISODate(),w.month.plus({days:1}).toISODate(),'Past event')]
  const packedPast=precise(w,events,{version:5,scope:'20261219',offset})
  verifyMonth5(packedPast,precise(w,events,{version:4,scope:'20261219',offset}),offset)
  assert.ok(packedPast.includes('Past%20event'))
}
const leapWindow=monthWindow({offset:-12,zone:testZone,now:new Date('2028-02-29T12:00:00Z')})
assert.ok(precise(leapWindow,[],{version:5,scope:'20280229',offset:-12}).startsWith('V5|20280229|-12|202702|'))
assert.throws(()=>precise(dw,[],{offset:-13}),/window/)
assert.throws(()=>precise(dw,[],{offset:13}),/window/)
// Partial sources: every month OFF, never a confirmed empty calendar.
const noSources6=await askV6({token:'partial'})
assert.equal(noSources6.code,200)
verifyYear6(noSources6.body)
assert.ok(values6(noSources6.body).every(v=>v==='OFF'))
assert.equal(noSources6.headers['X-Calendar-Data-State'],'unavailable')
for(const key of ['token','view','day_zone','offset','refresh']){
  const duplicate=await guardedRead('2026-12-19T19:17Z',testZone,'202612192117',p=>{p.set('view',v6);p.append(key,p.get(key))})
  assert.deepEqual(duplicate,[400,0,undefined])
}
console.log('PASS V6: 25 keys in order, chronological all, signed offsets, V5 byte-identical, auth/validation, HEAD, partial sources')

// Provider reads group by calendar year (three years for +/-12 months) and
// keep the V5 stale, capacity-fallback and rollover semantics.
function yearRoute6(read,instant=fakeTime) {
  let clock=instant,loads=0
  const advance=ms=>{clock+=ms}
  const route=calendarHandler({
    now:()=>clock,background:()=>{},remote:()=>({get:async()=>null,set:async()=>{}}),renderDots,
    unseal:async(token,audience)=>{
      assert.equal(token,'fixture')
      assert.equal(audience,'calendar-widget')
      return {zone:testZone,sources:[sampleSources[0]]}
    },
    readEvents:async(state,range)=>{loads++;return read(range,advance)},info:s=>log.push(s)
  })
  const request=async(refresh='202612192117')=>{
    const params=new URLSearchParams({view:v6,token:'fixture',day_zone:testZone,offset:'0',refresh})
    const res={headers:{},setHeader(k,v){this.headers[k]=v},status(code){this.code=code;return this},json(body){this.body=body}}
    await route({method:'GET',url:'/api/calendar-widget?'+params},res)
    assert.equal(res.code,200)
    verifyYear6(res.body)
    return res
  }
  return {advance,request,loads:()=>loads}
}
const history=yearRoute6(()=>[
  sample('past-year','2025-12-10','2025-12-11','Past year event'),
  sample('past-half','2026-06-10','2026-06-11','Past half event'),
  sample('future','2027-12-10','2027-12-11','Future event')
])
const historyRes=await history.request()
assert.equal(history.loads(),3)
assert.equal(historyRes.headers['X-Calendar-Data-State'],'current')
assert.ok(historyRes.body.p12.includes('10:ALL%20DAY%0APast%20year%20event'))
assert.ok(historyRes.body.p6.includes('10:ALL%20DAY%0APast%20half%20event'))
assert.ok(historyRes.body.m12.includes('10:ALL%20DAY%0AFuture%20event'))
// One provider year failing leaves only its months OFF.
const partialYear=yearRoute6(range=>{
  if(range.month.year===2025)throw new BridgeError('unavailable',502)
  return []
})
const partialYearRes=await partialYear.request()
assert.equal(partialYear.loads(),3)
assert.equal(partialYearRes.body.p12,'OFF')
assert.ok(values6(partialYearRes.body).slice(1).every(v=>v!=='OFF'))
assert.equal(partialYearRes.headers['X-Calendar-Data-State'],'partial')
// Annual capacity rejection falls back to monthly reads in each year; a
// failing month stays OFF without taking its neighbours down.
const dense6=yearRoute6(range=>{
  if(range.weeks>50)throw new BridgeError('event_limit',502)
  if(range.month.toFormat('yyyy-MM')==='2027-01')throw new BridgeError('provider_response_too_large',502)
  return [sample('safe',range.month.toISODate(),range.month.plus({days:1}).toISODate())]
})
const dense6Res=await dense6.request()
assert.equal(dense6.loads(),28)
assert.equal(dense6Res.body.m1,'OFF')
for(const offset of offsets6)if(offset!==1)
  assert.ok(dense6Res.body[key6(offset)].includes('01:ALL%20DAY%0Asafe'),key6(offset))
assert.equal(dense6Res.headers['X-Calendar-Data-State'],'partial')
// Cold, concurrent and warm reuse; then stale data turns every month OFF.
let block6=false
const standard6=yearRoute6(range=>{
  assert.ok(range.weeks>50)
  if(block6)throw new BridgeError('unavailable',502)
  return []
})
const [initial6,twin6]=await Promise.all([standard6.request(),standard6.request()])
assert.deepEqual(initial6.body,twin6.body)
assert.ok(values6(initial6.body).every(v=>v!=='OFF'))
assert.deepEqual((await standard6.request()).body,twin6.body)
assert.equal(standard6.loads(),3)
block6=true
standard6.advance(61000)
const stale6=await standard6.request()
assert.ok(values6(stale6.body).every(v=>v==='OFF'))
assert.equal(stale6.headers['X-Calendar-Data-State'],'unavailable')
const crossing6=yearRoute6((range,advance)=>{advance(2000);return []},Date.parse('2026-12-31T21:59:59Z'))
assert.ok(values6((await crossing6.request('202612312359')).body).every(v=>v==='OFF'))
console.log('PASS V6: three provider years, past/future events, partial year, capacity fallback isolation, stale data, rollover')

// The 4,000,000-byte budget includes nearest months first
// (0,+1,-1,+2,-2,+3,...), so it cuts the farthest months, never a record.
const huge6=yearRoute6(range=>{
  const events=[]
  for(let d=range.start;d<range.end;d=d.plus({days:1})){
    const date=d.toISODate()
    events.push(sample(date,date,d.plus({days:1}).toISODate(),'x'.repeat(20000)))
  }
  return events
})
const huge6Res=await huge6.request()
const included6=offsets6.filter(offset=>huge6Res.body[key6(offset)]!=='OFF')
assert.deepEqual(included6,[-2,-1,0,1,2,3])
assert.equal(huge6Res.headers['X-Calendar-Data-State'],'partial')
console.log('PASS V6: byte budget keeps nearest months and cuts farthest first')

// A provider-stage failure returns the offline 25-month payload, like V5.
// (Simulated by failing the data-state header after the panel is built;
// per-source failures already degrade to OFF months above.)
async function offlineRoute6(method='GET'){
  const route=calendarHandler({
    now:()=>fakeTime,background:()=>{},remote:()=>({get:async()=>null,set:async()=>{}}),renderDots,
    unseal:async()=>({zone:testZone,sources:[sampleSources[0]]}),
    readEvents:async()=>[],info:s=>log.push(s)
  })
  const params=new URLSearchParams({view:v6,token:'fixture',day_zone:testZone,offset:'0',refresh:'202612192117'})
  const res={headers:{},setHeader(k,v){if(k==='X-Calendar-Data-State')throw Error('header failed');this.headers[k]=v},
    status(code){this.code=code;return this},end(){this.ended=true},json(body){this.body=body}}
  await route({method,url:'/api/calendar-widget?'+params},res)
  return res
}
const offline6=await offlineRoute6()
assert.equal(offline6.code,502)
verifyYear6(offline6.body)
assert.ok(values6(offline6.body).every(v=>v==='OFF'))
assert.equal(offline6.body.all,Array(25).fill('OFF').join('§'))
const offlineHead6=await offlineRoute6('HEAD')
assert.equal(offlineHead6.code,502)
assert.equal(offlineHead6.ended,true)
assert.equal(offlineHead6.body,undefined)
assert.ok(!/Past year event|Past half event|Future event|Example appointment|Hidden detail|token=|day_zone=|mock|refresh=|20261219|fixture/.test(log.join('\n')))
console.log('PASS V6: offline 25-month error payload, HEAD error, private logs')
