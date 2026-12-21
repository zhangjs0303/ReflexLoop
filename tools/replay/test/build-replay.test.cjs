'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto');
const {render}=require('../build-replay.cjs');

test('the downloadable file is identical to the local build and pins its scripts',()=>{
  const html=fs.readFileSync(path.join(__dirname,'..','ReflexLoop-Replay.html'),'utf8').replace(/\r\n/g,'\n');
  assert.equal(html,render());
  const code=Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g),m=>m[1]);
  assert.equal(code.length,7);
  const hashes=code.map(src=>"'sha256-"+createHash('sha256').update(src).digest('base64')+"'");
  const policy=html.match(/Content-Security-Policy" content="([^"]+)"/)[1].split(/;\s*/);
  for(const rule of ["default-src 'none'","connect-src 'none'","media-src blob:","form-action 'none'",
    "base-uri 'none'","object-src 'none'",'script-src '+hashes.join(' ')])assert.ok(policy.includes(rule));
  assert.doesNotMatch(html,/<(?:script|link|iframe|img|video|audio|source)\s+[^>]*(?:src|href)\s*=/i);
});
