import {open} from 'node:fs/promises';
import {TextDecoder} from 'node:util';
import {evaluateReplay} from '../src/core.js';
const args=process.argv.slice(2);
async function main(){
 if(args.length===1&&args[0]==='--help'){console.log('ReplayBound: --input <UTF-8 JSON path> | --help | --version');return;}
 if(args.length===1&&args[0]==='--version'){console.log('0.1.0');return;}
 if(args.length!==2||args[0]!=='--input'){console.error('Invalid usage');process.exitCode=2;return;}
 let input;
 try{const file=await open(args[1],'r');try{const bytes=Buffer.alloc(1048577);let total=0;while(total<bytes.length){const {bytesRead}=await file.read(bytes,total,bytes.length-total,null);if(!bytesRead)break;total+=bytesRead;}if(total>1048576)throw Error();input=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,total)));}finally{await file.close();}}catch{console.error('Invalid input');process.exitCode=2;return;}
 let result;try{result=evaluateReplay(input);}catch(e){if(e instanceof TypeError){console.error('Invalid input');process.exitCode=2;return;}throw e;}
 console.log(JSON.stringify(result));
}
main().catch(()=>{console.error('Runtime failure');process.exitCode=1;});
