import {createHash, timingSafeEqual} from 'node:crypto';
import {getCache, waitUntil} from '@vercel/functions';
import {reserveBudget} from './budget.js';
import {createNegativeCache} from '../cache-helpers.js';

const FRESH_MS = 3600000, RETAIN_MS = 21600000;
// Round the city cache key to a ~11 m cell (4 decimal places). GPS jitter of
// a few metres must not burn BigDataCloud quota; the provider is queried with
// the rounded point and its echo is validated against that same point, so the
// consistency check stays exact. City boundaries can still differ inside a
// cell only within ~11 m of a border, which the stale fallback already covers.
export function cityCell(point) {
  const round=v=>{const r=Math.round(v*10000)/10000;return r===0?0:r;};
  return {latitude:round(point.latitude),longitude:round(point.longitude)};
}
const clean = (s, n) => typeof s === 'string' ? Array.from(s.replace(/[\u0000-\u001f\u007f]/g, '').trim()).slice(0,n).join('') : '';
export function coordinates(lat, lon) {
  const number = (v, limit) => typeof v === 'string' && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(v) && Math.abs(Number(v)) <= limit ? Number(v) : null;
  const latitude=number(lat,90), longitude=number(lon,180);
  if(latitude === null || longitude === null) throw Error('invalid_coordinates');
  return {latitude,longitude};
}
export function authorizeLocation(url, env=process.env, {requireProvider=true}={}) {
  const expected=(env.HOME_GLASS_LOCATION_ACCESS_TOKEN || env.WIDGY_LOCATION_ACCESS_TOKEN) || '', actual=url.searchParams.get('location_key') || '';
  if(expected.length<32 || (requireProvider && !env.BIGDATACLOUD_API_KEY)) throw Error('not_configured');
  if(url.searchParams.getAll('location_key').length!==1 || Buffer.byteLength(actual)!==Buffer.byteLength(expected) || !timingSafeEqual(Buffer.from(actual),Buffer.from(expected))) throw Error('unauthorized');
  if(url.searchParams.getAll('lat').length!==1 || url.searchParams.getAll('lon').length!==1) throw Error('invalid_coordinates');
  return coordinates(url.searchParams.get('lat'),url.searchParams.get('lon'));
}
const bounded = (promise, ms) => {
  let timer;
  return Promise.race([promise, new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('timeout')),ms);})]).finally(()=>clearTimeout(timer));
};

