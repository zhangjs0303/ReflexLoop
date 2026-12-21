'use strict';
// Exercise the exact decoder and summaries shipped in the single HTML
// file without requiring a display, external network or Playwright.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {join}=require('node:path');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const html=readFileSync(join(__dirname,'../report/timing.html'),'utf8');
const script=html.split('<script>')[1].split('const id=k=>')[0];
const {decode,summarize}=runInNewContext(script+'\n({decode,summarize})',
  Object.create(null),{codeGeneration:{strings:false,wasm:false},timeout:1000});

const selected={elapsedMs:20,captureMs:1,decisionMs:9,actMs:2,reviewMs:4,
  localCheckMs:0,outcomeMs:1,receiptMs:1,otherMs:2,dispatchMs:10,
  decisions:1,reviews:1,localChecks:0,outcomeChecks:1,attempted:true,pendingHost:false,
  route:'agent',status:'selected'};
const local={...selected,route:'local',dispatchMs:2,decisionMs:0,decisions:0,reviewMs:0,
  reviews:0,localCheckMs:2,localChecks:1,elapsedMs:9};
const handoff={...selected,route:'none',status:'handoff',elapsedMs:1,attempted:false,
  decisions:0,decisionMs:0,actMs:0,reviews:0,reviewMs:0,otherMs:0,outcomeMs:0,
  outcomeChecks:0,dispatchMs:null,receiptMs:0,pendingHost:true};
const reviewed={...local,reviews:1,reviewMs:4,localChecks:0,localCheckMs:0,elapsedMs:11};

test('local selection can use one agent review, with or without a separate business check',()=>{
  const withoutBusiness={...reviewed,outcomeChecks:0,outcomeMs:0,elapsedMs:10};
  const interrupted={...withoutBusiness,status:'inspect',pendingHost:true,receiptMs:0,elapsedMs:9};
  const text=JSON.stringify([selected,local,reviewed,withoutBusiness,interrupted]);
  const result=summarize(decode(text));
  assert.deepEqual([result.n,result.completed,result.local,result.localReviewed,result.pending],[5,4,3,2,1]);
  assert.deepEqual([result.decisions,result.reviews,result.localChecks,result.outcomeChecks],[1,4,1,3]);
  assert.deepEqual([result.slow,result.reviewMs,result.elapsedMs],[25,16,59]);
  const counts=require('../check-timing.cjs').checkTiming(text);
  assert.deepEqual([counts.agentWaitMs,counts.localReviewed,counts.local,counts.completed],[25,2,3,4]);
  assert.equal(summarize([local]).localReviewed,0);
});

test('agent-reviewed local rows cannot claim two reviewers or omit the only review',()=>{
  for(const change of [
    {decisions:1},{route:'agent'},{localChecks:1},{route:'none'},
    {reviews:0,reviewMs:0,elapsedMs:7},{reviews:0,localChecks:1},
    {reviewMs:0,localCheckMs:4},{dispatchMs:4},{status:'inspect',attempted:false,dispatchMs:null}
  ])assert.throws(()=>decode(JSON.stringify([{...reviewed,...change}])));
});

test('elapsed is additive, dispatch is a median only across attempts, incomplete status stays visible',()=>{
  const result=summarize(decode(JSON.stringify([selected,local,handoff])));
  assert.deepEqual([result.n,result.completed,result.local,result.slow,result.median,result.elapsedMs],
    [3,2,1,13,6,30]);
  assert.deepEqual([result.pending,result.handoff,result.attempted,result.outcomeChecks],[1,1,2,2]);
  assert.equal(summarize([handoff]).median,null);
  assert.equal(summarize([]),null);
  assert.equal(summarize([local,selected,local]).median,2);
  assert.doesNotThrow(()=>decode(JSON.stringify([{...selected,otherMs:2+1e-6}])));
});

test('local viewer rejects malformed, inconsistent, oversized, duplicate and non-scalar records',()=>{
  const text=JSON.stringify([selected]);
  for(const input of ['[]','null','{}','[null]',JSON.stringify(selected),
    JSON.stringify(Array(10001).fill(selected)),text.replace('20','1e400'),
    text.replace('"route"','"route":"agent","route"'),text.replace('"route"','"png"')])
    assert.throws(()=>decode(input));
  for(const change of [{before:'private'}, {dispatchMs:null}, {elapsedMs:20.001},
    {route:'constructor'}, {status:'untrusted'}, {pendingHost:0}, {attempted:false},
    {route:'none'}, {localCheckMs:-1}, {reviews:true}, {decisions:2},
    {dispatchMs:21}, {dispatchMs:-1}, {otherMs:'2'}, {status:['selected']}])
    assert.throws(()=>decode(JSON.stringify([{...selected,...change}])));
  assert.throws(()=>decode(JSON.stringify([{...handoff,dispatchMs:0}])));
});

test('viewer stays local and never renders a supplied filename or raw HTML',()=>{
  assert.match(html,/default-src 'none'/);
  assert.doesNotMatch(html,/\.innerHTML|\.outerHTML|insertAdjacentHTML|file\.name|localStorage|sessionStorage|fetch\(|XMLHttpRequest|<script src/);
});

test('packaged browser and CLI use the same decoder and reject impossible route/callback pairs',()=>{
  const cli=require('../check-timing.cjs');
  const file=readFileSync(join(__dirname,'../timing-format.cjs'),'utf8');
  assert.equal(script.trim(),file.split('module.exports=')[0].trim());
  const mixed=JSON.stringify([selected,local,handoff]);
  const counts=cli.checkTiming(mixed);
  assert.deepEqual([counts.turns,counts.activeMs,counts.medianDispatchMs,counts.local,counts.pending],[3,30,6,1,1]);
  assert.throws(()=>cli.checkTiming(mixed,{walkthrough:true}));
  for(const change of [{pendingHost:true},{outcomeChecks:0},{dispatchMs:13},{dispatchMs:8},
    {route:'local'},{localChecks:1},{reviews:0},{decisions:0}]){
    assert.throws(()=>cli.checkTiming(JSON.stringify([{...selected,...change}])));
  }
});
