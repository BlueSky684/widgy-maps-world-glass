import {dayPanel} from '../lib/calendar-bridge/day-panel.js';
import {eventTimes} from '../lib/calendar-bridge/event-times.js';
import {unifiedAgenda} from '../lib/calendar-bridge/unified-agenda.js';
import {resilientEvents} from '../lib/calendar-bridge/resilient-events.js';
import {createHash} from 'node:crypto';
import {BridgeError,origin,privateHeaders,unseal} from '../lib/calendar-bridge/security.js';
import {monthWindow,renderDots} from '../lib/calendar-bridge/dots.js';
import {readEvents} from '../lib/calendar-bridge/providers.js';
import {widgetSnapshot} from '../lib/calendar-bridge/widget-data.js';
import {widgetFields} from '../lib/calendar-bridge/widget-fields.js';
import {preparedDaysFor} from '../lib/calendar-bridge/prepared-days.js';
import {homeAgenda,homeAgendaFields} from '../lib/calendar-bridge/home-agenda.js';
import {cachedEvents} from '../lib/calendar-bridge/provider-cache.js';
import {monthProviderWindow,monthViewEntry} from '../lib/calendar-bridge/month-provider-window.js';
import {yearProviderWindow,yearPreparedDaysFor,readYearRange} from '../lib/calendar-bridge/year-provider-window.js';
import {cachedAnnualEvents} from '../lib/calendar-bridge/annual-provider-cache.js';
import {calendarGrid} from '../lib/calendar-bridge/calendar-grid.js';
import {sourceZone,withSourceTimeMetadata,sourceTimeFields} from '../lib/calendar-bridge/source-timezones.js';
import {flightProfiles,presentAgenda,agendaPresentationFields} from '../lib/calendar-bridge/agenda-presentation.js';
import {DateTime} from 'luxon';
import {strongETag,etagMatches} from '../lib/cache-helpers.js';

// The widget can reuse a render for several hours. Its date must be today's
// date in the requested zone, and the minute must exist (including DST).
function panelScope(params,window,now) {
  const stamp=params.get('refresh');
  if(!/^\d{12}$/.test(stamp))throw new BridgeError('invalid_refresh');
  const format=new Intl.DateTimeFormat('en-GB',{timeZone:window.zone,year:'numeric',month:'2-digit',day:'2-digit'});
  const parts=Object.fromEntries(format.formatToParts(now).map(part=>[part.type,part.value]));
  const scope=parts.year+parts.month+parts.day;
  if(!stamp.startsWith(scope) || Number(stamp.slice(8,10))>23 || Number(stamp.slice(10))>59)
    throw new BridgeError('invalid_refresh');
  const local=window.month.set({year:Number(parts.year),month:Number(parts.month),day:Number(parts.day),
    hour:Number(stamp.slice(8,10)),minute:Number(stamp.slice(10))});
  if(!local.isValid || local.toFormat('yyyyMMddHHmm')!==stamp)throw new BridgeError('invalid_refresh');
  return scope;
}

// Packed transport for the widget: `all` is every month joined by '§' in
// chronological order so the widget needs one JSON field instead of
// thirteen (year-panel-v5: m0..m12) or twenty-five (year-panel-v6:
// p12..p1 for offsets -12..-1, then m0..m12). Month values are
// ASCII-encoded (dayPanel version 5 / 'OFF') and never contain '§', so no
// escaping is needed and all.split('§') returns the months exactly.
const yearOffsets=view=>view==='year-panel-v6'
  ? Array.from({length:25},(_,i)=>i-12)
  : Array.from({length:13},(_,i)=>i);
const yearKey=offset=>offset<0?'p'+(-offset):'m'+offset;
function withYearAll(payload,offsets=yearOffsets('year-panel-v5')) {
  payload.all=offsets.map(offset=>payload[yearKey(offset)]).join('§');
  return payload;
}
function offlineYear(offsets=yearOffsets('year-panel-v5')) {
  return withYearAll(Object.fromEntries(offsets.map(offset=>[yearKey(offset),'OFF'])),offsets);
}