// Regional cache is shared across function instances; memory and single-flight
// are optimizations only. Simultaneous cold misses on DIFFERENT instances may
// still make two provider calls: Runtime Cache offers no atomic distributed lock.
export function createSharedLocation({cache=()=>getCache({namespace:'home-glass-location-v1'}), fetcher=fetch, now=Date.now, env=()=>process.env, reserve=reserveBudget, defer=waitUntil, negativeTtlMs=45000}={}) {
  const memory=new Map(), pending=new Map(), negative=createNegativeCache({ttlMs:negativeTtlMs,now});
  function valid(entry, point, maxAge) {
    const age=entry ? now()-entry.observedAt : -1;
    return entry && entry.latitude===point.latitude && entry.longitude===point.longitude && age>=0 && age<maxAge && clean(entry.city,80)===entry.city && !!entry.city && clean(entry.countryName,100)===entry.countryName && !!entry.countryName;
  }
  function remember(key,entry) {
    memory.delete(key); memory.set(key,entry);
    while(memory.size>256)memory.delete(memory.keys().next().value);
  }
  return async function resolve(input) {
    const point=cityCell(input);
    // Rounding is an internal cache detail and must not leak into the reply:
    // every consumer (map-city, native label, the widget JS source) verifies
    // that the entry echoes the exact point it asked about, so returning the
    // rounded cell point made them all reject a successfully resolved city
    // whenever the caller sent more than 4 decimals (Scripting sends 5).
    // The stored entry keeps the cell point; only the presentation echoes
    // the caller's point, which is inside that same ~11 m cell.
    const present=result=>({state:result.state,
      entry:{...result.entry,latitude:input.latitude,longitude:input.longitude}});
    const config=env();
    // Vercel still carries only the legacy WIDGY_* names (the HOME_GLASS_*
    // copies were never created); authorizeLocation already falls back, and
    // the resolver must too or every lookup throws not_configured.
    const token=config.HOME_GLASS_LOCATION_ACCESS_TOKEN || config.WIDGY_LOCATION_ACCESS_TOKEN;
    if(!config.BIGDATACLOUD_API_KEY || !token) throw Error('not_configured');
    const key=createHash('sha256').update(JSON.stringify([token,config.BIGDATACLOUD_API_KEY,point.latitude,point.longitude,'en'])).digest('hex');
    const previous=memory.get(key);
    if(valid(previous,point,FRESH_MS))return present({entry:previous,state:'MEMORY'});
    if(pending.has(key))return pending.get(key).then(present);
    if(pending.size>=32)throw Error('busy');
    const work=(async()=>{
      let remote, store;
      try {store=cache(); remote=await bounded(Promise.resolve(store.get(key)),400);}catch{}
      if(valid(remote,point,FRESH_MS)){remember(key,remote);return {entry:remote,state:'SHARED'};}
      const stale=[previous,remote].filter(e=>valid(e,point,RETAIN_MS)).sort((a,b)=>b.observedAt-a.observedAt)[0];
      if(negative.active(key)) {
        if(stale){remember(key,stale);return {entry:stale,state:'STALE'};}
        throw Error('location_unavailable');
      }
      try {
        const url=new URL('https://api-bdc.net/data/reverse-geocode');
        url.search=new URLSearchParams({latitude:String(point.latitude),longitude:String(point.longitude),localityLanguage:'en',key:config.BIGDATACLOUD_API_KEY});
        // Count attempts before sending; timeouts/errors are not refunded.
        await reserve();
        const response=await fetcher(url,{signal:AbortSignal.timeout(3500),redirect:'error'});
        if(!response.ok)throw Error('provider_unavailable');
        const data=await response.json();
        if(typeof data.latitude!=='number'||typeof data.longitude!=='number'||Math.abs(data.latitude-point.latitude)>0.000011||Math.abs(data.longitude-point.longitude)>0.000011)throw Error('provider_mismatch');
        let city=clean(data.city,80)||clean(data.locality,80); const countryName=clean(data.countryName,100);
        if(!city||!countryName)throw Error('provider_incomplete');
        if(/^Ashqelon$/i.test(city))city='Ashkelon';
        const entry={...point,city,countryName,observedAt:now()};
        negative.clear(key);remember(key,entry);
        // A cache write is optional work, not a prerequisite for displaying the
        // already validated city. Keep it alive after the response on Vercel.
        // Cache errors must never reject the response or become unhandled.
        if(store) {
          const write=bounded(Promise.resolve().then(()=>store.set(key,entry,{ttl:RETAIN_MS/1000,name:'widget-location'})),400).catch(()=>{});
          try { defer(write); } catch {}
        }
        return {entry,state:'LOOKUP'};
      } catch {
        negative.mark(key);
        if(stale){remember(key,stale);return {entry:stale,state:'STALE'};}
        throw Error('location_unavailable');
      }
    })();
    pending.set(key,work);
    try{return present(await work);}finally{pending.delete(key);}
  };
}
export const sharedLocation=createSharedLocation();
// Only successful, fresh exact-coordinate responses may be reused privately.
// Never renew the resolver's original one-hour freshness window, or cache its
// stale-on-error fallback. Full request URLs include the access key and point.
export function locationClientMaxAge(result, now=Date.now()) {
  const observed=result?.entry?.observedAt;
  if(!['MEMORY','SHARED','LOOKUP'].includes(result?.state) || !Number.isFinite(observed) || !Number.isFinite(now) || observed>now)return 0;
  return Math.max(0,Math.floor(Math.min(60000,observed+FRESH_MS-now)/1000));
}
export function locationErrorStatus(error) {
  return ({not_configured:503,unauthorized:403,invalid_coordinates:400,busy:503})[error.message]||502;
}
export async function locationHandler(req,res) {
  // Observe the city-label request independently of map rendering. Never log
  // URLs, tokens, coordinates, city names, or raw provider errors.
  const started=Date.now();
  const report=(phase,fields={})=>{
    try { console.info(JSON.stringify({event:'city_label_response_v1',phase,elapsedMs:Date.now()-started,...fields})); } catch {}
  };
  report('started');
  if(typeof res.once==='function') {
    res.once('finish',()=>report('finished',{status:res.statusCode}));
    res.once('close',()=>{if(!res.writableFinished)report('closed_early');});
  }
  res.setHeader('Cache-Control','private, no-store');
  res.setHeader('CDN-Cache-Control','no-store');
  res.setHeader('Vercel-CDN-Cache-Control','no-store');
  // This route returns before fetch-probe's generic CORS headers. The widget’s
  // JavaScript fetch must be able to read both success and error responses.
  // No cookie credentials: the actual GET still requires the access token.
  res.setHeader('Access-Control-Allow-Origin','*');
  res.setHeader('Access-Control-Allow-Methods','GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers','Accept, Accept-Language, Content-Language, Content-Type');
  if(req.method==='OPTIONS'){report('prepared',{status:204});return res.status(204).end();}
  if(req.method && req.method!=='GET') {
    res.setHeader('Allow','GET, OPTIONS');
    report('prepared',{status:405});
    return res.status(405).end();
  }
  try {
    const url=new URL(req.url,'https://location.invalid');
    const point=authorizeLocation(url), result=await sharedLocation(point);
    const maxAge=locationClientMaxAge(result);
    if(maxAge>0)res.setHeader('Cache-Control',`private, max-age=${maxAge}, must-revalidate`);
    res.setHeader('X-Location-Cache',result.state);
    report('prepared',{status:200,cache:result.state,cityAvailable:!!result.entry?.city});
    return res.status(200).json(result);
  }catch(error){
    const reason=['not_configured','unauthorized','invalid_coordinates','busy','location_unavailable'].includes(error?.message)?error.message:'unexpected';
    report('failed',{status:locationErrorStatus(error),reason});
    return res.status(locationErrorStatus(error)).json({error:'Location unavailable'});
  }
}

