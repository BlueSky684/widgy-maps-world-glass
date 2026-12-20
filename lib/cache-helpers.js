import {createHash} from 'node:crypto';

// Bound a cache/provider-adjacent promise without cancelling the underlying
// work. A slow optional cache must never consume the response budget.
export function bounded(work,ms){
  let timer;
  return Promise.race([Promise.resolve().then(work),new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(Object.assign(Error('cache_timeout'),{code:'cache_timeout'})),ms);
  })]).finally(()=>clearTimeout(timer));
}

// Short in-process negative cache: remember a provider failure briefly so a
// dead provider is not retried (and city budget not burned) on every request.
// Per-instance only; it complements, never replaces, shared caches.
export function createNegativeCache({ttlMs=45000,now=Date.now,max=128}={}){
  const failures=new Map();
  return {
    active(key){
      const until=failures.get(key);
      if(until===undefined)return false;
      if(until<=now()){failures.delete(key);return false;}
      return true;
    },
    mark(key){
      failures.delete(key);failures.set(key,now()+ttlMs);
      while(failures.size>max)failures.delete(failures.keys().next().value);
    },
    clear(key){failures.delete(key);},
    get size(){return failures.size;}
  };
}

export function strongETag(data){
  return '"'+createHash('sha256').update(data).digest('hex').slice(0,32)+'"';
}
export function etagMatches(header,etag){
  if(!header||!etag)return false;
  return String(header).split(',').some(part=>{
    const value=part.trim().replace(/^W\//,'');
    return value==='*'||value===etag;
  });
}
