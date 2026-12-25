import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveMapCity,MAP_CITY_DEADLINE_MS} from '../lib/location/map-city.js';
import {createSharedLocation} from '../lib/location/shared.js';

// Regression 2026-12-20 (Ashdod -> Ashkelon): Scripting sends 5 decimals,
// the shared resolver caches by a rounded 4-decimal cell, and resolveMapCity
// compared the cell entry only against the exact point. The provider answer
// was discarded every quarter and the map showed coordinates only.
const ashkelon={latitude:31.66883,longitude:34.57428};

test('map city accepts the rounded cache-cell entry for a 5-decimal point',async()=>{
  const lookup=async()=>({state:'SHARED',entry:{latitude:31.6688,longitude:34.5743,
    city:'Ashkelon',countryName:'Israel',observedAt:Date.now()}});
  assert.deepEqual(await resolveMapCity(ashkelon,{lookup,defer:()=>{}}),
    {city:'Ashkelon',state:'SHARED'});
});

test('map city still rejects a different place and unknown states',async()=>{
  const wrong=async()=>({state:'LOOKUP',entry:{latitude:31.8044,longitude:34.6553,
    city:'Ashdod',countryName:'Israel',observedAt:Date.now()}});
  assert.deepEqual(await resolveMapCity(ashkelon,{lookup:wrong,defer:()=>{}}),
    {city:null,state:'UNAVAILABLE'});
  const unknown=async()=>({state:'GUESS',entry:{...ashkelon,city:'Ashkelon'}});
  assert.deepEqual(await resolveMapCity(ashkelon,{lookup:unknown,defer:()=>{}}),
    {city:null,state:'UNAVAILABLE'});
});

test('end to end: a provider answer for the cell reaches the map after a move',async()=>{
  let calls=0;
  const resolve=createSharedLocation({
    cache:()=>({get:async()=>null,set:async()=>{}}),
    env:()=>({BIGDATACLOUD_API_KEY:'k',HOME_GLASS_LOCATION_ACCESS_TOKEN:'t'.repeat(32)}),
    reserve:async()=>{},defer:()=>{},
    fetcher:async url=>{calls++;const u=new URL(url);return {ok:true,json:async()=>({
      latitude:Number(u.searchParams.get('latitude')),
      longitude:Number(u.searchParams.get('longitude')),
      city:'Ashqelon',countryName:'Israel'})};}});
  assert.deepEqual(await resolveMapCity(ashkelon,{lookup:resolve,defer:()=>{}}),
    {city:'Ashkelon',state:'LOOKUP'});
  // Same quarter retry / next quarter: memory hit, no new provider call.
  assert.deepEqual(await resolveMapCity(ashkelon,{lookup:resolve,defer:()=>{}}),
    {city:'Ashkelon',state:'MEMORY'});
  assert.equal(calls,1);
});

test('a slow lookup times out for the image but keeps warming the cache',async()=>{
  let release;
  const lookup=()=>new Promise(r=>{release=()=>r({state:'LOOKUP',
    entry:{...ashkelon,city:'Ashkelon',countryName:'Israel',observedAt:Date.now()}});});
  const deferred=[];
  const result=await resolveMapCity(ashkelon,{lookup,deadlineMs:5,defer:p=>deferred.push(p)});
  assert.deepEqual(result,{city:null,state:'TIMEOUT'});
  release();
  assert.deepEqual(await deferred[0],{city:'Ashkelon',state:'LOOKUP'});
});

// Regression 2026-12-25: Vercel carries only WIDGY_* env names; the resolver
// required HOME_GLASS_LOCATION_ACCESS_TOKEN with no fallback, so every city
// lookup threw not_configured and the map lost its city name (worst after a
// move to a fresh data folder with no local city cache).
test('resolver works with only the legacy WIDGY token configured',async()=>{
  const resolve=createSharedLocation({
    cache:()=>({get:async()=>null,set:async()=>{}}),
    env:()=>({BIGDATACLOUD_API_KEY:'k',WIDGY_LOCATION_ACCESS_TOKEN:'t'.repeat(32)}),
    reserve:async()=>{},defer:()=>{},
    fetcher:async url=>{const u=new URL(url);return {ok:true,json:async()=>({
      latitude:Number(u.searchParams.get('latitude')),
      longitude:Number(u.searchParams.get('longitude')),
      city:'Ashdod',countryName:'Israel'})};}});
  assert.deepEqual(await resolveMapCity(ashkelon,{lookup:resolve,defer:()=>{}}),
    {city:'Ashdod',state:'LOOKUP'});
});

test('map-city deadline covers a cold provider lookup within the client budget',()=>{
  // 400ms shared-cache read + 3500ms provider timeout must fit, and the
  // client's tightest budget is 4500ms.
  assert.ok(MAP_CITY_DEADLINE_MS>=3900 && MAP_CITY_DEADLINE_MS<4500,
    `deadline ${MAP_CITY_DEADLINE_MS}ms`);
});
