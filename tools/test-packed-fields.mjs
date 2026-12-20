import assert from 'node:assert/strict';
import {monthWindow,eventsByDay} from '../lib/calendar-bridge/dots.js';
import {unifiedAgenda,unavailableAgenda,packValues,packAgendaFields,AGENDA_PACKED_FIELDS}
  from '../lib/calendar-bridge/unified-agenda.js';
import {createWidgetContext,packContextFields,CONTEXT_PACKED_FIELDS}
  from '../lib/widget-context.js';

const unpack=packed=>packed.split('§').map(decodeURIComponent);

// Round-trip: separator, Hebrew, quotes, null/undefined, numbers, booleans,
// percent/ampersand, newline, backslash and emoji must all survive exactly.
const values=['a§b','פגישה חשובה','"double"',"it's",'','100% & more','line1\nline2',
  'back\\slash','😀',null,undefined,0,-1,23.5,true,false];
assert.deepEqual(unpack(packValues(values)),values.map(v=>String(v??'')));
assert.equal(packValues([]),'');
assert.equal(packValues([null]),'');

// Agenda order is exactly the fields creation order, with no duplicates.
const unavailable=unavailableAgenda();
assert.deepEqual([...AGENDA_PACKED_FIELDS],Object.keys(unavailable.fields));
assert.equal(AGENDA_PACKED_FIELDS.length,98);
assert.equal(new Set(AGENDA_PACKED_FIELDS).size,98);
assert.deepEqual(AGENDA_PACKED_FIELDS.slice(0,10),
  ['ready','state','message','count','total','count_label','spacious','overflow',
   'home_visible','home_title']);
assert.deepEqual(unpack(unavailable.packed),
  AGENDA_PACKED_FIELDS.map(key=>String(unavailable.fields[key]??'')));
assert.equal(unavailable.packed,packAgendaFields(unavailable.fields));

// A real agenda with separator/Hebrew/quote text packs losslessly and the
// existing fields object is untouched (same keys, same values).
const zone='Asia/Jerusalem',now=new Date('2026-11-13T08:54:00Z');
const window=monthWindow({now,zone});
const event={title:'פגישה § "חשובה"',location:"חדר 'א' § 2",uid:'x',color:1,allDay:false,
  start:'2026-11-13T12:00:00Z',end:'2026-11-13T13:00:00Z'};
const agenda=unifiedAgenda(eventsByDay([event],window),window,now);
assert.equal(agenda.fields.ready,1);
assert.equal(agenda.fields.home_title,event.title);
assert.deepEqual(Object.keys(agenda.fields),[...AGENDA_PACKED_FIELDS]);
assert.deepEqual(unpack(agenda.packed),
  AGENDA_PACKED_FIELDS.map(key=>String(agenda.fields[key]??'')));
const byName=Object.fromEntries(AGENDA_PACKED_FIELDS.map((key,i)=>[key,unpack(agenda.packed)[i]]));
assert.equal(byName.home_title,event.title);
assert.equal(byName.event_1_location,event.location);
assert.equal(byName.count,'1');

// Context packed: fixed 8-value order, missing values become ''.
assert.deepEqual([...CONTEXT_PACKED_FIELDS],['weather.sunrise','weather.sunset',
  'weather.temperature','weather.status','weather.high','weather.low',
  'weather.icon_status','location.text']);
const weather={sunrise:'06:12',sunset:'16:41',temperature:'23°C',status:'בהיר §',
  high:'25°C',low:'17°C',icon_status:'Clear'};
assert.deepEqual(unpack(packContextFields(weather,{text:'אשקלון'})),
  ['06:12','16:41','23°C','בהיר §','25°C','17°C','Clear','אשקלון']);
assert.deepEqual(unpack(packContextFields(null,null)),Array(8).fill(''));
assert.deepEqual(unpack(packContextFields({icon_status:'Clear'},{text:'Test'})),
  ['','','','','','','Clear','Test']);

// Through createWidgetContext: top-level packed, calendar.agenda.packed, the
// flat-v1 agenda.packed, and the unavailable-agenda fallback all carry it.
async function contextBody(query,calendarBody) {
  const res={headers:{},setHeader(k,v){this.headers[k]=v;},status(c){this.code=c;return this;},
    json(b){this.body=b;return this;},end(){return this;}};
  await createWidgetContext({clock:()=>+now,log:()=>{},
    calendar:async()=>(req,r)=>r.json(calendarBody),
    weather:async()=>(req,r)=>r.json(weather),
    location:async()=>(req,r)=>r.json({text:'אשקלון §'})})
    ({method:'GET',url:'/?context=home-v1&'+query},res);
  return res.body;
}
const expectedContext=['06:12','16:41','23°C','בהיר §','25°C','17°C','Clear','אשקלון §'];
const body=await contextBody('agenda=unified-v1&day_zone=Asia%2FJerusalem',
  {encoded:'',agenda});
assert.deepEqual(unpack(body.packed),expectedContext);
assert.equal(body.calendar.agenda.packed,agenda.packed);
assert.deepEqual(body.weather,weather);
assert.deepEqual(body.location,{text:'אשקלון §'});
const flat=await contextBody('agenda=unified-v1&display=flat-v1&day_zone=Asia%2FJerusalem',
  {encoded:'',agenda});
assert.deepEqual(unpack(flat.packed),expectedContext);
assert.equal(flat.agenda.packed,agenda.packed);
assert.equal(flat.agenda.home_title,event.title);
const failed=await contextBody('agenda=unified-v1&day_zone=Asia%2FJerusalem',{encoded:''});
assert.equal(failed.calendar.agenda.fields.ready,0);
assert.deepEqual(unpack(failed.calendar.agenda.packed),
  AGENDA_PACKED_FIELDS.map(key=>String(failed.calendar.agenda.fields[key]??'')));
assert.deepEqual(unpack(failed.packed),expectedContext);

console.log('PASS packed fields: round-trip (§, Hebrew, quotes, null, numbers, booleans), 98-field agenda order, 8-field context order, flat/unavailable fallbacks');
