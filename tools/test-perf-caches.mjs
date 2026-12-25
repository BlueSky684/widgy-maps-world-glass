import test from 'node:test';
import assert from 'node:assert/strict';
import {bounded,createNegativeCache,strongETag,etagMatches} from '../lib/cache-helpers.js';
import {createForecastService} from '../lib/weather/service.js';
import {createAQIService} from '../lib/weather/air-quality.js';
import {createSharedLocation,cityCell} from '../lib/location/shared.js';
import {calendarFreshMs,createAnnualProviderCache} from '../lib/calendar-bridge/annual-provider-cache.js';
import {appleHolidayEvents} from '../lib/calendar-bridge/providers.js';
import {monthWindow} from '../lib/calendar-bridge/dots.js';

test('bounded rejects slow cache work; negative cache expires',async()=>{
  await assert.rejects(bounded(()=>new Promise(()=>{}),5),/cache_timeout/);
  let now=1000;const neg=createNegativeCache({ttlMs:100,now:()=>now});
  neg.mark('k');assert.equal(neg.active('k'),true);now+=101;assert.equal(neg.active('k'),false);
  const etag=strongETag('abc');assert.equal(etagMatches(etag,etag),true);
  assert.equal(etagMatches('W/'+etag,etag),true);assert.equal(etagMatches('"x"',etag),false);
});

test('calendar freshness defaults to 180s and env is clamped',()=>{
  assert.equal(calendarFreshMs({}),180000);
  assert.equal(calendarFreshMs({CALENDAR_FRESH_SECONDS:'60'}),60000);
  assert.equal(calendarFreshMs({CALENDAR_FRESH_SECONDS:'99999'}),900000);
  assert.equal(calendarFreshMs({CALENDAR_FRESH_SECONDS:'x'}),180000);
});

test('slow weather/AQI runtime cache falls through to provider',async()=>{
  const slow={get:()=>new Promise(()=>{}),set:async()=>{}};
  const forecast=createForecastService({cache:slow,cacheIoMs:5,flights:new Map(),schedule:()=>{},
    clock:()=>Date.parse('2026-11-06T08:00Z'),
    fetcher:async()=>{throw Error('offline');}});
  assert.equal((await forecast(31.67,34.57)).state,'unavailable');
  const aqi=createAQIService({cache:slow,cacheIoMs:5,flights:new Map(),schedule:p=>p.catch(()=>{}),
    clock:()=>Date.parse('2026-11-06T08:00Z'),fetcher:async()=>{throw Error('offline');}});
  const first=await aqi(31.67,34.57);assert.equal(first.value,null);
  await first.refresh;
});

test('weather negative cache prevents repeated provider calls',async()=>{
  let calls=0,time=Date.parse('2026-11-06T08:00Z');
  const forecast=createForecastService({cache:{get:async()=>null,set:async()=>{}},flights:new Map(),
    schedule:()=>{},clock:()=>time,fetcher:async()=>{calls++;throw Error('offline');}});
  await forecast(31.67,34.57);await forecast(31.67,34.57);
  assert.equal(calls,1);time+=46000;await forecast(31.67,34.57);assert.equal(calls,2);
});

test('city cell rounds to 4 decimals and negative cache saves quota',async()=>{
  assert.deepEqual(cityCell({latitude:31.67004,longitude:34.57006}),{latitude:31.67,longitude:34.5701});
  let calls=0,reserves=0,time=1000000;
  const resolve=createSharedLocation({
    cache:()=>({get:async()=>null,set:async()=>{}}),now:()=>time,
    env:()=>({BIGDATACLOUD_API_KEY:'k',HOME_GLASS_LOCATION_ACCESS_TOKEN:'t'.repeat(32)}),
    reserve:async()=>{reserves++;},defer:()=>{},
    fetcher:async()=>{calls++;throw Error('offline');}});
  await assert.rejects(resolve({latitude:31.67001,longitude:34.57001}));
  await assert.rejects(resolve({latitude:31.67004,longitude:34.57004}));
  assert.equal(calls,1);assert.equal(reserves,1);
  time+=46000;await assert.rejects(resolve({latitude:31.67001,longitude:34.57001}));
  assert.equal(calls,2);
});