// day-v1 rate limit, per token hash, in-process only. Distributed limiting
// needs Redis (Runtime Cache has no atomic counter); this bounds a single
// instance and is documented as such. No token or titles are stored/logged.
const dayRate=new Map();
function dayRateCheck(scope,date,nowMs) {
  let slot=dayRate.get(scope);
  if(!slot || nowMs-slot.windowStart>=60000) {
    slot={windowStart:nowMs,count:0,dates:new Set(),day:new Date(nowMs).toISOString().slice(0,10)};
    dayRate.set(scope,slot);
    while(dayRate.size>256)dayRate.delete(dayRate.keys().next().value);
  }
  if(slot.day!==new Date(nowMs).toISOString().slice(0,10)){slot.day=new Date(nowMs).toISOString().slice(0,10);slot.dates.clear();}
  slot.count++;slot.dates.add(date);
  return slot.count<=30 && slot.dates.size<=60;
}
function dayBody(date,zone,state,events,window) {
  const days=preparedDaysFor({pending:Promise.resolve(events)},events,window);
  const day=days.find(d=>d.date===date);
  const rows=(day?.events||[]).map(event=>{
    const time=event.allDay?null:eventTimes(event,zone);
    return {event,time};
  }).sort((a,b)=>Number(!!a.time)-Number(!!b.time)||(a.time?.startMs??0)-(b.time?.startMs??0));
  const clean=v=>String(v||'').replace(/[\u0000-\u001f\u007f]/g,' ').trim();
  const shown=rows.slice(0,5).map(({event,time})=>({
    time:time?time.start.toFormat('HH:mm')+' – '+time.end.toFormat('HH:mm'):'ALL DAY',
    title:Array.from(clean(event.title)||'Untitled event').slice(0,45).join(''),
    color:event.color,allDay:Boolean(event.allDay)
  }));
  const heading=DateTime.fromISO(date,{zone}).toFormat('ccc dd LLL yyyy',{locale:'en'}).toUpperCase();
  const text=state==='unavailable'?heading+'\n\nCalendar unavailable':
    heading+'\n\n'+(shown.length?shown.map(r=>r.time+'\n'+r.title).join('\n\n'):'No events on this day')+
    (rows.length>shown.length?'\n+'+(rows.length-shown.length)+' more':'');
  return {version:1,date,zone,state,empty:state!=='unavailable'&&rows.length===0,
    total:state==='unavailable'?-1:rows.length,more:Math.max(0,rows.length-shown.length),
    rows:state==='unavailable'?[]:shown,text};
}

// One rolling year covers two provider years; the +/-12-month panel covers
// up to three. Share the existing, account-scoped source cache with V3/V4.
// Never cache the encoded widget response.
async function yearPanel(state,token,window,now,scope,params,trace,offsets) {
  const zone=window.zone,account=createHash('sha256').update(token).digest('hex');
  const groups=new Map(),months=[];
  for(const offset of offsets) {
    const frame=offset===0?window:monthWindow({offset,zone,now});
    const year=frame.month.year;
    if(!groups.has(year))groups.set(year,{range:yearProviderWindow({offset,zone,now}),items:[]});
    const group=groups.get(year),item={frame,offset,range:group.range};
    group.items.push(item);
    months.push(item);
  }
  const read=async item=>{
    try {
      item.provider=await resilientEvents(account,state,item.frame,item.range,{requireFresh:true,budgetMs:10000});
      if(item.provider.rangeFallback)trace.rangeFallback=true;
    } catch { /* Source failures leave the affected months OFF. */ }
  };
  await Promise.all([...groups.values()].map(async ({items})=>{
    const [first,...rest]=items;
    await read(first);
    if(first.provider && !first.provider.rangeFallback) {
      for(const item of rest)item.provider=first.provider;
      return;
    }
    // An annual capacity rejection may be followed by a failure of that
    // first month too. Reuse the source reader's backoff and capacity hints
    // for later months, with bounded concurrency even on dense calendars.
    const worker=async()=>{while(rest.length)await read(rest.shift());};
    await Promise.all([worker(),worker()]);
  }));
  trace.yearStale=months.some(m=>m.provider?.state==='STALE-TIMEOUT');
  // Start from the month-key envelope only, so the byte budget below (and
  // therefore which months are included) is unchanged; `all` is added last.
  const payload=Object.fromEntries(offsets.map(offset=>[yearKey(offset),'OFF']));
  // Count complete ASCII strings plus the JSON envelope, never cut a record.
  // Include nearest months first (0,+1,-1,+2,-2,...) so the budget cuts the
  // farthest months; for offsets 0..12 this is the original order.
  let bytes=JSON.stringify(payload).length;
  const nearest=[...months].sort((a,b)=>Math.abs(a.offset)-Math.abs(b.offset) || b.offset-a.offset);
  for(const {frame,range,provider,offset} of nearest) {
    if(!provider || provider.missingSources || !(provider.availability==='current' || provider.state==='STALE-TIMEOUT'))continue;
    try {
      const {entry}=provider;
      if(provider.availability==='current' && !(entry.until>Date.now()))continue;
      const events=await entry.pending,cache=entry.renderCache || entry;
      const days=provider.rangeFallback?preparedDaysFor(monthViewEntry(cache,frame,12),events,frame):
        yearPreparedDaysFor(cache,events,frame,range);
      const value=dayPanel(days,e=>eventTimes(e,zone),frame.month,
        {version:5,window:frame,scope,offset,sources:state.sources});
      if(bytes+value.length-3>4000000)continue;
      payload[yearKey(offset)]=value;
      bytes+=value.length-3;
    } catch { /* Invalid grid, event, or encoding: do not return a partial month. */ }
  }
  // Check again after all provider I/O and formatting, including midnight.
  const end=new Date();
  try {
    if(panelScope(params,window,end)!==scope)return offlineYear(offsets);
  } catch {return offlineYear(offsets);}
  for(const {provider,offset} of months) {
    if(provider?.availability==='current' && !(provider.entry.until>end.getTime()))payload[yearKey(offset)]='OFF';
  }
  return withYearAll(payload,offsets);
}

