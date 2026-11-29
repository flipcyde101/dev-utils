import {open} from 'node:fs/promises';
import {TextDecoder} from 'node:util';
import {evaluateRoute} from '../src/core.js';
const args=process.argv.slice(2);
async function main(){
 if(args.length===1&&args[0]==='--help'){console.log('Usage: node bin/envroute.js --input <path>');return;}
 if(args.length===1&&args[0]==='--version'){console.log('0.1.0');return;}
 if(args.length!==2||args[0]!=='--input'||!args[1])throw new TypeError('Invalid input');
 let f;let input;
 try{f=await open(args[1],'r');const stat=await f.stat();if(!stat.isFile()||stat.size>1048576)throw new TypeError();const bytes=Buffer.alloc(1048577);let total=0;while(total<bytes.length){const r=await f.read(bytes,total,bytes.length-total,null);if(!r.bytesRead)break;total+=r.bytesRead;}if(total>1048576)throw new TypeError();input=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,total)));}catch{throw new TypeError('Invalid input');}finally{await f?.close();}
 console.log(JSON.stringify(evaluateRoute(input)));
}
main().catch(e=>{console.error(e instanceof TypeError?'Invalid input':'Runtime failure');process.exitCode=e instanceof TypeError?2:1;});
