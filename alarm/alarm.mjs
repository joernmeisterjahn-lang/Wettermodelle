// Winterdienst-Alarm: prüft alle Orte und schickt neue Alarme per ntfy.sh aufs Handy.
import fs from 'node:fs';
const MODELS=['icon_d2','icon_eu','icon_global','ecmwf_ifs025','ecmwf_aifs025_single','gfs_seamless','meteofrance_seamless','ukmo_seamless','knmi_seamless','dmi_seamless','gem_seamless'];
const HV='temperature_2m,dew_point_2m,relative_humidity_2m,precipitation,rain,showers,snow_depth,cloud_cover,wind_speed_10m';
const TOPIC=process.env.NTFY_TOPIC, TH=+(process.env.ALARM_TH||0.3), TEST=process.env.TEST==='true';
const STATE='alarm/state.json';
const orte=JSON.parse(fs.readFileSync('alarm/orte.json','utf8'));
const state=fs.existsSync(STATE)?JSON.parse(fs.readFileSync(STATE,'utf8')):{};
const q=(arr,p)=>{const a=arr.filter(v=>v!=null&&!isNaN(v)).sort((x,y)=>x-y);if(!a.length)return null;const i=(a.length-1)*p,lo=Math.floor(i),hi=Math.ceil(i);return a[lo]+(a[hi]-a[lo])*(i-lo)};
const med=a=>q(a,.5),mn=a=>q(a,0),mx=a=>q(a,1);
const sum=a=>{let s=0,n=0;for(const v of a)if(v!=null){s+=v;n++}return n?s:null};
const nf=v=>v==null?'–':Math.round(v).toString();
const WD=['So','Mo','Di','Mi','Do','Fr','Sa'];
const fmt=t=>{const d=new Date(t.slice(0,10)+'T12:00:00Z');return `${WD[d.getUTCDay()]} ${+t.slice(8,10)}.${+t.slice(5,7)}. ${t.slice(11,13)} Uhr`};
const berlinNow=()=>{const p=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'}).format(new Date());return p.slice(0,10)+'T'+p.slice(11,13)+':00'};

function deriveSnow(h,n,start){const depth=Array(n).fill(null),fresh=Array(n).fill(null);let d=null;
  for(let i=0;i<n;i++){const t=h.temperature_2m?.[i],p=h.precipitation?.[i];if(t==null||p==null)continue;
    if(d==null){const sd=h.snow_depth?.[i];d=sd!=null?sd*100:start}
    const td=h.dew_point_2m?.[i],tw=td!=null?t-(t-td)/3:t,f=tw<=0?1:tw>=1.5?0:1-tw/1.5,r=t<=-10?15:t<=-5?12:t<=-2?10:t<=0?8:6;
    const ns=p*f*r/10,melt=(t>0?0.06*t:0)+p*(1-f)*0.1;d=Math.max(0,(d+ns-melt)*(d>0?0.9985:1));depth[i]=d;fresh[i]=ns}
  return {depth,fresh}}

async function fetchModel(o,m){const u=`https://api.open-meteo.com/v1/forecast?latitude=${o.lat}&longitude=${o.lon}&timezone=Europe%2FBerlin&forecast_days=7&hourly=${HV}&models=${m}`;
  try{const r=await fetch(u);if(!r.ok)return null;const j=await r.json();return j.hourly?.precipitation?.some(x=>x!=null)?j.hourly:null}catch(e){return null}}

const AT={fz:['Glatteis – gefrierender Regen',3],uen:['Glätte – überfrierende Nässe',2],snow:['Schneefall, bleibt liegen',2],reif:['Reifglätte möglich',1]};
async function check(o){
  const got=(await Promise.all(MODELS.map(m=>fetchModel(o,m)))).filter(Boolean);
  if(!got.length)return null;
  const times=got[0].time,n=times.length;
  const H=got.map(j=>{const pos=new Map(j.time.map((t,i)=>[t,i]));const h={};for(const v of HV.split(','))h[v]=times.map(t=>{const k=pos.get(t);return j[v]&&k!=null?j[v][k]:null});return h});
  const sd0=H.map(h=>h.snow_depth.find(v=>v!=null)).filter(v=>v!=null),start=sd0.length?med(sd0)*100:0;
  for(const h of H){const s=deriveSnow(h,n,start);h._depth=s.depth;h._fresh=s.fresh}
  const depthMed=times.map((_,i)=>med(H.map(h=>h._depth[i])));
  let i0=times.indexOf(berlinNow());if(i0<0)i0=0;const end=Math.min(n,i0+120),P={fz:[],uen:[],snow:[],reif:[]};
  for(let i=i0;i<end;i++){const c={fz:0,uen:0,snow:0,reif:0},k={fz:0,uen:0,snow:0,reif:0};
    for(const h of H){const t=h.temperature_2m[i],p=h.precipitation[i];if(t==null||p==null)continue;
      const rn=h.rain[i];if(rn!=null){k.fz++;if(rn+(h.showers[i]||0)>=0.1&&t<=0)c.fz++}
      k.snow++;if((h._fresh[i]||0)>=0.1&&t<=1)c.snow++;
      k.uen++;if(t<=0&&i>=6){let wet=0,warm=false;for(let j=i-6;j<i;j++){const tj=h.temperature_2m[j],pj=h.precipitation[j];if(tj==null||pj==null)continue;if(tj>0){warm=true;wet+=pj-(h._fresh[j]||0)/8}}
        const melt=(h._depth[i-6]??0)-(h._depth[i]??0);if(warm&&(wet>=0.3||melt>=0.5))c.uen++}
      const rh=h.relative_humidity_2m[i],w=h.wind_speed_10m[i],cl=h.cloud_cover[i];if(rh!=null&&w!=null){k.reif++;if(t<=0&&rh>=95&&w<10&&(cl??100)<50&&p<0.05)c.reif++}}
    for(const x in P)P[x].push(k[x]?c[x]/k[x]:0)}
  const ev=[];
  for(const x in P){let s=-1,last=-9;const push=(a,b)=>{const idx=[];for(let i=a;i<=b;i++)idx.push(i0+i);
      const e={type:x,from:times[i0+a],to:times[i0+b],p:Math.max(...P[x].slice(a,b+1)),sev:AT[x][1]};
      if(x==='snow'){const sums=H.map(h=>sum(idx.map(i=>h._fresh[i]))).filter(v=>v!=null);e.amt=med(sums);e.lo=mn(sums);e.hi=mx(sums);
        e.lies=(depthMed[i0+b]??0)>=0.5;if(!e.lies&&e.amt<1)return;e.sev=e.amt>=5?3:e.amt>=1?2:1;if(!e.lies)e.sev=1}
      ev.push(e)};
    P[x].forEach((v,i)=>{if(v>=TH){if(s<0||i-last>3){if(s>=0)push(s,last);s=i}last=i}});if(s>=0)push(s,last)}
  return ev.filter(e=>e.sev>=2);
}

async function send(title,body,prio,tags){
  if(!TOPIC){console.log('[kein NTFY_TOPIC]',title,'\n',body);return}
  const r=await fetch(`https://ntfy.sh/${encodeURIComponent(TOPIC)}`,{method:'POST',body,headers:{Title:encodeURIComponent(title),Priority:String(prio),Tags:tags,'X-Click':'https://joernmeisterjahn-lang.github.io/Wettermodelle/'}});
  console.log('ntfy',r.status,title)}

const now=Date.now(),newState={};
for(const [k,v] of Object.entries(state))if(now-v<4*86400e3)newState[k]=v;
if(TEST)await send('Wettermodelle: Test','Push-Benachrichtigung funktioniert. Ab jetzt kommen hier Glätte- und Schneealarme.',3,'white_check_mark');
for(const o of orte){
  const ev=await check(o);if(!ev){console.log(o.name,': keine Daten');continue}
  console.log(o.name,':',ev.length,'Alarm(e)');
  for(const e of ev){
    const key=`${o.name}|${e.type}|${e.from.slice(0,10)}|${e.sev}`;
    if(newState[key])continue;newState[key]=now;
    const st=new Date(e.from+':00Z');st.setUTCHours(st.getUTCHours()-2);
    const amt=e.type==='snow'?`\n${nf(e.amt)} cm Neuschnee (Spanne ${nf(e.lo)}–${nf(e.hi)} cm)`:'';
    const body=`${fmt(e.from)}${e.to!==e.from?' bis '+fmt(e.to):''}${amt}\n${Math.round(e.p*100)} % der Modelle\nEinsatz bereit bis ${WD[st.getUTCDay()]} ${String(st.getUTCHours()).padStart(2,'0')}:00`;
    await send(`${o.name}: ${AT[e.type][0]}`,body,e.sev>=3?5:4,e.type==='snow'?'snowflake':'warning');
  }
}
fs.writeFileSync(STATE,JSON.stringify(newState,null,1)+'\n');
