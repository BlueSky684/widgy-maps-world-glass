import {dayPanel} from '../lib/calendar-bridge/day-panel.js';
import {eventTimes} from '../lib/calendar-bridge/event-times.js';
import {unifiedAgenda} from '../lib/calendar-bridge/unified-agenda.js';
import {resilientEvents} from '../lib/calendar-bridge/resilient-events.js';
import {createHash} from 'node:crypto';
import {BridgeError,origin,privateHeaders,unseal} from '../lib/calendar-bridge/security.js';
import {monthWindow,renderDots} from '../lib/calendar-bridge/dots.js';
import {readEvents} from '../lib/calendar-bridge/providers.js';
import {widgetSnapshot} from '../lib/calendar-bridge/widget-data.js';
import {widgyFields} from '../lib/calendar-bridge/widgy-fields.js';
import {preparedDaysFor} from '../lib/calendar-bridge/prepared-days.js';
import {homeAgenda,homeAgendaFields} from '../lib/calendar-bridge/home-agenda.js';
import {cachedEvents} from '../lib/calendar-bridge/provider-cache.js';
import {monthProviderWindow,monthViewEntry} from '../lib/calendar-bridge/month-provider-window.js';
import {yearProviderWindow,yearPreparedDaysFor,readYearRange} from '../lib/calendar-bridge/year-provider-window.js';
import {cachedAnnualEvents} from '../lib/calendar-bridge/annual-provider-cache.js';
import {calendarGrid} from '../lib/calendar-bridge/calendar-grid.js';
import {sourceZone,withSourceTimeMetadata,sourceTimeFields} from '../lib/calendar-bridge/source-timezones.js';
import {flightProfiles,presentAgenda,agendaPresentationFields} from '../lib/calendar-bridge/agenda-presentation.js';

// Widgy can reuse a render for several hours. Its date must be today's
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
    nativeFields=url.searchParams.get('format')==='widgy';
    compactAgenda=nativeFields && url.searchParams.get('agenda')==='home-v1';
    sourceTimes=url.searchParams.get('time_metadata')==='source-v1';
    presentation=url.searchParams.get('presentation')==='agenda-v2';
    // Older dots-only links must never grant access to titles or locations.
    const state=await unseal(token,'calendar-widget');
    if (!state?.sources?.length || state.sources.length>6) throw new BridgeError('unauthorized',401);
    const view=url.searchParams.get('view') || 'today';
    const preciseDays=view==='day-panel-v3' || view==='day-panel-v4';
    const selectedDays=view==='day-panel-v1' || view==='day-panel-v2' || preciseDays;
    if(preciseDays && (['token','view','day_zone','offset','refresh'].some(name=>url.searchParams.getAll(name).length!==1)
      || !/^(?:[0-9]|1[0-2])$/.test(url.searchParams.get('offset'))))
      throw new BridgeError('invalid_panel');
    if (!selectedDays && !['today','dots'].includes(view)) throw new BridgeError('invalid_view');
    const bounds=url.searchParams.get('bounds') || 'full';
    if(!['full','grid'].includes(bounds) || (view!=='dots' && bounds!=='full'))throw new BridgeError('invalid_bounds');
    const raw=url.searchParams.get('offset') || '0';
    if (!/^-?\d{1,2}$/.test(raw) || (view==='today' && Number(raw)!==0)) throw new BridgeError('invalid_month');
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
      provider=isolated?await resilientEvents(createHash('sha256').update(token).digest('hex'),state,window,providerWindow,{requireFresh:nativeMetadata || selectedDays}):annual?await readYearRange(key,
        ()=>fastAnnual?cachedAnnualEvents(key,()=>fetchProviderWindow(providerWindow),{
          requireFresh:view==='today',
          prepareSnapshot:candidate=>yearPreparedDaysFor(candidate,candidate.events,window,providerWindow),
          canServeStale:error=>!['event_limit','provider_response_too_large','recurrence_limit'].includes(error?.code)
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
      const body=nativeMetadata?{encoded:encodeURIComponent(JSON.stringify({version:1,raw:originalSnapshot,presented:displayed}))}:nativeFields?widgyFields(snapshot):snapshot;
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
    return req.method==='HEAD'?res.status(200).end():res.status(200).send(png);
  } catch(error) {
    report('failed',{status:error instanceof BridgeError?error.status:502,stage});
    if((trace.view==='day-panel-v1' || trace.view==='day-panel-v2' || trace.view==='day-panel-v3' || trace.view==='day-panel-v4') && (stage==='provider' || stage==='response')){
      res.setHeader('Cache-Control','private, no-store');
      return req.method==='HEAD'?res.status(502).end():res.status(502).json({source:'unavailable'});
    }
    return res.status(error instanceof BridgeError?error.status:502).json({
      ...(compactAgenda?homeAgendaFields(null):{}),
      ...(nativeFields && sourceTimes?sourceTimeFields(null):{}),
      ...(nativeFields && presentation?agendaPresentationFields(null):{}),
      ...(nativeFields?widgyFields(null):{}),error:error instanceof BridgeError?error.code:'calendar_read_failed'});
  }
}




