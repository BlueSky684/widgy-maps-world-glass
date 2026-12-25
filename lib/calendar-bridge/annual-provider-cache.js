import {createHash} from 'node:crypto';
import {getCache,waitUntil} from '@vercel/functions';

const RETAIN_MS=900000,BACKOFF_MS=15000,MAX_MEMORY=50,MAX_PENDING=16;
// Freshness tradeoff: 180s (env CALENDAR_FRESH_SECONDS, clamped 30..900)
// instead of 60s. A widget refresh inside the window reuses the validated
// snapshot instead of paying a full annual provider read per source; the
// cost is that a calendar edit can take up to ~3 minutes to appear. Stale
// data is still retained for stale-on-error and never relabelled fresh.
export function calendarFreshMs(env=process.env){
  const seconds=Number(env.CALENDAR_FRESH_SECONDS);
  return Number.isFinite(seconds)&&seconds>0?Math.min(900,Math.max(30,seconds))*1000:180000;
}
const digest=events=>createHash('sha256').update(JSON.stringify(events)).digest('hex');
const bounded=(work,ms)=>{
  let timer;
  return Promise.race([Promise.resolve().then(work),new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(Error('cache_timeout')),ms);
  })]).finally(()=>clearTimeout(timer));
};

// Private annual snapshots: fresh for calendarFreshMs() (default 3 minutes),
// reusable for at most 15 minutes (24h for the resilient source cache).
// Month requests can refresh in the background. TODAY can request a blocking
// refresh. A failed read never replaces a complete snapshot with partial/empty
// data. A successful empty result, including deletions, DOES replace old events.
export function createAnnualProviderCache({
  remote=()=>getCache({namespace:'home-glass-calendar-annual-v2'}),
  now=Date.now,background=waitUntil,ioMs=120,
  freshMs=calendarFreshMs(),retainMs=RETAIN_MS,maxMemory=MAX_MEMORY,maxPending=MAX_PENDING
}={}) {
  const memory=new Map(),pending=new Map(),loading=new Map(),failures=new Map();
  const retained=e=>e && e.startedAt<=now() && e.retainUntil>now();
  const fresh=e=>retained(e) && e.until>now();
  function prune() {
    for(const [k,e] of memory)if(!retained(e))memory.delete(k);
    for(const [k,e] of failures)if(e.at>now() || e.retryAt<=now())failures.delete(k);
  }
  function remember(key,entry) {
    const previous=memory.get(key);
    if(previous && previous.startedAt>=entry.startedAt)return previous;
    memory.delete(key);memory.set(key,entry);
    while(memory.size>maxMemory)memory.delete(memory.keys().next().value);
    return entry;
  }
  function makeEntry(events,startedAt,revision,previous,until=startedAt+freshMs) {
    const same=previous?.revision===revision;
    // Preserve expensive PNGs and the day index only for byte-identical event
    // content. The new freshness metadata is separate from in-flight readers.
    const entry={...(same?previous:{}),events:same?previous.events:events,
      revision,startedAt,until,retainUntil:startedAt+retainMs};
    entry.pending=Promise.resolve(entry.events);
    return entry;
  }
  function validRecord(r) {
    return r?.version===2 && Number.isFinite(r.startedAt) && r.startedAt<=now() &&
      [freshMs,60000,180000].includes(r.until-r.startedAt) &&
      r.retainUntil===r.startedAt+retainMs &&
      r.retainUntil>now() && Array.isArray(r.events) && r.revision===digest(r.events);
  }
  function defer(work) {
    const safe=work.catch(()=>{});
    try{background(safe);}catch{}
  }
  async function prepare(entry,prepareSnapshot) {
    if(prepareSnapshot && !entry.prepared) {
      await prepareSnapshot(entry);
      entry.prepared=true;
    }
    return entry;
  }
  async function loadRemote(key,prepareSnapshot,deferStale=false) {
    if(loading.has(key))return loading.get(key);
    if(loading.size>=maxPending)return {};
    const task=(async()=>{
      let store;
      try {
        store=remote();const r=await bounded(()=>store.get(key),ioMs);
        if(validRecord(r)) {
          const candidate=makeEntry(r.events,r.startedAt,r.revision,memory.get(key),r.until);
          // TODAY will fetch a fresh snapshot anyway. Keep this unvalidated
          // fallback private to the load result until provider I/O has begun.
          if(deferStale && !fresh(candidate))return {store,staleCandidate:candidate};
          remember(key,await prepare(candidate,prepareSnapshot));
        }
      }catch{}
      return {store};
    })();
    loading.set(key,task);
    try{return await task;}finally{if(loading.get(key)===task)loading.delete(key);}
  }
  function refresh(key,fetchEvents,loaded,prepareSnapshot) {
    if(pending.has(key))return pending.get(key);
    if(pending.size>=maxPending)return Promise.reject(Error('calendar_busy'));
    const task=(async()=>{
      const {store,staleCandidate}=loaded || await loadRemote(key,prepareSnapshot);
      let previous=memory.get(key);
      if(fresh(previous))return {entry:previous,state:'SHARED'};
      const startedAt=now(),eventsWork=Promise.resolve().then(fetchEvents);
      // Attach rejection handling before fallback preparation can yield. The
      // original promise is still awaited below so provider errors propagate.
      eventsWork.catch(()=>{});
      await Promise.resolve(); // start provider requests before CPU preparation
      if(staleCandidate) {
        try {remember(key,await prepare(staleCandidate,prepareSnapshot));} catch {}
      }
      const events=await eventsWork;
      if(!Array.isArray(events))throw Error('invalid_calendar_snapshot');
      previous=memory.get(key);
      const revision=digest(events),candidate=makeEntry(events,startedAt,revision,previous);
      await prepare(candidate,prepareSnapshot);
      const entry=remember(key,candidate);
      failures.delete(key);
      const ttl=Math.floor((entry.retainUntil-now())/1000);
      if(entry===candidate && store && ttl>0)defer(bounded(()=>store.set(key,{
        version:2,startedAt:entry.startedAt,until:entry.until,retainUntil:entry.retainUntil,
        revision:entry.revision,events:entry.events
      },{ttl,name:'calendar-annual'}),ioMs));
      return {entry,state:previous?'REFRESH':'MISS'};
    })().catch(error=>{
      if(failures.size>=maxMemory)failures.delete(failures.keys().next().value);
      failures.set(key,{error,at:now(),retryAt:now()+BACKOFF_MS});
      throw error;
    }).finally(()=>{if(pending.get(key)===task)pending.delete(key);});
    pending.set(key,task);
    return task;
  }
  return async function read(key,fetchEvents,{requireFresh=false,canServeStale=()=>true,prepareSnapshot,peekOnly=false,budgetMs=0}={}) {
    prune();let loaded;
    if(!memory.has(key))loaded=await loadRemote(key,prepareSnapshot,requireFresh);
    // A month request sharing TODAY's cold load must retain its existing
    // stale-while-refresh behavior. Backoff may also need a validated fallback.
    if(loaded?.staleCandidate && (!requireFresh || failures.has(key))) {
      try {remember(key,await prepare(loaded.staleCandidate,prepareSnapshot));} catch {}
    }
    let entry=memory.get(key);
    if(fresh(entry))return {entry,state:loaded?'SHARED':'REUSE'};
    if(peekOnly){
      // Cache-only read for day-v1: never force a provider refresh. A
      // retained (possibly stale) complete snapshot is returned as-is;
      // anything else is a miss the caller may fill with a day-range read.
      if(retained(entry))return {entry,state:'PEEK-STALE'};
      throw Object.assign(Error('cache_miss'),{code:'cache_miss'});
    }
    const failure=failures.get(key);
    if(failure) {
      if(retained(entry) && canServeStale(failure.error))return {entry,state:'STALE-ERROR'};
      throw failure.error;
    }
    const work=refresh(key,fetchEvents,loaded,prepareSnapshot);
    if(retained(entry) && !requireFresh) {
      defer(work);return {entry,state:'STALE'};
    }
    try{
      if(!(budgetMs>0))return await work;
      // Overall budget: a slow provider must not hold the response. The
      // refresh continues in the background and warms the cache; a retained
      // snapshot is served explicitly stale, otherwise the caller fails fast.
      let timer;
      try{
        return await Promise.race([work,new Promise((_,reject)=>{
          timer=setTimeout(()=>reject(Object.assign(Error('calendar_budget_timeout'),
            {code:'calendar_budget_timeout'})),budgetMs);
        })]);
      }catch(error){
        if(error?.code==='calendar_budget_timeout'){
          defer(work);
          entry=memory.get(key);
          if(retained(entry) && canServeStale(error))return {entry,state:'STALE-TIMEOUT'};
        }
        throw error;
      }finally{clearTimeout(timer);}
    }
    catch(error) {
      entry=memory.get(key);
      if(retained(entry) && canServeStale(error))return {entry,state:'STALE-ERROR'};
      throw error;
    }
  };
}
export const cachedAnnualEvents=createAnnualProviderCache();

