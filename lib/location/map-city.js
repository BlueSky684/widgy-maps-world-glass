import {waitUntil} from '@vercel/functions';
import {sharedLocation,cityCell} from './shared.js';

// A cold lookup pays up to 400ms of shared-cache read plus the provider's
// own 3500ms timeout, so the old 1500ms deadline made every first lookup in
// a new place TIMEOUT (the name only arrived on a later quarter, if the
// background warm-up survived). 4000ms covers cache+provider while staying
// inside the client's 4.5-5s budget with margin for the response itself.
export const MAP_CITY_DEADLINE_MS = 4000;

// City names enrich an already authenticated coordinate; they must not gate
// delivery of the map. Keep shared lookup/cache work alive after a deadline,
// without making the image wait for the provider or budget service.
export async function resolveMapCity(point, {
  lookup=sharedLocation, deadlineMs=MAP_CITY_DEADLINE_MS, defer=waitUntil
}={}) {
  const cell=cityCell(point);
  const work=Promise.resolve().then(()=>lookup(point)).then(result=>{
    const e=result?.entry;
    // Accept the caller's exact point (the resolver's echo) or its rounded
    // 4-decimal cache-cell point. Scripting sends 5 decimals; comparing the
    // cell entry only against the exact point rejected every resolved city
    // and left the map with coordinates only after a move to a new city.
    if (!e || !((e.latitude===point.latitude && e.longitude===point.longitude) ||
                (e.latitude===cell.latitude && e.longitude===cell.longitude)) ||
        typeof e.city!=='string' || !e.city.trim() ||
        /[\u0000-\u001f\u007f]/.test(e.city) || e.city.length>160 ||
        !['MEMORY','SHARED','LOOKUP','STALE'].includes(result.state))
      throw Error('invalid_city_result');
    return {city:e.city,state:result.state};
  }).catch(()=>({city:null,state:'UNAVAILABLE'}));
  // Local runners may not have a Vercel request context. Failure to register
  // background completion must never turn into an image failure.
  try {defer(work);} catch {}
  let timer;
  try {
    return await Promise.race([work,new Promise(resolve=>{
      timer=setTimeout(()=>resolve({city:null,state:'TIMEOUT'}),deadlineMs);
    })]);
  } finally {clearTimeout(timer);}
}
