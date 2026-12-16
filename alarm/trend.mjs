// Langfrist-Trend: wertet die Ensembles (ECMWF ENS, ECMWF AIFS-ENS, GFS-Ensemble) für die Tage 11–16 aus
// und schickt zweimal täglich ein Update per ntfy.sh. Bei steigender Kältegefahr mit hoher Priorität.
import fs from 'node:fs';
const ENS=[['ecmwf_ifs025','ECMWF'],['ecmwf_aifs025','ECMWF-KI'],['gfs025','GFS']];
const DV='temperature_2m_min,temperature_2m_max,snowfall_sum,precipitation_sum';
const TOPIC=process.env.NTFY_TOPIC, TEST=process.env.TEST==='true', STATE='alarm/trend-state.json';
const orte=JSON.parse(fs.readFileSync('alarm/orte.json','utf8')).filter(o=>!o.nurAlarm);
const prev=fs.existsSync(STATE)?JSON.parse(fs.readFileSync(STATE,'utf8')):{};
const WD=['So','Mo','Di','Mi','Do','Fr','Sa'];
const dlab=d=>{const x=new Date(d+'T12:00:00Z');return `${WD[x.getUTCDay()]} ${+d.slice(8,10)}.${+d.slice(5,7)}.`};
const q=(a,p)=>{a=a.filter(v=>v!=null).sort((x,y)=>x-y);if(!a.length)return null;const i=(a.length-1)*p,l=Math.floor(i),h=Math.ceil(i);return a[l]+(a[h]-a[l])*(i-l)};
const r0=v=>v==null?'–':String(Math.round(v));
const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin'}).format(new Date());
const addDays=(d,n)=>{const x=new Date(d+'T12:00:00Z');x.setUTCDate(x.getUTCDate()+n);return x.toISOString().slice(0,10)};
const FROM=addDays(today,10), HOUR=+new Intl.DateTimeFormat('de-DE',{timeZone:'Europe/Berlin',hour:'2-digit',hourCycle:'h23'}).format(new Date());

async function ens(o,m){
  try{const r=await fetch(`https://ensemble-api.open-meteo.com/v1/ensemble?latitude=${o.lat}&longitude=${o.lon}&daily=${DV}&models=${m}&forecast_days=16&timezone=Europe%2FBerlin`);
    if(!r.ok){console.log(m,'HTTP',r.status);return null}const j=await r.json();return j.daily||null}catch(e){console.log(m,e.message);return null}}
function members(d,v,i){const out=[];for(const k of Object.keys(d))if(k===v||k.startsWith(v+'_member')){const x=d[k][i];if(x!=null)out.push(x)}return out}

const lines=[],newState={},rows=[];let maxCold=0,maxRise=0;
for(const o of orte){
  for(const [m,mn] of ENS){
    const d=await ens(o,m);if(!d)continue;
    d.time.forEach((day,i)=>{
      if(day<FROM)return;
      const tmin=members(d,'temperature_2m_min',i),tmax=members(d,'temperature_2m_max',i),sn=members(d,'snowfall_sum',i);
      const n=tmin.length;if(n<5)return;
      const frost5=tmin.filter(v=>v<=-5).length/n,dauer=tmax.length?tmax.filter(v=>v<=0).length/tmax.length:0,snow=sn.length?sn.filter(v=>v>=1).length/sn.length:0;
      const cold=Math.max(frost5,dauer),key=`${o.name}|${m}|${day}`,pv=prev[key];
      newState[key]=Math.round(cold*100);
      rows.push({o:o.name,m:mn,day,n,tmin:q(tmin,.5),tmax:q(tmax,.5),lo:q(tmin,.1),frost5,dauer,snow,cold,rise:pv==null?0:cold*100-pv});
      maxCold=Math.max(maxCold,cold);if(pv!=null)maxRise=Math.max(maxRise,cold*100-pv);
    })}
}
if(!rows.length){console.log('keine Ensembledaten');process.exit(0)}
// Kompakte Nachricht: je Ort die Tage 11–16, pro Tag der kälteste Modellbefund
for(const o of orte){
  const rs=rows.filter(r=>r.o===o.name);if(!rs.length)continue;
  lines.push(`\n${o.name}:`);
  for(const day of [...new Set(rs.map(r=>r.day))].sort()){
    const dr=rs.filter(r=>r.day===day);
    const parts=dr.map(r=>`${r.m} ${r0(r.tmax)}/${r0(r.tmin)}°${r.cold>=0.1?` Frost ${Math.round(r.cold*100)}%`:''}${r.snow>=0.2?` Schnee ${Math.round(r.snow*100)}%`:''}${r.rise>=15?' ↑':r.rise<=-15?' ↓':''}`);
    const ny=day.slice(5)==='12-31'?' (Silvester)':day.slice(5)==='01-01'?' (Neujahr)':'';
    lines.push(`${dlab(day)}${ny}: ${parts.join(' · ')}`);
  }
}
const coldTxt=maxCold>=0.4?'Kälteeinbruch in Sicht':maxCold>=0.2?'Kältesignal einzelner Läufe':'kein Kälteeinbruch in Sicht';
const title=`Langfrist-Trend ${HOUR<14?'Vormittag':'Abend'}: ${coldTxt}`;
const body=`Tage 11–16 (ab ${dlab(FROM)}), Median Tmax/Tmin aus allen Ensemble-Läufen. „Frost %“ = Anteil der Läufe mit unter −5 °C nachts oder Dauerfrost. ↑/↓ = deutlich mehr/weniger als beim letzten Update.`+lines.join('\n');
const prio=maxCold>=0.4||maxRise>=25?5:maxCold>=0.2?4:2;
console.log(title+'\n'+body);
if(TOPIC){const r=await fetch(`https://ntfy.sh/${encodeURIComponent(TOPIC)}`,{method:'POST',body:body.slice(0,3900),headers:{Title:encodeURIComponent(title),Priority:String(prio),Tags:maxCold>=0.2?'snowflake,chart_with_upwards_trend':'chart_with_upwards_trend','X-Click':'https://joernmeisterjahn-lang.github.io/Wettermodelle/'}});console.log('ntfy',r.status)}
else console.log('[kein NTFY_TOPIC]');
fs.writeFileSync(STATE,JSON.stringify(newState)+'\n');
