import {createHash} from 'node:crypto';
import {coordinate} from './model.js';
import {getForecast} from './service.js';
import {getAQI} from './air-quality.js';
import {widgetData,homeWidgetData} from './widget-data.js';
import {nextSolarEvent} from './current-card.js';
import {homeClientMaxAge} from './home-cache.js';
import {createRenderCache} from './render-cache.js';

// Home JSON does not draw anything. Load native image code and artwork only
// when an uncached PNG is actually requested; module caching retains it after.
const renderPNG=async (...args)=>(await import('./render.js')).renderPNG(...args);

// One dynamic picture with all current/hourly/daily values, composed atomically.
// It is not a frozen mockup; weather requests refresh the underlying forecast.
async function resolveAir(air,remainingMs){
  if(!air?.refresh)return air;
  const hasValue=Number.isFinite(air.value);
  const fallback={...air,state:hasValue?air.state:'unavailable'};
  const refresh=Promise.resolve(air.refresh).catch(()=>fallback);
  // A cached value needs no provider wait. A first image has no automatic way
  // to repaint when waitUntil completes, so join the first fetch before PNG.
  if(hasValue)return Promise.race([refresh,Promise.resolve(air)]);
  let timer;
  try{return await Promise.race([refresh,new Promise(resolve=>{timer=setTimeout(()=>resolve(fallback),Math.max(0,remainingMs));})]);}
  finally{clearTimeout(timer);}
}
export function createWeatherHandler({forecast=getForecast,airQuality=getAQI,render=renderPNG,clock=Date.now,aqiWaitMs=4250,log=entry=>console.info(JSON.stringify(entry))}={}){
  const rendered=createRenderCache({clock});
  return async function handler(req,res){
    const started=performance.now();
    const elapsed=since=>Math.round((performance.now()-since)*10)/10;
    const trace={method:['GET','HEAD'].includes(req.method)?req.method:'OTHER'};
    // Operational timings only. Never include URLs, coordinates, values,
    // request headers, provider bodies or raw exceptions in diagnostics.
    const report=(phase,status,extra={})=>{try{log({event:'weather_response_v1',phase,status,elapsedMs:elapsed(started),...trace,...extra});}catch{}};
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cache-Control','private, no-store');
    res.setHeader('CDN-Cache-Control','no-store');
    res.setHeader('Vercel-CDN-Cache-Control','no-store');
    if(!['GET','HEAD'].includes(req.method)){res.setHeader('Allow','GET, HEAD');report('rejected',405);return res.status(405).end();}
    try{
      const url=new URL(req.url,'https://weather.invalid');
      const lat=coordinate(url.searchParams.get('lat'),90),lon=coordinate(url.searchParams.get('lon'),180);
      const revision=['2','3','4','5','6','7','8','9','10','11','12','13','14','15'].includes(url.searchParams.get('v'))?Number(url.searchParams.get('v')):1;
      const json=url.searchParams.get('format')==='json';
      const home=json&&url.searchParams.get('view')==='home-v1';
      const located=lat!==null&&lon!==null;
      trace.view=home?'home-v1':json?'json':'image';
      const airStarted=performance.now();
      const airPending=(located&&!home&&(revision>=4||json)?airQuality(lat,lon).catch(()=>null):Promise.resolve(null)).then(value=>{trace.airReadMs=elapsed(airStarted);return value;});
      const forecastStarted=performance.now();
      const result=located?await forecast(lat,lon):{data:null,state:'location',cache:'NO_LOCATION'};
      trace.forecastMs=elapsed(forecastStarted);
      trace.forecastCache=['HIT','MISS','STALE','UNAVAILABLE','NO_LOCATION'].includes(result.cache)?result.cache:'OTHER';
      trace.forecastTier=['memory','regional'].includes(result.tier)?result.tier:'other';
      const airWaitStarted=performance.now();
      const air=await resolveAir(await airPending,aqiWaitMs-(performance.now()-started));
      trace.airWaitMs=elapsed(airWaitStarted);
      trace.aqiState=home?'not-requested':['fresh','stale','unavailable','loading'].includes(air?.state)?air.state:'unavailable';
      const aqi=air?{value:air.value,at:air.at,zone:air.zone,state:air.state}:null;
      // Opt-in smaller raster: only w=1200 is honored, anything else keeps
      // the original 2270px width so existing widgets are unchanged.
      const width=url.searchParams.get('w')==='1200'?1200:2270;
      const options={revision,aqi,width,showFooter:url.searchParams.get('footer')!=='0',state:result.state,message:result.state==='location'?'Waiting for location':'Weather unavailable'};
      // Opt in per widget. Included in the render cache key below.
      if(url.searchParams.get('zero')==='plain')options.plainZero=true;
      if(revision>=14)options.solarEvent=nextSolarEvent(result.data,clock());
      res.setHeader('X-Weather-State',result.state);res.setHeader('X-Weather-Cache',result.cache);
      if(json){
        res.setHeader('Content-Type','application/json; charset=utf-8');
        res.setHeader('X-AQI-State',home?'not-requested':aqi?.state||'unavailable');
        res.setHeader('Server-Timing',`weather;dur=${(performance.now()-started).toFixed(1)}`);
        // All seven Home fields share one URL and the same bounded response.
        // Keep existing clients' no-store behavior unless explicitly enabled.
        if(home && url.searchParams.get('reuse')==='home-30s-v1') {
          const maxAge=homeClientMaxAge(result,clock());
          if(maxAge>0)res.setHeader('Cache-Control',`private, max-age=${maxAge}, must-revalidate`);
        }
        const body=home?homeWidgetData(result.data,{state:result.state}):widgetData(result.data,{aqi,state:result.state});
        const serialized=JSON.stringify(body);
        const etag='"wx-json-'+createHash('sha256').update(serialized).digest('hex')+'"';
        res.setHeader('ETag',etag);
        if(req.headers?.['if-none-match']===etag){report('prepared',304,{bodyBytes:0});return res.status(304).end();}
        report('prepared',200,{bodyBytes:req.method==='HEAD'?0:Buffer.byteLength(serialized)});
        return req.method==='HEAD'?res.status(200).end():res.status(200).json(body);
      }
      // With the footer hidden (the installed widget), timestamps and other
      // non-rendered fields must not force a re-render: hash only what the
      // SVG actually draws. Footer requests keep the full conservative key.
      const keyData=options.showFooter?[result.data,options]:[
        result.data?{current:result.data.current,
          hours:(result.data.hours||[]).map(h=>({label:h.label,temperature:h.temperature,rain:h.rain,icon:h.icon})),
          days:(result.data.days||[]).map(d=>({label:d.label,weatherLabel:d.weatherLabel,rain:d.rain,low:d.low,high:d.high,icon:d.icon}))}:null,
        {revision:options.revision,state:options.state,message:options.message,plainZero:!!options.plainZero,width:options.width,
         aqiValue:options.aqi?.value??null,
         solarEvent:options.solarEvent?{label:options.solarEvent.label,time:options.solarEvent.time}:null}];
      const key=createHash('sha256').update(JSON.stringify(keyData)).digest('hex');
      const renderStarted=performance.now();
      const imageResult=rendered.acquire(key,async()=>{
        const image=await render(result.data,options);
        return {image,etag:'"wx-r1-'+createHash('sha256').update(image).digest('hex')+'"'};
      });
      trace.renderCache=imageResult.state;
      const entry=await imageResult.value;
      trace.renderMs=elapsed(renderStarted);
      // Private device reuse, never CDN-cache a precise location URL.
      if(result.state==='fresh'&&(revision<4||Number.isFinite(aqi?.value))){
        const maxAge=options.solarEvent?Math.max(0,Math.min(300,Math.floor((options.solarEvent.at-clock())/1000))):300;
        res.setHeader('Cache-Control',`private, max-age=${maxAge}, must-revalidate`);
      }
      res.setHeader('Content-Type','image/png');res.setHeader('ETag',entry.etag);
      if(revision>=4){res.setHeader('X-AQI-State',aqi?.state||'unavailable');if(Number.isFinite(aqi?.value))res.setHeader('X-AQI-Value',String(aqi.value));}
      res.setHeader('X-Weather-State',result.state);res.setHeader('X-Weather-Cache',result.cache);
      res.setHeader('Server-Timing',`weather;dur=${(performance.now()-started).toFixed(1)}`);
      if(req.headers?.['if-none-match']===entry.etag){report('prepared',304,{bodyBytes:0});return res.status(304).end();}
      report('prepared',200,{bodyBytes:req.method==='HEAD'?0:entry.image.length});
      return req.method==='HEAD'?res.status(200).end():res.status(200).send(entry.image);
    }catch{
      // Never log coordinates, complete URLs, or provider response bodies.
      report('failed',502);console.error('weather_panel_failed');return res.status(502).json({error:'weather_unavailable'});
    }
  };
}
export default createWeatherHandler();
