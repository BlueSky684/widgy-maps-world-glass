import test from 'node:test';
import assert from 'node:assert/strict';
import {BridgeError} from '../lib/calendar-bridge/security.js';
import {calendarHandler} from './fixtures/calendar-handler.mjs';

function setup({fail=false}={}) {
  let time=Date.parse('2026-12-20T08:00:00Z'),calls=0;const reads=[];
  const tasks=[],remote=new Map();
  const handler=calendarHandler({
    now:()=>time,background:p=>tasks.push(p),
    remote:()=>({get:async k=>structuredClone(remote.get(k)),set:async(k,v)=>remote.set(k,structuredClone(v))}),
    unseal:async token=>{if(token==='bad')throw new BridgeError('unauthorized',401);
      return {zone:'Asia/Jerusalem',sources:[{provider:'google',id:'fixture',color:1}]};},
    readEvents:async(state,window)=>{calls++;reads.push(window);
      if(fail)throw new BridgeError('google_read_failed',502);
      return [
        {uid:'a',source:'fixture',color:1,title:'Future meeting',location:'',
         start:'2027-03-15T10:00:00+02:00',end:'2027-03-15T11:00:00+02:00',allDay:false},
        {uid:'b',source:'fixture',color:1,title:'All day thing',location:'',
         start:'2027-03-15',end:'2027-03-16',allDay:true}
      ];},
    renderDots:async()=>Buffer.from('png')});
  async function request(query,headers={}) {
    const res={headers:{},setHeader(k,v){this.headers[k.toLowerCase()]=v;},
      status(c){this.code=c;return this;},json(b){this.body=b;return this;},
      send(b){this.body=b;return this;},end(){this.ended=true;return this;}};
    await handler({method:'GET',headers,url:'/api/calendar-widget?token=test&view=day-v1&'+query},res);
    return res;
  }
  return {request,calls:()=>calls,reads,tasks,advance:ms=>{time+=ms;}};
}

test('day-v1 reads only the day range on miss, then cuts from annual cache',async()=>{
  const s=setup();
  const first=await s.request('date=2027-03-15');
  assert.equal(first.code,200);
  const body=JSON.parse(first.body);
  assert.equal(body.state,'current');assert.equal(body.total,2);assert.equal(body.empty,false);
  assert.equal(body.rows[0].time,'ALL DAY');assert.match(body.text,/FUTURE|Future/);
  assert.ok(first.body.length<4096);
  assert.ok(first.headers.etag);
  // Day-range read: window spans a single day, not a year.
  const span=s.reads.at(-1).end.diff(s.reads.at(-1).start,'days').days;
  assert.equal(Math.round(span),1);
  const callsAfterFirst=s.calls();
  const second=await s.request('date=2027-03-15');
  assert.equal(JSON.parse(second.body).total,2);
  // ETag revalidation
  const etag=JSON.parse(second.body)&&second.headers.etag;
  const cached=await s.request('date=2027-03-15',{'if-none-match':etag});
  assert.equal(cached.code,304);
  assert.ok(s.calls()<=callsAfterFirst+1);
});

test('day-v1 empty day is only reported on complete success',async()=>{
  const s=setup();
  const empty=JSON.parse((await s.request('date=2027-03-16')).body);
  assert.equal(empty.state,'current');assert.equal(empty.empty,true);assert.equal(empty.total,0);
  const failing=setup({fail:true});
  const unavailable=JSON.parse((await failing.request('date=2027-03-16')).body);
  assert.equal(unavailable.state,'unavailable');assert.equal(unavailable.empty,false);
  assert.equal(unavailable.total,-1);
});

test('day-v1 validates range and parameters',async()=>{
  const s=setup();
  assert.equal((await s.request('date=2025-01-01')).code,400);
  assert.equal((await s.request('date=2028-06-01')).code,400);
  assert.equal((await s.request('date=2027-02-30')).code,400);
  assert.equal((await s.request('date=2027-03-15&offset=1')).code,400);
  assert.equal((await s.request('date=2027-03-15&date=2027-03-16')).code,400);
  assert.equal((await s.request('')).code,400);
});

test('day-v1 rate limits per token hash',async()=>{
  const s=setup();let limited=0;
  for(let i=0;i<35;i++){
    const r=await s.request('date=2027-03-15');
    if(r.code===429)limited++;
  }
  assert.ok(limited>=5);
});
