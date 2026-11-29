const presences=['SET','EMPTY','UNSET','UNKNOWN'];
const ranks=['CLI','INTERPOLATED','ENVIRONMENT','ENV_FILE','IMAGE'];
const invalid=()=>{throw new TypeError('Invalid input');};
function shape(x,keys){if(!x||typeof x!=='object'||Array.isArray(x)||Object.keys(x).some(k=>!keys.includes(k))||keys.some(k=>!Object.hasOwn(x,k)))invalid();}
function label(x){if(typeof x!=='string'||!x.length||x.length>128||!/^[-a-zA-Z0-9_.:/ ]+$/.test(x))invalid();}
function records(xs,named){if(!Array.isArray(xs))invalid();for(const x of xs){shape(x,named?['name','source','presence']:['source','kind','presence']);label(x.source);if(named)label(x.name);else if(!ranks.includes(x.kind))invalid();if(!presences.includes(x.presence))invalid();}}
function unique(xs,key){if(new Set(xs.map(key)).size!==xs.length)invalid();}
export function evaluateRoute(input){
 shape(input,['schemaVersion','key','windows','wsl','compose']);if(input.schemaVersion!==1)invalid();label(input.key);
 shape(input.wsl,['transfers','local']);shape(input.compose,['candidates']);records(input.windows,true);records(input.wsl.local,true);records(input.compose.candidates,false);
 unique(input.windows,x=>x.name.toLowerCase());unique(input.wsl.local,x=>x.name);unique(input.compose.candidates.filter(x=>x.presence!=='UNSET'),x=>x.kind);
 if(!Array.isArray(input.wsl.transfers))invalid();for(const t of input.wsl.transfers){shape(t,['name','mode']);label(t.name);if(!['w2l','l2w','both'].includes(t.mode))invalid();}unique(input.wsl.transfers,x=>x.name);
 const key=input.key,win=input.windows.find(x=>x.name.toLowerCase()===key.toLowerCase());
 const transfer=input.wsl.transfers.find(x=>x.name===key&&['w2l','both'].includes(x.mode));
 const local=input.wsl.local.find(x=>x.name===key);
 const linux=local||(transfer?win:undefined);
 const candidates=[...input.compose.candidates].sort((a,b)=>ranks.indexOf(a.kind)-ranks.indexOf(b.kind));
 const compose=candidates.find(x=>x.presence!=='UNSET');
 const steps=[['windows',win],['wsl',linux],['compose',compose]].map(([stage,x])=>({stage,key,source:x?.source??null,status:x?.presence??'UNSET'}));
 const status=steps[2].status;
 const reasonCodes=[];if(!transfer&&!local)reasonCodes.push('NO_WSL_IMPORT');if(status==='UNSET')reasonCodes.push('COMPOSE_UNSET');if(status==='UNKNOWN')reasonCodes.push('COMPOSE_UNKNOWN');
 return {state:status,steps,reasonCodes:reasonCodes.sort()};
}
