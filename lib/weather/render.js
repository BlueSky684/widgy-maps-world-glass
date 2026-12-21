import {readFileSync} from 'node:fs';
import sharp from 'sharp';
import {uvLevel,number} from './model.js';
import {aqiColor} from './aqi-scale.js';
import {nextSolarEvent,uvPresentation} from './current-card.js';
import {plainZeroPaths} from './plain-zero.js';
const fonts=JSON.parse(readFileSync(new URL('../../assets/weather-premium/glyphs.json',import.meta.url)));
const art=JSON.parse(readFileSync(new URL('../../assets/weather-premium/icons.json',import.meta.url)));
const inkBounds=JSON.parse(readFileSync(new URL('../../assets/weather-premium/text-ink-bounds.json',import.meta.url)));
const WHITE='#f4f7fa',MUTED='#aeb7c6',LIME='#c5ff0a',DIM='#788997';
const escape=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
export function outlinedText(value,x,y,cap=24,color=WHITE,weight='Regular',anchor='start',maxWidth=Infinity){
  const f=fonts[weight],s=String(value).slice(0,100),glyphs=[...s].map(c=>f.glyphs[c]?c:'—');
  const width=glyphs.reduce((v,c,i)=>v+f.glyphs[c].advance+(i?f.kern[glyphs[i-1]+c]||0:0),0);
  const scale=Math.min(cap/f.cap,maxWidth/Math.max(1,width));
  let at=x-(anchor==='middle'?width*scale/2:anchor==='end'?width*scale:0);
  let path='';for(let i=0;i<glyphs.length;i++){
    const c=glyphs[i];at+=(i?f.kern[glyphs[i-1]+c]||0:0)*scale;
    path+=`<path d="${f.glyphs[c].path}" transform="translate(${at} ${y}) scale(${scale} ${-scale})"/>`;at+=f.glyphs[c].advance*scale;
  }
  return `<g fill="${color}" aria-label="${escape(s)}"><title>${escape(s)}</title>${path}</g>`;
}
function icon(kind,x,y,size){return kind&&art.icons[kind]?`<g transform="translate(${x-size/2} ${y-size/2}) scale(${size/100})">${art.icons[kind]}</g>`:outlinedText('—',x,y+10,22,DIM,'Regular','middle');}
// Visible bounds of the approved 100-unit artwork, not the empty SVG canvas.
// Translate only: preserve every approved icon path, proportion and color.
const heroCenters={sun:[50,50],partly:[49,50.25],cloud:[50.25,50],light_rain:[50.25,44.5],heavy_rain:[50.25,44.5],storm:[50.25,50.75],snow:[50.25,50.5],fog:[50,44.25],wind:[49.5,51.5],moon:[50.5,50.25],night_cloud:[44.25,52.25]};
function heroIcon(kind,x,y,size){const [cx,cy]=heroCenters[kind]||[50,50];return icon(kind,x+(50-cx)*size/100,y+(50-cy)*size/100,size);}
const iconHeights={sun:88,partly:68.5,cloud:53,light_rain:68,heavy_rain:68,storm:80.5,snow:80,fog:67.5,wind:69,moon:60.5,night_cloud:64.5};
// Daily-only optical corrections for the approved artwork. [scale, dx, dy]:
// offsets are in rendered SVG units, relative to the visible-bounds center.
// Balance filled bodies against sparse rays/precipitation; never stretch paths.
// Reviewed all 11 assets; the current daily model uses the eight daytime kinds.
const dailyOptics={
  sun:[1.10,0,0],partly:[1.10,2.4,-1.2],cloud:[.85,.2,-.6],
  light_rain:[1.06,.2,1.2],heavy_rain:[1.06,.2,1.1],
  storm:[1.22,0,.4],snow:[1.10,.1,1.2],fog:[1,.1,.5],
  wind:[1.10,-1.5,.4],moon:[1.05,5.3,-1.2],night_cloud:[1.05,1.2,-1.2]
};
function dailyIcon(kind,x,y,revision){
  if(revision<15)return heroIcon(kind,x,y,Math.min(56,40/(iconHeights[kind]||100)*100));
  const [scale,dx,dy]=dailyOptics[kind]||[1,0,0];
  // Base envelope 46 x 32, then optical sizing. The storm needs more visual
  // weight because lightning extends below its smaller, darker cloud body.
  // Its 39.04-unit height plus offset still fits inside the 42-unit row.
  const size=Math.min(46/(iconWidths[kind]||100),32/(iconHeights[kind]||100))*100*scale;
  return heroIcon(kind,x+dx,y+dy,size);
}
function textWidth(value,cap,weight='Regular',maxWidth=Infinity){const f=fonts[weight],chars=[...value].map(c=>f.glyphs[c]?c:'—');return Math.min(maxWidth,chars.reduce((w,c,i)=>w+f.glyphs[c].advance+(i?f.kern[chars[i-1]+c]||0:0),0)*cap/f.cap);}
const fmt=(v,suffix='')=>number(v)===null?'—':Math.round(v)+suffix;
// Align the visible glyphs, not the font baseline, with the fixed droplet
// artwork in the background. Its path spans y=-9..10 at size/18 scale.
export function precipitationBaseline(label,dropY,dropSize,cap){
  const chars=[...String(label)].map(c=>fonts.Regular.glyphs[c]?c:'—');
  const bounds=chars.map(c=>inkBounds.Regular[c]);
  const bottom=Math.min(...bounds.map(b=>b[1]));
  const top=Math.max(...bounds.map(b=>b[3]));
  return dropY+dropSize/36+(bottom+top)*cap/fonts.Regular.cap/2;
}
// Visible widths of the approved artwork, at its 100-unit source size.
const iconWidths={sun:88,partly:87.75,cloud:80.25,light_rain:75.25,heavy_rain:75.25,storm:75.25,snow:75.25,fog:79,wind:82.5,moon:57.75,night_cloud:78.25};
// Current-condition icons share a visible center and a 144 x 121 envelope.
// Keep the approved moon size; never stretch the artwork.
export function currentIconLayout(kind){
  const size=Math.min(180,144/(iconWidths[kind]||100)*100,121/(iconHeights[kind]||100)*100);
  return {x:173,y:347,size};
}
function textInk(value,cap,weight='Regular',maxWidth=Infinity){
  const f=fonts[weight],chars=[...String(value).slice(0,100)].map(c=>f.glyphs[c]?c:'—');
  let advance=0,left=Infinity,right=-Infinity;
  for(let i=0;i<chars.length;i++){
    const c=chars[i];advance+=i?f.kern[chars[i-1]+c]||0:0;
    const b=inkBounds[weight][c];if(b){left=Math.min(left,advance+b[0]);right=Math.max(right,advance+b[2]);}
    advance+=f.glyphs[c].advance;
  }
  const scale=Math.min(cap/f.cap,maxWidth/Math.max(1,advance));
  if(!Number.isFinite(left))left=right=0;
  return {left:left*scale,width:(right-left)*scale,advance:advance*scale};
}
export function currentConditionLayout(current={},message='Weather unavailable'){
  const size=currentIconLayout(current.icon).size;
  const iconWidth=art.icons[current.icon]?(iconWidths[current.icon]*size/100):textInk('—',22).width;
  const temperature=fmt(current.temperature),unit=textInk('°C',25),gap=24;
  const available=360-56-iconWidth-gap;
  const numberMaxWidth=Math.min(132,available-unit.width-8);
  const temp=textInk(temperature,82,'Bold',numberMaxWidth);
  const label=current.label||message,caption=textInk(label,25,'Regular',available);
  const stackWidth=Math.max(temp.width+8+unit.width,caption.width);
  const width=iconWidth+gap+stackWidth,left=24+(360-width)/2;
  const textLeft=left+iconWidth+gap;
  return {left,right:left+width,width,size,iconWidth,iconX:left+iconWidth/2,iconY:356,
    temperature,tempX:textLeft-temp.left,unitX:textLeft+temp.width+8-unit.left,
    numberMaxWidth,label,captionX:textLeft-caption.left,captionMaxWidth:available};
}
function currentCard(data,{aqi,message,solarEvent,revision}){
  const c=data?.current||{},today=data?.days?.[0]||{},layout=currentConditionLayout(c,message),uv=uvPresentation(c.uv);
  const p=[`<g id="current-card-r${revision>=15?15:14}">`];
  const text=(...args)=>p.push(outlinedText(...args));
  const line=(x,y,x2,y2)=>p.push(`<path d="M${x} ${y}L${x2} ${y2}" fill="none" stroke="#31444f" stroke-width="1"/>`);
  line(384,279,384,461);
  p.push(`<g id="current-condition-pair" data-left="${layout.left}" data-right="${layout.right}">`);
  // Keep the approved centers and text positions; shrink only the main cloud.
  p.push(heroIcon(c.icon,layout.iconX,layout.iconY,layout.size*(revision>=15&&c.icon==='cloud'?.9:1)));
  text(layout.temperature,layout.tempX,386,82,WHITE,'Bold','start',layout.numberMaxWidth);
  text('°C',layout.unitX,336,25,MUTED);
  text(layout.label,layout.captionX,430,25,MUTED,'Regular','start',layout.captionMaxWidth);
  p.push('</g>');
  const xs=[492.75,662.25,831.75,1001.25];
  const labels=[['Feels Like','High / Low','Wind','Rain Today'],['Humidity','AQI','UV Index',solarEvent?.label||'Sunrise / Sunset']];
  const values=[[fmt(c.feels,'°'),`${fmt(today.high,'°')} / ${fmt(today.low,'°')}`,fmt(c.wind),fmt(today.rain,'%')],
    [fmt(c.humidity,'%'),fmt(aqi?.value),fmt(uv.index),solarEvent?.time||'—']];
  for(let row=0;row<2;row++)for(let col=0;col<4;col++){
    const x=xs[col],baseline=row?445:350,value=values[row][col];
    text(labels[row][col],x,row?408:313,22,MUTED,'Regular','middle',149);
    const qualifier=col===2&&value!=='—'?(row?uv.label:'km/h'):'';
    const color=row&&col===1?aqiColor(aqi?.value):row&&col===2?uv.color:WHITE;
    if(qualifier){
      const a=textInk(value,30,'Bold'),b=textInk(qualifier,20),width=a.width+7+b.width;
      const left=x-width/2;
      text(value,left-a.left,baseline,30,color,'Bold');
      text(qualifier,left+a.width+7-b.left,baseline,20,MUTED);
    }else text(value,x,baseline,30,color,'Bold','middle',145);
    if(col<3)line(408+169.5*(col+1),row?391:285,408+169.5*(col+1),row?460:356);
  }
  line(408,374,1086,374);
  if(revision<15)text(number(c.wind)===null?'—':c.direction||'—',831.75,370,15,DIM,'Regular','middle',145);
  p.push(`<g id="uv-segments" data-value="${uv.index??'unknown'}">`);
  if(revision>=15){
    // Fill categories cumulatively through the current risk level.
    // Higher categories and unavailable readings stay neutral gray.
    for(let i=0;i<5;i++)p.push(`<rect x="${778.75+i*22}" y="460" width="18" height="4" rx="1.3" fill="${uv.activeBand!==null&&i<=uv.activeBand?uv.bands[i]:'#304048'}"/>`);
  }else for(let i=0;i<11;i++)p.push(`<rect x="${778.25+i*10}" y="460" width="7" height="4" rx="1.3" fill="${uv.segments[i]}"/>`);
  p.push('</g></g>');return p.join('');
}
// Horizontal ink bounds from the approved Phenomena Bold glyph outlines.
// Advance width includes side bearings, so it cannot center visible ink alone.
const temperatureBounds={'0':[45,367],'1':[13,186],'2':[30,348],'3':[33,353],'4':[17,388],'5':[40,362],'6':[45,367],'7':[13,313],'8':[42,374],'9':[41,363],'-':[15,265],'—':[17,501],'°':[19,277]};
function hourlyPair(kind,value,cx,revision){
  const label=fmt(value,'°'),first=label[0],last=label.at(-1),font=fonts.Bold;
  const left=temperatureBounds[first][0]/font.cap;
  const right=(font.glyphs[last].advance-temperatureBounds[last][1])/font.cap;
  const inkPerCap=textWidth(label,1,'Bold')-left-right;
  const iconWidth=kind?iconWidths[kind]*.7:14,gap=revision>=9?16:10;
  // The selected tile is 144 units wide: retain at least 10 on either side.
  const cap=Math.min(35,(124-iconWidth-gap)/inkPerCap);
  const width=iconWidth+gap+inkPerCap*cap,start=cx-width/2;
  // R10 option B shrinks only the standalone hourly sun; preserve text and centers.
  return heroIcon(kind,start+iconWidth/2,648,revision>=10&&kind==='sun'?63:70)+outlinedText(label,start+iconWidth+gap-left*cap,662,cap,WHITE,'Bold');
}
export function renderSVG(data,{state='fresh',message='Weather unavailable',revision=1,aqi=null,solarEvent=undefined,showFooter=true,now=Date.now(),plainZero=false,width=2270}={}){
  // Opt-in 1200px raster (1200x850): still above the ~1092px @3x display
  // width, so the device decodes ~72% fewer pixels with no sharpness loss.
  // Any other width keeps the original 2270x1608. viewBox is unchanged.
  const rasterWidth=width===1200?1200:2270;
  const rasterHeight=Math.round(rasterWidth*1608/2270);
  const p=[`<svg xmlns="http://www.w3.org/2000/svg" width="${rasterWidth}" height="${rasterHeight}" viewBox="0 240 1135 804">`,art.definitions,'<defs><linearGradient id="range" x2="1" y2="0"><stop stop-color="#638f74"/><stop offset=".55" stop-color="#a4ce51"/><stop offset="1" stop-color="#c5ff0a"/></linearGradient></defs>'];
  const text=(...args)=>p.push(outlinedText(...args));
  const rect=(x,y,w,h,fill)=>p.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${h/2}" fill="${fill}"/>`);
  const c=data?.current||{},days=data?.days||[],hours=data?.hours||[];
  if(revision>=14){
    p.push(currentCard(data,{aqi,message,revision,solarEvent:solarEvent===undefined?nextSolarEvent(data,now):solarEvent}));
  }else if(revision>=3){
    // One compact current-condition group, with a proportional unit attached
    // to the actual number width (including negative/missing temperatures).
    if(revision>=6){
      // Two columns: icon beside a temperature/description stack. Both columns
      // share the card's visual center; the caption belongs to the number.
      const heroY=revision>=9&&c.icon==='cloud'?359:371;
      const raise=(revision>=10&&['cloud','partly'].includes(c.icon))||(revision>=11&&c.icon==='sun')?12:0;
      const standaloneSun=revision>=11&&c.icon==='sun';
      const standaloneMoon=revision>=12&&c.icon==='moon';
      if(revision>=13){
        const layout=currentIconLayout(c.icon);
        p.push(heroIcon(c.icon,layout.x,layout.y,layout.size));
      }else p.push(heroIcon(c.icon,standaloneSun||standaloneMoon?173:165,heroY-raise-(standaloneMoon?12:0),standaloneSun?138:180));
      const temperature=fmt(c.temperature),width=textWidth(temperature,82,'Bold',132),unitWidth=textWidth('°C',25);
      const start=340-(width+8+unitWidth)/2;
      text(temperature,start,386,82,WHITE,'Bold','start',132);
      text('°C',start+width+8,336,25,MUTED);
      // R7 aligns the caption's left edge with the actual temperature start.
      text(data?c.label:message,revision>=7?start:340,430,25,MUTED,'Regular',revision>=7?'start':'middle',revision>=7?465-start:190);
    }else{
    p.push(icon(c.icon,177,349,180));
    const temperature=fmt(c.temperature),font=fonts.Bold;
    const glyphs=[...temperature].map(v=>font.glyphs[v]?v:'—');
    const units=glyphs.reduce((v,ch,i)=>v+font.glyphs[ch].advance+(i?font.kern[glyphs[i-1]+ch]||0:0),0);
    const width=Math.min(132,units*82/font.cap);
    text(temperature,282,384,82,WHITE,'Bold','start',132);
    text('°C',282+width+8,334,25,MUTED);
    text(data?c.label:message,254,444,26,MUTED,'Regular','middle',410);
    }
    const topValues=revision>=4?[[fmt(c.feels,'°'),611],[`${fmt(days[0]?.high,'°')} / ${fmt(days[0]?.low,'°')}`,804],[fmt(aqi?.value),994]]:[[fmt(c.feels,'°'),611],[fmt(days[0]?.high,'°'),804],[fmt(days[0]?.low,'°'),994]];
    for(const [value,x] of topValues)text(value,x,350,32,revision>=4&&x===994?aqiColor(aqi?.value):WHITE,'Bold','middle',166);
    text(fmt(c.humidity,'%'),611,445,30,WHITE,'Bold','middle',158);
    text(fmt(c.wind,' km/h'),804,445,30,WHITE,'Regular','middle',166);
    text([fmt(c.uv),uvLevel(c.uv)].filter(Boolean).join(' '),994,445,27,WHITE,'Regular','middle',166);
    for(let i=0;i<7;i++)rect(940+i*16,460,12,3,number(c.uv)!==null&&i<Math.min(7,Math.ceil(c.uv/11*7))?LIME:'#304048');
  }else{
  p.push(icon(c.icon,131,357,141));
  text(fmt(c.temperature),247,403,110,WHITE,'Bold','start',151);
  text(data?c.label:message,249,451,30,MUTED,'Regular','start',263);
  for(const [value,x] of [[fmt(c.feels,'°'),582],[fmt(days[0]?.high,'°'),767],[fmt(days[0]?.low,'°'),959]])text(value,x,343,33,WHITE,'Bold');
  text(fmt(c.humidity,'%'),582,445,33,WHITE,'Bold');
  text(number(c.wind)===null?'—':`${c.direction} ${Math.round(c.wind)} km/h`,767,445,25,WHITE,'Regular','start',144);
  const uv=fmt(c.uv),level=uvLevel(c.uv);text(uv,959,445,33,WHITE,'Bold');
  text(level,uv.length>1?1008:989,443,21,MUTED,'Regular','start',uv.length>1?72:91);
  for(let i=0;i<7;i++)rect(959+i*16,458,12,3,number(c.uv)!==null&&i<Math.min(7,Math.ceil(c.uv/11*7))?LIME:'#304048');
  }
  for(let i=0;i<6;i++){
    const h=hours[i]||{},cx=131+i*174.5;
    text(h.label||'—',cx,604,20,i===0?LIME:MUTED,'Regular','middle');
    if(revision>=8)p.push(hourlyPair(h.icon,h.temperature,cx,revision));
    else{
      p.push(revision>=7?heroIcon(h.icon,cx-40,648,70):icon(h.icon,cx-(revision>=2?40:33),648,revision>=2?60:46));
      text(fmt(h.temperature,'°'),cx+(revision>=7?30:24),662,35,WHITE,'Bold','middle',81);
    }
    const rain=fmt(h.rain,'%');
    text(rain,cx+1,revision>=15?precipitationBaseline(rain,692,20,18):698,18,MUTED);
  }
  const lows=days.map(d=>d.low).filter(v=>v!==null),highs=days.map(d=>d.high).filter(v=>v!==null);
  const min=lows.length?Math.min(...lows)-1:0,max=highs.length?Math.max(...highs)+1:1;
  for(let i=0;i<5;i++){
    const d=days[i]||{},cy=831+i*42;
    text(d.label||'—',61,cy+9,23,i===0?LIME:WHITE,i===0?'Bold':'Regular','start',113);
    // Fit taller symbols within the existing 42-unit rows instead of letting
    // enlarged sun rays, snow or lightning cross their dividers.
    p.push(revision>=7?dailyIcon(d.icon,218,cy,revision):icon(d.icon,218,cy,revision>=2?46:35));
    text(d.weatherLabel||'—',273,cy+9,23,MUTED,'Regular','start',260);
    const rain=fmt(d.rain,'%');
    text(rain,596,revision>=15?precipitationBaseline(rain,cy,18,21):cy+9,21,MUTED);text(fmt(d.low,'°'),735,cy+10,25,MUTED,'Regular','end');
    if(number(d.low)!==null&&number(d.high)!==null){const x0=762+(d.low-min)/(max-min)*238,x1=762+(d.high-min)/(max-min)*238;rect(x0,cy-3,Math.max(1,x1-x0),6,'url(#range)');}
    text(fmt(d.high,'°'),1078,cy+10,25,WHITE,'Bold','end');
  }
  const stamp=data?new Intl.DateTimeFormat('en-GB',{timeZone:data.zone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(data.at)):'';
  const airStamp=aqi?.at?new Intl.DateTimeFormat('en-GB',{timeZone:aqi.zone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(aqi.at)):null;
  if(showFooter&&revision>=4)text('Open-Meteo / CAMS · Weather '+(stamp||'—')+' · AQI '+(airStamp||'—')+(aqi?.state==='stale'?' cached':''),1080,1039,10,DIM,'Regular','end');
  else if(showFooter)text('Open-Meteo.com · '+(data?(state==='stale'?'Last update ':'Updated ')+stamp:message),1080,1039,10,DIM,'Regular','end');
  p.push('</svg>');
  let svg=p.join('');
  if(plainZero)for(const [weight,path] of Object.entries(plainZeroPaths)){
    svg=svg.replaceAll(`<path d="${fonts[weight].glyphs['0'].path}"`, `<path d="${path}"`);
  }
  return svg;
}
export async function renderPNG(data,options){return sharp(Buffer.from(renderSVG(data,options))).png({compressionLevel:6}).toBuffer();}
