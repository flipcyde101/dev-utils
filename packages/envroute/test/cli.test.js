import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {writeFileSync,mkdtempSync,rmSync} from 'node:fs';
const run=(...args)=>spawnSync(process.execPath,['bin/envroute.js',...args],{encoding:'utf8'});
test('CLI demo',()=>{const r=run('--input','fixtures/demo.json');assert.equal(r.status,0);assert.equal(JSON.parse(r.stdout).state,'EMPTY');assert.ok(r.stdout.endsWith('\n'));});
test('help and version',()=>{assert.equal(run('--help').status,0);assert.equal(run('--version').stdout.trim(),'0.1.0');});
test('invalid and oversized input never echo',()=>{const dir=mkdtempSync('fixtures/cli-');try{for(const content of ['secret rejected', 'x'.repeat(1048577)]){writeFileSync(`${dir}/input.json`,content);const r=run('--input',`${dir}/input.json`);assert.equal(r.status,2);assert.equal(r.stdout,'');assert.equal(r.stderr.trim(),'Invalid input');}}finally{rmSync(dir,{recursive:true});}});
