const names = new Set(['START','STOP','DISCONNECT','RESTART','COMPLETED','CLEANUP_CONFIRMED']);
const states = new Set(['IDLE','RUNNING','STOP_REQUESTED','OUTCOME_UNKNOWN','TERMINAL']);
const invalid=()=>{throw new TypeError('Invalid input');};
export function evaluateReplay(input) {
 if (!input || input.schemaVersion!==1 || !Array.isArray(input.scenarios) || input.scenarios.length>100) invalid();
 const ids=new Set();
 for(const s of input.scenarios){
  if(!s || typeof s.id!=='string'||!s.id||ids.has(s.id)||!Array.isArray(s.events)||s.events.length>64||!Array.isArray(s.observed)||s.observed.length>s.events.length) invalid();
  ids.add(s.id);
  for(const e of s.events) if(!e||!names.has(e.name)||typeof e.runId!=='string'||!e.runId) invalid();
  for(const o of s.observed) if(!o||!states.has(o.state)||!Array.isArray(o.effects)||o.effects.some(x=>typeof x!=='string')) invalid();
 }
 let checked=0; const steps=[]; let unknown=false;
 for(const s of input.scenarios){
  let state='IDLE',runId=null;
  for(let i=0;i<s.events.length;i++){
   const e=s.events[i]; const effects=[];
   if(e.name==='START'&&state==='IDLE'){state='RUNNING';runId=e.runId;}
   else if(e.runId===runId){
    if(e.name==='STOP'&&state==='RUNNING'){state='STOP_REQUESTED';effects.push('STOP_REQUEST');}
    else if(['DISCONNECT','RESTART'].includes(e.name)&&['RUNNING','STOP_REQUESTED','OUTCOME_UNKNOWN'].includes(state)) state='OUTCOME_UNKNOWN';
    else if(e.name==='COMPLETED'&&state==='RUNNING') state='TERMINAL';
    else if(e.name==='CLEANUP_CONFIRMED'&&['STOP_REQUESTED','OUTCOME_UNKNOWN'].includes(state)) state='TERMINAL';
   }
   const expected={state,effects}; const observed=s.observed[i]??null;
   steps.push({scenarioId:s.id,index:i,event:{...e},expected,observed});
   if(!observed) unknown=true;
   else {checked++; if(state!==observed.state||JSON.stringify(effects)!==JSON.stringify(observed.effects)) return {checked,state:'FAIL',counterexample:{scenarioId:s.id,events:s.events.slice(0,i+1),expected,observed},steps};}
  }
 }
 return {checked,state:unknown||!checked?'UNKNOWN':'PASS',counterexample:null,steps};
}
// The predicate must replay both models and preserve the discrepancy.
export function reduceTrace(events,predicate){
 let result=events.slice(); if(!predicate(result)) return result;
 for(let i=0;i<result.length;){const candidate=result.filter((_,j)=>j!==i);if(predicate(candidate)){result=candidate;i=0;}else i++;}
 return result;
}
