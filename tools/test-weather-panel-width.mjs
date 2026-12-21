import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {renderSVG,renderPNG} from '../lib/weather/render.js';
import {createWeatherHandler} from '../lib/weather/handler.js';

const at=Date.parse('2026-10-16T20:00:00Z');
const data={at,zone:'UTC',current:{temperature:20,feels:20,wind:10,humidity:90,uv:0,icon:'night_cloud',label:'Partly Cloudy'},
  hours:Array.from({length:6},(_,i)=>({label:String(i).padStart(2,'0')+':00',temperature:20,rain:0,icon:'moon'})),
  days:Array.from({length:5},(_,i)=>({label:i?'SAT':'TODAY',high:30,low:20,rain:0,icon:'cloud',weatherLabel:'Cloudy'}))};
const options={revision:15,aqi:{value:50,at,zone:'UTC',state:'fresh'},
  solarEvent:{label:'Sunrise',time:'06:00',at:at+36000000},showFooter:false};

test('default raster stays 2270x1608; width 1200 renders 1200x850, same viewBox',async()=>{
  assert.match(renderSVG(data,options),/width="2270" height="1608" viewBox="0 240 1135 804"/);
  assert.match(renderSVG(data,{...options,width:1200}),/width="1200" height="850" viewBox="0 240 1135 804"/);
  // Any other width falls back to the original size.
  assert.match(renderSVG(data,{...options,width:800}),/width="2270" height="1608"/);
  const big=await sharp(await renderPNG(data,options)).metadata();
  assert.deepEqual([big.width,big.height],[2270,1608]);
  const small=await sharp(await renderPNG(data,{...options,width:1200})).metadata();
  assert.deepEqual([small.width,small.height],[1200,850]);
});
function response(){return {code:200,headers:{},status(v){this.code=v;return this;},setHeader(k,v){this.headers[k]=v;},end(){return this;},send(v){this.body=v;return this;},json(v){this.body=v;return this;}};}
test('only w=1200 opts in, and widths never share a cached image or ETag',async()=>{
  const widths=[];
  const handler=createWeatherHandler({clock:()=>at,forecast:async()=>({data,state:'fresh',cache:'HIT'}),
    airQuality:async()=>options.aqi,
    render:async(d,o)=>{widths.push(o.width);return Buffer.from(renderSVG(d,o));}});
  const req={method:'GET',url:'/api/weather-panel?lat=0&lon=0&v=15&footer=0',headers:{}};
  const old=await handler(req,response());
  const small=await handler({...req,url:req.url+'&w=1200',headers:{'if-none-match':old.headers.ETag}},response());
  assert.equal(old.code,200);assert.equal(small.code,200);
  assert.match(String(old.body),/width="2270"/);assert.match(String(small.body),/width="1200"/);
  assert.notEqual(old.headers.ETag,small.headers.ETag);
  // Unsupported widths keep the default and reuse its cache entry.
  const other=await handler({...req,url:req.url+'&w=800'},response());
  assert(other.body.equals(old.body));
  const warm=await handler({...req,url:req.url+'&w=1200',headers:{'if-none-match':small.headers.ETag}},response());
  assert.equal(warm.code,304);
  assert.deepEqual(widths,[2270,1200]);
});