export function clientMaxAge(snapshot,providerUntil,instant=Date.now(),agendaUntil=Infinity){
  // Reuse identical sequential Home field requests on the device only.
  // Never keep a response beyond a provider refresh or an event transition.
  return Math.max(0,Math.floor(Math.min(30000,providerUntil-instant,
    snapshot.validUntil-instant,snapshot.home.validUntil-instant,agendaUntil-instant)/1000));
}
export default async function handler(req,res) {
  let contextRequest=false,timeImage=false;
  try {const q=new URL(req.url,'https://calendar.invalid').searchParams;
    // Legacy dot images already use render as a cache revision parameter.
    // Only the explicit time-image mode belongs to the new adapter.
    contextRequest=q.has('context');timeImage=q.get('render')==='home-time-v1';} catch {}
  if(timeImage) {
    const {homeTimeImage}=await import('../lib/calendar-bridge/home-time-image.js');
    return homeTimeImage(handler)(req,res);
  }
  if(contextRequest) {
    const {widgetContext}=await import('../lib/widget-context.js');
    return widgetContext(handler)(req,res);
  }
  const started=performance.now();
  const method=req.method==='GET'?'GET':req.method==='HEAD'?'HEAD':'OTHER';
  // Log bounded operational fields only: never URLs, tokens, event content,
  // source identifiers, credentials, coordinates or request headers.
  const trace={};
  let stage='validation';
  const report=(phase,details={})=>console.info(JSON.stringify({
    event:'calendar_response_v1',phase,method,
    elapsedMs:Math.round((performance.now()-started)*10)/10,...trace,...details
  }));
  report('started');
  privateHeaders(res);
  res.setHeader('X-Calendar-Revision','flight-auto-v1');
  let nativeFields=false,compactAgenda=false,sourceTimes=false,presentation=false;
  try {
    if (req.method!=='GET' && req.method!=='HEAD') throw new BridgeError('method_not_allowed',405);
    const url=new URL(req.url,origin()),token=url.searchParams.get('token');
    nativeFields=['widgy','widget'].includes(url.searchParams.get('format')); // 'widgy' kept as legacy alias
    compactAgenda=nativeFields && url.searchParams.get('agenda')==='home-v1';
    sourceTimes=url.searchParams.get('time_metadata')==='source-v1';
    presentation=url.searchParams.get('presentation')==='agenda-v2';
    // Older dots-only links must never grant access to titles or locations.
    const state=await unseal(token,'calendar-widget');
    if (!state?.sources?.length || state.sources.length>6) throw new BridgeError('unauthorized',401);
    const view=url.searchParams.get('view') || 'today';
    const packedYear=view==='year-panel-v5' || view==='year-panel-v6';
    const preciseDays=view==='day-panel-v3' || view==='day-panel-v4' || packedYear;
    const selectedDays=view==='day-panel-v1' || view==='day-panel-v2' || preciseDays;
    if(preciseDays && (['token','view','day_zone','offset','refresh'].some(name=>url.searchParams.getAll(name).length!==1)
      || !/^(?:[0-9]|1[0-2])$/.test(url.searchParams.get('offset'))))
      throw new BridgeError('invalid_panel');
    if (!selectedDays && !['today','dots','day-v1'].includes(view)) throw new BridgeError('invalid_view');
    const bounds=url.searchParams.get('bounds') || 'full';
    if(!['full','grid'].includes(bounds) || (view!=='dots' && bounds!=='full'))throw new BridgeError('invalid_bounds');
    const raw=url.searchParams.get('offset') || '0';
    if (!/^-?\d{1,2}$/.test(raw) || (view==='today' && Number(raw)!==0) || (packedYear && raw!=='0')) throw new BridgeError('invalid_month');
    // The phone's civil day can differ from the zone saved at connection time.
    // This opt-in changes day membership, not the established event-clock policy.
    // Reject unresolved widget variables instead of silently showing yesterday.
    const requestedDayZone=url.searchParams.get('day_zone');
    if(requestedDayZone!==null && !sourceZone(requestedDayZone))throw new BridgeError('invalid_timezone');
    const dayZone=requestedDayZone ?? state.zone;
    const unified=view==='today' && url.searchParams.get('agenda')==='unified-v1';
    const nativeMetadata=unified || (view==='today' && url.searchParams.get('metadata')==='native-v1');
    const flights=(presentation || nativeMetadata) && view==='today'?flightProfiles(url.searchParams.get('flights')):[];
    const automatic=url.searchParams.get('flight_mode')==='auto-v1';
    const now=new Date(),window=monthWindow({offset:Number(raw),zone:dayZone,now});
    const scope=preciseDays?panelScope(url.searchParams,window,now):null;
    Object.assign(trace,{view,bounds,offset:Number(raw),
      validationMs:Math.round((performance.now()-started)*10)/10,
      sources:{google:state.sources.filter(s=>s.provider==='google').length,
        icloud:state.sources.filter(s=>s.provider==='icloud').length,
        holidays:state.sources.filter(s=>s.provider==='apple-holidays').length}});
    if(view==='day-v1') {
      stage='provider';
      const allowed=new Set(['token','view','date','day_zone']);
      for(const key of url.searchParams.keys())
        if(!allowed.has(key) || url.searchParams.getAll(key).length!==1)
          throw new BridgeError('invalid_day');
      const date=url.searchParams.get('date')||'';
      const day=DateTime.fromISO(date,{zone:dayZone});
      const currentMonth=DateTime.fromJSDate(now,{zone:dayZone}).startOf('month');
      const offset=day.isValid?(day.year-currentMonth.year)*12+day.month-currentMonth.month:-1;
      if(!/^\d{4}-\d{2}-\d{2}$/.test(date) || !day.isValid || day.toISODate()!==date ||
        offset<0 || offset>12)throw new BridgeError('invalid_day');
      const scopeHash=createHash('sha256').update(token).digest('hex');
      if(!dayRateCheck(scopeHash,date,Date.now())) {
        res.setHeader('Retry-After','60');
        report('failed',{status:429,stage});
        return res.status(429).json({error:'rate_limited'});
      }
      const dayWindow={month:day.startOf('month'),start:day.startOf('day'),
        end:day.startOf('day').plus({days:1}),weeks:1,zone:dayZone};
      let body=null;
      // 1) Cut from the existing annual snapshot without forcing a refresh.
      try {
        const frame=monthWindow({offset,zone:dayZone,now});
        const range=yearProviderWindow({offset,zone:dayZone,now});
        const peek=await resilientEvents(scopeHash,state,frame,range,{peekOnly:true});
        if(!peek.missingSources) {
          const stale=peek.staleSources>0 || peek.availability!=='current';
          body=dayBody(date,dayZone,stale?'stale':'current',peek.entry.events,dayWindow);
          trace.daySource='annual-cache';
        }
      } catch { /* cache miss: fall through to a day-range read */ }
      // 2) Miss: read only this day's range from each source.
      if(!body) {
        try {
          const provider=await resilientEvents(scopeHash,state,dayWindow,dayWindow,
            {requireFresh:true,budgetMs:10000});
          trace.daySource='day-range';
          body=provider.missingSources
            ? dayBody(date,dayZone,'unavailable',[],dayWindow)
            : dayBody(date,dayZone,provider.availability==='current'?'current':'stale',
                provider.entry.events,dayWindow);
        } catch {
          body=dayBody(date,dayZone,'unavailable',[],dayWindow);
        }
      }
      const payload=JSON.stringify(body),etag=strongETag(payload);
      const todayIso=DateTime.fromJSDate(now,{zone:dayZone}).toISODate();
      res.setHeader('Content-Type','application/json; charset=utf-8');
      res.setHeader('ETag',etag);
      res.setHeader('Cache-Control',body.state==='unavailable'
        ?'private, no-store'
        :`private, max-age=${date===todayIso?30:60}, must-revalidate`);
      res.setHeader('X-Calendar-Data-State',body.state);
      report('prepared',{status:200,dayState:body.state,bodyBytes:payload.length});
      if(etagMatches(req.headers?.['if-none-match'],etag))return res.status(304).end();
      return req.method==='HEAD'?res.status(200).end():res.status(200).send(payload);
    }
    if(packedYear) {
      stage='provider';
      trace.providerWindow='rolling-year';
      res.setHeader('Cache-Control','private, no-store');
      res.setHeader('Content-Type','application/json; charset=utf-8');
      res.setHeader('X-Calendar-Panel',view);
      const offsets=yearOffsets(view);
      const panel=await yearPanel(state,token,window,now,scope,url.searchParams,trace,offsets);
      const count=offsets.map(offset=>panel[yearKey(offset)]).filter(v=>v!=='OFF').length;
      res.setHeader('X-Calendar-Data-State',count===offsets.length?(trace.yearStale?'stale':'current'):count?'partial':'unavailable');
      report('prepared',{status:200,availableMonths:count});
      return req.method==='HEAD'?res.status(200).end():res.status(200).json(panel);
    }
    const isolated=view==='dots' || nativeMetadata || selectedDays;
    const fastAnnual=isolated || url.searchParams.get('reuse')==='year-v2';
    const annual=fastAnnual || url.searchParams.get('reuse')==='year-v1';
    const pooled=annual || url.searchParams.get('reuse')==='months-v1';
    trace.providerWindow=annual?'calendar-year':pooled?'adjacent-months':'single-month';
    const providerWindow=annual?yearProviderWindow({offset:Number(raw),zone:dayZone,now}):
      pooled?monthProviderWindow({offset:Number(raw),zone:dayZone,now}):window;
    const monthKey=createHash('sha256').update(`${token}:${window.month.toISODate()}${requestedDayZone===null?'':':'+dayZone}`).digest('hex');
    const key=pooled?createHash('sha256').update(JSON.stringify([fastAnnual?'year-v2':annual?'year-v1':'months-v1',token,providerWindow.zone,
      providerWindow.start.toISO(),providerWindow.end.toISO()])).digest('hex'):monthKey;
    stage='provider';
    const providerStarted=performance.now();
    const fetchProviderWindow=range=>{
      const work=readEvents(state,range);
      // Build the account-independent date grid while provider I/O is pending,
      // rather than adding its CPU work after the final provider response.
      // Grid preparation is optional here; normal validation still runs later.
      try {calendarGrid(range);} catch {}
      return work;
    };
    let provider;
    try {
      provider=isolated?await resilientEvents(createHash('sha256').update(token).digest('hex'),state,window,providerWindow,{requireFresh:nativeMetadata || selectedDays,budgetMs:10000}):annual?await readYearRange(key,
        ()=>fastAnnual?cachedAnnualEvents(key,()=>fetchProviderWindow(providerWindow),{
          requireFresh:view==='today',budgetMs:10000,
          prepareSnapshot:candidate=>yearPreparedDaysFor(candidate,candidate.events,window,providerWindow),
          canServeStale:error=>error?.code==='calendar_budget_timeout' || !['event_limit','provider_response_too_large','recurrence_limit'].includes(error?.code)
        }):cachedEvents(key,()=>fetchProviderWindow(providerWindow)),
        ()=>cachedEvents(monthKey,()=>fetchProviderWindow(window))):
        await cachedEvents(key,()=>fetchProviderWindow(providerWindow));
      if(provider.rangeFallback)trace.rangeFallback=true;
    } catch(error) {
      // Very dense calendars may exceed a provider's per-request limits over
      // three months. Retry only these capacity failures using the old range.
      if(isolated || annual || !pooled || !['event_limit','provider_response_too_large','recurrence_limit'].includes(error?.code))throw error;
      trace.rangeFallback=true;
      provider=await cachedEvents(monthKey,()=>fetchProviderWindow(window));
    }
    const {entry,state:providerCache}=provider;
    trace.providerCache=providerCache;
    const events=await entry.pending;
    if(fastAnnual) {
      const stale=entry.until<=Date.now();
      res.setHeader('X-Calendar-Data-State',provider.availability || (stale?(providerCache==='STALE-ERROR'?'refresh-failed':providerCache==='STALE'?'refreshing':'stale'):'current'));
      if(Number.isFinite(entry.startedAt))res.setHeader('X-Calendar-Data-Age',String(Math.max(0,Math.floor((Date.now()-entry.startedAt)/1000))));
      if(isolated){res.setHeader('X-Calendar-Missing-Sources',String(provider.missingSources));res.setHeader('X-Calendar-Stale-Sources',String(provider.staleSources));}
      if(stale || provider.missingSources)res.setHeader('Cache-Control','private, no-store');
    }
    trace.providerWaitMs=Math.round((performance.now()-providerStarted)*10)/10;
    stage='response';
    const responseStarted=performance.now();
    const renderEntry=entry.renderCache || entry;
    const viewEntry=pooled?monthViewEntry(renderEntry,window,annual?12:3):renderEntry;
    const pngKey=bounds==='grid'?'pngGrid':'png';
    const preparedDays=annual && view==='dots' && viewEntry[pngKey]?undefined:
      annual && !provider.rangeFallback?yearPreparedDaysFor(renderEntry,events,window,providerWindow):
      preparedDaysFor(viewEntry,events,window);
    if(selectedDays){
      // Keep personal titles out of caches. A stale or partial provider
      // result must never look like a confirmed empty calendar.
      res.setHeader('Cache-Control','private, no-store');
      res.setHeader('Content-Type','application/json; charset=utf-8');
      res.setHeader('X-Calendar-Panel',view);
      const fresh=!provider.missingSources && !provider.staleSources &&
        provider.availability==='current' && entry.until>Date.now();
      const month=view==='day-panel-v2' || preciseDays ? window.month : null;
      const panel=fresh ? dayPanel(preparedDays,e=>eventTimes(e,dayZone),month,
        preciseDays?{version:view==='day-panel-v4'?4:3,window,scope,offset:Number(raw),sources:state.sources}:null) : {source:'unavailable'};
      if(preciseDays && (!fresh || entry.until<=Date.now() || panelScope(url.searchParams,window,new Date())!==scope))
        throw new BridgeError('unavailable',502);
      report('prepared',{status:200,responseMs:Math.round((performance.now()-responseStarted)*10)/10});
      return req.method==='HEAD'?res.status(200).end():res.status(200).json(panel);
    }
    if(view==='today'){
      // Reuse date parsing, ordering and overlap indexing, not the timed Home
      // snapshot: NOW/NEXT EVENT and generatedAt still use the current instant.
      const originalSnapshot=widgetSnapshot(events,window,new Date(),preparedDays,
        nativeMetadata?{rowLimit:256}:requestedDayZone===null || presentation?undefined:{timeZone:state.zone});
      const displayed=presentation || nativeMetadata?presentAgenda(originalSnapshot,preparedDays,flights,automatic):originalSnapshot;
      const snapshot=sourceTimes?withSourceTimeMetadata(displayed,preparedDays):displayed;
      const agenda=compactAgenda?homeAgenda(preparedDays,snapshot,flights,automatic):null;
      const unifiedView=unified?unifiedAgenda(preparedDays,window,new Date(),flights,automatic):null;
      const maxAge=clientMaxAge(snapshot,entry.until,Date.now(),Math.min(agenda?.validUntil??Infinity,unifiedView?.validUntil??Infinity));
      if(maxAge>0)res.setHeader('Cache-Control',`private, max-age=${maxAge}, must-revalidate`);
      res.setHeader('Content-Type','application/json; charset=utf-8');
      res.setHeader('X-Calendar-Provider-Cache',providerCache);
      res.setHeader('Server-Timing',`calendar;dur=${(performance.now()-started).toFixed(1)}`);
      const body=nativeMetadata?{encoded:encodeURIComponent(JSON.stringify({version:1,raw:originalSnapshot,presented:displayed}))}:nativeFields?widgetFields(snapshot):snapshot;
      if(unifiedView)body.agenda=unifiedView;
      if(nativeFields && sourceTimes)Object.assign(body,sourceTimeFields(snapshot));
      if(nativeFields && presentation)Object.assign(body,agendaPresentationFields(snapshot));
      if(compactAgenda)Object.assign(body,homeAgendaFields(agenda));
      report('prepared',{status:200,responseMs:Math.round((performance.now()-responseStarted)*10)/10});
      return req.method==='HEAD'?res.status(200).end():res.status(200).json(body);
    }
    if(!viewEntry[pngKey]) {
      const pending=renderDots(events,window,{bounds,preparedDays});
      viewEntry[pngKey]=pending;
      // A transient image error must not poison this otherwise valid snapshot.
      pending.catch(()=>{if(viewEntry[pngKey]===pending)delete viewEntry[pngKey];});
    }
    const png=await viewEntry[pngKey];
    const etag=strongETag(png);res.setHeader('ETag',etag);
    // Reuse month dots on the device within the same provider freshness window.
    // privateHeaders continues to forbid shared/CDN caching of private calendars.
    const remaining=Math.max(0,Math.floor((entry.until-Date.now())/1000));
    if(!provider.missingSources && (!fastAnnual || remaining>0))res.setHeader('Cache-Control',`private, max-age=${Math.min(30,remaining)}, must-revalidate`);
    res.setHeader('Content-Type','image/png');
    res.setHeader('X-Calendar-Provider-Cache',providerCache);
    res.setHeader('Server-Timing',`calendar;dur=${(performance.now()-started).toFixed(1)}`);
    res.setHeader('X-Calendar-Generated-For',window.month.toFormat('yyyy-MM'));
    report('prepared',{status:200,responseMs:Math.round((performance.now()-responseStarted)*10)/10,
      pngBytes:png.length,bodyBytes:method==='HEAD'?0:png.length});
    if(etagMatches(req.headers?.['if-none-match'],etag))return res.status(304).end();
    return req.method==='HEAD'?res.status(200).end():res.status(200).send(png);
  } catch(error) {
    report('failed',{status:error instanceof BridgeError?error.status:502,stage});
    if((trace.view==='year-panel-v5' || trace.view==='year-panel-v6') && stage==='provider')
      return req.method==='HEAD'?res.status(502).end():res.status(502).json(offlineYear(yearOffsets(trace.view)));
    if((trace.view==='day-panel-v1' || trace.view==='day-panel-v2' || trace.view==='day-panel-v3' || trace.view==='day-panel-v4') && (stage==='provider' || stage==='response')){
      res.setHeader('Cache-Control','private, no-store');
      return req.method==='HEAD'?res.status(502).end():res.status(502).json({source:'unavailable'});
    }
    return res.status(error instanceof BridgeError?error.status:502).json({
      ...(compactAgenda?homeAgendaFields(null):{}),
      ...(nativeFields && sourceTimes?sourceTimeFields(null):{}),
      ...(nativeFields && presentation?agendaPresentationFields(null):{}),
      ...(nativeFields?widgetFields(null):{}),error:error instanceof BridgeError?error.code:'calendar_read_failed'});
  }
}