test('city reply echoes the exact caller point, not the rounded cache cell',async()=>{
  // Regression 2026-12-20: Scripting sends 5 decimals, the cell entry has 4,
  // and every consumer exact-checks the echo — a resolved city was rejected
  // and the map/calendar showed no name after moving Ashdod -> Ashkelon.
  let calls=0;
  const resolve=createSharedLocation({
    cache:()=>({get:async()=>null,set:async()=>{}}),now:()=>1000000,
    env:()=>({BIGDATACLOUD_API_KEY:'k',HOME_GLASS_LOCATION_ACCESS_TOKEN:'t'.repeat(32)}),
    reserve:async()=>{},defer:()=>{},
    fetcher:async url=>{calls++;const u=new URL(url);return {ok:true,json:async()=>({
      latitude:Number(u.searchParams.get('latitude')),
      longitude:Number(u.searchParams.get('longitude')),
      city:'Ashqelon',countryName:'Israel'})};}});
  const point={latitude:31.66883,longitude:34.57428};
  const first=await resolve(point);
  assert.equal(first.state,'LOOKUP');assert.equal(first.entry.city,'Ashkelon');
  assert.equal(first.entry.latitude,point.latitude);
  assert.equal(first.entry.longitude,point.longitude);
  // A nearby point in the same cell is served from memory, echoes its own
  // exact point, and does not burn another provider call.
  const nearby={latitude:31.66881,longitude:34.57432};
  const second=await resolve(nearby);
  assert.equal(second.state,'MEMORY');assert.equal(second.entry.city,'Ashkelon');
  assert.equal(second.entry.latitude,nearby.latitude);
  assert.equal(second.entry.longitude,nearby.longitude);
  assert.equal(calls,1);
});

test('annual cache peek never fetches and budget serves marked stale',async()=>{
  let time=100000,calls=0;const tasks=[];
  const read=createAnnualProviderCache({now:()=>time,background:p=>tasks.push(p),ioMs:5,
    freshMs:1000,remote:()=>({get:async()=>null,set:async()=>{}})});
  await assert.rejects(read('k',async()=>{calls++;return [];},{peekOnly:true}),/cache_miss/);
  assert.equal(calls,0);
  await read('k',async()=>[{uid:'a'}]);
  time+=2000;
  const peek=await read('k',async()=>{calls++;return [];},{peekOnly:true});
  assert.equal(peek.state,'PEEK-STALE');assert.equal(calls,0);
  const slow=await read('k',()=>new Promise(()=>{}),{requireFresh:true,budgetMs:5,
    canServeStale:e=>e.code==='calendar_budget_timeout'});
  assert.equal(slow.state,'STALE-TIMEOUT');
});

test('holiday feed revalidates with If-None-Match and reuses body on 304',async()=>{
  const source={provider:'apple-holidays',id:'il_he',color:0};
  const window=monthWindow({now:new Date('2026-10-03T12:00:00Z')});
  const fixture=['BEGIN:VCALENDAR','VERSION:2.0','BEGIN:VEVENT','UID:x',
    'DTSTART;VALUE=DATE:20261003','SUMMARY:Holiday','END:VEVENT','END:VCALENDAR'].join('\r\n');
  const cache={etag:null,lastModified:null,data:null};let seen=[];
  const first=await appleHolidayEvents(source,window,async(url,options)=>{
    seen.push(options.headers);return new Response(fixture,{headers:{etag:'"v1"'}});
  },cache);
  assert.equal(first.length,1);assert.equal(seen[0],undefined);
  const second=await appleHolidayEvents(source,window,async(url,options)=>{
    seen.push(options.headers);return new Response(null,{status:304});
  },cache);
  assert.equal(second.length,1);assert.equal(seen[1]['If-None-Match'],'"v1"');
});
