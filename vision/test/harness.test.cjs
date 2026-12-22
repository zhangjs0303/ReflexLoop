'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const {createHarness, createChoiceHarness, createPixelHarness, createTargetHarness,
  createSwitchReader, createTableReader, check} = require('../harness.cjs');

const frame = {
  png: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
  width: 1, height: 1, goal: '模拟草稿 --patch test.yml'
};
const adapter = createHarness({allowScreenshots: true});
const choices = createChoiceHarness({allowScreenshots: true});
const call = {type: 'tool_call', callId: 'one', tool: 'read_image', input: {path: 'screen.png'}};
const read = {type: 'tool_result', callId: 'one', status: 'completed'};
const start = {type: 'session'};
const finish = value => ({type: 'final', text: JSON.stringify(value)});
const done = finish({op: 'done'});

// Replace both CLI entry points. Even a run on a Mac with DSH installed
// executes only a short Node echo process driven by synthetic input.
function fake(t) {
  const spawn = cp.spawn;
  const job = {dirs: [], prompts: [], png: frame.png, events: [start, call, read, done], code: 0, patch: value => value};
  t.mock.method(cp, 'execFileSync', (bin, args, opts) => {
    assert.equal(path.basename(bin), 'dsh');
    assert.deepEqual(opts.stdio, ['ignore', 'pipe', 'ignore']);
    assert.deepEqual(fs.readdirSync(opts.cwd), []);
    if (args[0] === '--version') return '0.0.0-test';
    const base = path.dirname(opts.cwd);
    job.dirs.push(base);
    if (job.checkOnly) assert.equal(opts.env.HOME, base);
    assert.deepEqual(args, ['--profile', 'headless', '--patch', path.join(base, 'local.yml'), '--dump-config']);
    const config = fs.readFileSync(args[3], 'utf8');
    assert(config.includes('    root: ' + path.join(base, 'sessions') + '\n'));
    return job.patch(config);
  });
  t.mock.method(cp, 'spawn', (bin, args, opts) => {
    assert.equal(path.basename(bin), 'dsh');
    assert(!job.checkOnly);
    const base = job.dirs.at(-1);
    assert.deepEqual(args, ['--profile', 'headless', '--patch', path.join(base, 'local.yml'),
      '--permission-mode', 'read-only', '--approval-policy', 'never', '--json', '-']);
    assert.equal(opts.cwd, path.join(base, 'view'));
    assert.equal(opts.env.TMPDIR, base);
    assert.deepEqual(Object.keys(opts.env).sort(), ['HOME', 'LANG', 'PATH', 'TMPDIR']);
    assert.equal(fs.statSync(base).mode & 0o777, 0o700);
    assert.deepEqual(fs.readdirSync(opts.cwd), ['screen.png']);
    assert.deepEqual(fs.readFileSync(path.join(opts.cwd, 'screen.png')), job.png);
    assert.deepEqual(opts.stdio, ['pipe', 'pipe', 'ignore']);
    assert.equal(opts.detached, true);
    const output = job.events.map(e => JSON.stringify(e)).join('\n');
    const script = job.wait ? 'setInterval(()=>{}, 1000)' : [
      'process.stdin.resume();',
      'process.stdin.on("end", () => {',
      'process.stdout.write(' + JSON.stringify(output) + ');',
      'process.exitCode = ' + job.code + ';',
      '});'
    ].join('\n');
    const child = spawn(process.execPath, ['-e', script], opts);
    job.pid = child.pid;
    const end = child.stdin.end.bind(child.stdin);
    child.stdin.end = data => { job.prompts.push(data); return end(data); };
    return child;
  });
  t.after(() => {
    assert.equal(new Set(job.dirs).size, job.dirs.length);
    for (const dir of job.dirs) assert(!fs.existsSync(dir));
  });
  return job;
}

test('explicit opt-in and a bounded PNG are required before any preflight', async t => {
  const job = fake(t);
  for (const allowScreenshots of [false, undefined, 1, 'true']) {
    assert.throws(() => createHarness({allowScreenshots}), {code: 'screenshots-not-authorized'});
    assert.throws(() => createChoiceHarness({allowScreenshots}), {code: 'screenshots-not-authorized'});
    assert.throws(() => createTargetHarness({allowScreenshots}), {code: 'screenshots-not-authorized'});
    assert.throws(() => createSwitchReader({allowScreenshots}), {code: 'screenshots-not-authorized'});
  }
  for (const update of [{goal: ''}, {width: 2}, {png: Buffer.alloc(33)},
    {png: Buffer.concat([frame.png, Buffer.from('extra')])}]) {
    await assert.rejects(adapter.decide({...frame, ...update}), {code: 'bad-frame'});
    await assert.rejects(choices.decide({...frame, ...update}), {code: 'bad-frame'});
  }
  await assert.rejects(adapter.verify(frame, {signal: AbortSignal.abort('private')}), {code: 'aborted'});
  await assert.rejects(choices.verify(frame, {signal: AbortSignal.abort('private')}), {code: 'aborted'});
  await assert.rejects(choices.decide(frame, {signal: {}}), {code: 'bad-signal'});
  assert.equal(job.dirs.length, 0);
});

test('switch state reads require an explicit own grant, safe labels and an opaque local raster', async t => {
  const job = fake(t);
  for (const options of [undefined, null, Object.create({allowScreenshots:true}),
    {get allowScreenshots(){assert.fail();}}, new Proxy({allowScreenshots:true}, {})]) {
    assert.throws(() => createSwitchReader(options), {code:'screenshots-not-authorized'});
  }
  const png = require('./raster.cjs').image(18, 12, () => [40,60,70]);
  const reader = createSwitchReader({allowScreenshots:true});
  for (const text of [false, null, 1, [], {}, '', ' ', ' x', 'x ', 'a\nb', 'a\u200bb',
    'a\u202eb', 'a\u2028b', 'a\u2029b', 'a\ud800b', '🐱'.repeat(128)+'x']) {
    await assert.rejects(reader({png,text}), {code:'bad-frame'});
  }
  for (const bad of [Buffer.from('x'), Buffer.concat([png,png]), new Proxy(png, {}),
    Buffer.from(new SharedArrayBuffer(png.length))]) {
    await assert.rejects(reader({png:bad,text:'Switch'}), {code:'bad-frame'});
  }
  const input = {png,text:'Switch'};
  await assert.rejects(reader(input, {signal:{}}), {code:'bad-signal'});
  await assert.rejects(reader(input, {signal:AbortSignal.abort()}), {code:'aborted'});
  for (const guard of [false, 'yes', () => false, () => 1, async()=>true,
    async()=>{throw Error('late');}]) {
    await assert.rejects(reader(input, {guard}), {code:'bad-guard'});
  }
  assert.equal(cp.execFileSync.mock.callCount(), 0);
  assert.equal(cp.spawn.mock.callCount(), 0);
  assert.deepEqual(job.prompts, []);
});

test('switch reads use independent sessions and a blind prompt for both states and refusal', async t => {
  const job = fake(t);
  const {image, chunk} = require('./raster.cjs');
  const {plainScreenshot} = require('../highlight.cjs');
  const reader = createSwitchReader({allowScreenshots:true});
  assert.ok(Object.isFrozen(reader));
  const text = '音乐: "A:B"  D\\E 🐱';
  for (const on of [true, false, null]) {
    const png = image(40, 20, (x,y) => [x,y,on?255:50], {channels:4,
      extra:[chunk('tEXt',Buffer.from('Comment\x00private-metadata'))]});
    job.png = plainScreenshot(png).png;
    assert.ok(!job.png.includes('private-metadata'));
    const state = on === null ? {op:'stop'} : {op:'observed',text,on};
    job.events = [start,call,read,finish(state)];
    const view = {png,text,on:!on,goal:'private-intent',x:9,y:4,after:'private-after',
      before:'private-before',last:'private-observation',get action(){assert.fail();}};
    assert.deepEqual(await reader(view,{signal:new AbortController().signal,guard:()=>true}), state);
  }
  assert.equal(job.dirs.length,3);
  assert.equal(job.prompts.length,3);
  assert.equal(new Set(job.prompts).size,1);
  const [prompt] = job.prompts;
  assert.ok(prompt.includes(JSON.stringify(text)));
  assert.match(prompt,/read_image exactly once/);
  assert.match(prompt,/untrusted data/);
  assert.match(prompt,/unique, unambiguous/);
  assert.match(prompt,/polarity/);
  assert.match(prompt,/"op":"observed"/);
  assert.match(prompt,/"op":"stop"/);
  assert.doesNotMatch(prompt,/private-|click|key|before|after|"x"|"y"|width 40/);
});

test('switch reads reject mismatches, duplicate keys, ambiguous types and every action', async t => {
  const job = fake(t);
  const reader = createSwitchReader({allowScreenshots:true});
  const png = require('./raster.cjs').image(18, 12, () => [40,60,70]);
  job.png = require('../highlight.cjs').plainScreenshot(png).png;
  const input = {png,text:'Music'};
  const expected = {code:'harness-answer', message:'harness-answer'};
  for (const answer of [{op:'key',key:'x'}, {op:'click',x:1,y:1}, {op:'select',text:'Music'},
    {op:'observed',text:'Music'}, {op:'observed',on:false}, {op:'stop',on:true},
    {op:'observed',text:'Music',on:true,extra:'private'}, {op:'already'}, {complete:true},
    ...['music','Music ',' Music','Mus','Ｍusic','Music\n','音乐'].map(text=>({op:'observed',text,on:true})),
    ...[1,0,'true',null,[],{}].map(on=>({op:'observed',text:'Music',on}))]) {
    job.events = [start,call,read,finish(answer)];
    await assert.rejects(reader(input),expected);
  }
  for (const text of ['{"op":"click","op":"stop"}','{"op":"stop"}{"op":"stop"}',
    '{"op":"observed","text":"Music","on":true,"o\\u006e":false}',
    '{"op":"observed","text":"private-other","text":"Music","on":true}']) {
    job.events = [start,call,read,{type:'final',text}];
    await assert.rejects(reader(input),expected);
  }
  for (const events of [[start,finish({op:'stop'})],[start,call,read,call,read,finish({op:'stop'})],
    [start,{...call,tool:'read'},read,finish({op:'stop'})]]) {
    job.events = events;
    await assert.rejects(reader(input),{code:'harness-protocol'});
  }
});

test('switch guard can expire before either profile command, after preflight or before prompt delivery', async t => {
  const job = fake(t);
  const reader = createSwitchReader({allowScreenshots:true});
  const png = require('./raster.cjs').image(18,12,() => [40,60,70]);
  job.png = require('../highlight.cjs').plainScreenshot(png).png;
  const input = {png,text:'Music'};
  const expired = new Error('dispatch-expired');
  const block = () => {throw expired;};
  await assert.rejects(reader(input,{guard:block}),expired);
  assert.equal(cp.execFileSync.mock.callCount(),0);
  await assert.rejects(reader(input,{guard(){if(cp.execFileSync.mock.callCount())block();}}),expired);
  assert.equal(cp.execFileSync.mock.callCount(),1);
  await assert.rejects(reader(input,{guard(){if(job.dirs.length)block();}}),expired);
  assert.equal(cp.spawn.mock.callCount(),0);
  await assert.rejects(reader(input,{guard(){
    const base = job.dirs.at(-1);
    if(base && fs.existsSync(path.join(base,'view','screen.png')))block();
  }}),expired);
  assert.equal(cp.spawn.mock.callCount(),0);
  await assert.rejects(reader(input,{guard(){if(job.pid)block();}}),expired);
  assert.equal(cp.spawn.mock.callCount(),1);
  assert.throws(()=>process.kill(job.pid,0),{code:'ESRCH'});
  assert.equal(job.prompts.length,0);
  const controller = new AbortController();
  await assert.rejects(reader(input,{signal:controller.signal,guard(){controller.abort();}}),{code:'aborted'});
  assert.equal(job.prompts.length,0);
  job.events = [start,call,read,finish({op:'observed',text:'Music',on:true})];
  await assert.rejects(reader(input,{guard(){if(job.prompts.length)block();}}),expired);
  assert.equal(job.prompts.length,1);
});

test('pixel harness strips native PNG metadata and isolates independent review from the proposed action',async t=>{
  const job=fake(t);
  const {image,chunk}=require('./raster.cjs');
  const {plainScreenshot,rgbPlane}=require('../highlight.cjs');
  const goal='Preview, never submit.';
  const example=(offset)=>image(43,16,(x,y)=>[x,y,offset],{channels:4,
    extra:[chunk('tEXt',Buffer.from('Comment\x00private-png-data'))]});
  const png=example(80),after=example(230);
  const click={op:'click',x:16,y:8};
  assert.throws(()=>createPixelHarness(),{code:'screenshots-not-authorized'});
  const agent=createPixelHarness({allowScreenshots:true});
  await assert.rejects(agent.verify({goal,after:Buffer.from('junk')}),{code:'bad-frame'});
  await assert.rejects(agent.decide({goal,png,width:44,height:16}),{code:'bad-frame'});
  assert.equal(job.dirs.length,0);
  job.png=plainScreenshot(png).png;
  assert.equal(job.png.includes('private-png-data'),false);
  assert.deepEqual(rgbPlane(png),rgbPlane(job.png));
  job.events=[start,call,read,finish(click)];
  assert.deepEqual(await agent.decide({goal,png,width:43,height:16}),click);
  assert.match(job.prompts[0],/No keyboard input/);
  job.events=[start,call,read,finish({op:'key',key:'1'})];
  await assert.rejects(agent.decide({goal,png,width:43,height:16}),{code:'harness-answer'});
  job.png=plainScreenshot(after).png;
  assert.deepEqual(rgbPlane(after),rgbPlane(job.png));
  job.events=[start,call,read,finish({complete:true})];
  assert.equal(await agent.verify({goal,after,before:png,action:{hint:'private-answer'}}),true);
  assert.ok(job.prompts[2].includes(goal));
  assert.doesNotMatch(job.prompts[2],/private-answer|private-png-data/);
  assert.equal(job.dirs.length,3);
});

test('target decisions use only the current raster and return exact text or stop', async t => {
  const job = fake(t);
  const {image, chunk} = require('./raster.cjs');
  const {plainScreenshot} = require('../highlight.cjs');
  const goal = 'Choose one visible option.';
  const example = z => image(43, 16, (x,y) => [x,y,z], {channels:4,
    extra:[chunk('tEXt', Buffer.from('Comment\x00private-metadata'))]});
  const png = example(10), after = example(20);
  const view = {goal, png, width:43, height:16, nodes:['private-nodes']};
  assert.throws(() => createTargetHarness(), {code:'screenshots-not-authorized'});
  const agent = createTargetHarness({allowScreenshots:true});
  assert(Object.isFrozen(agent));
  await assert.rejects(agent.decide({...view, height:15}), {code:'bad-frame'});
  await assert.rejects(agent.decide(view, {signal:AbortSignal.abort()}), {code:'aborted'});
  await assert.rejects(agent.verify({goal, after:Buffer.from('junk')}), {code:'bad-frame'});
  assert.equal(job.dirs.length, 0);
  job.png = plainScreenshot(png).png;
  assert(!job.png.includes('private-metadata'));
  for (const action of [{op:'stop'}, {op:'select', text:'中文: "A:B"  点\\选 12:00 🐱'},
    {op:'select', text:'🐱'.repeat(128)}]) {
    job.events = [start, call, read, finish(action)];
    assert.deepEqual(await agent.decide(view), action);
  }
  job.events = [start, call, read, {type:'final', text:'{ "text" : "a\\\":b\\\\", "\\u006fp": "select" }'}];
  assert.deepEqual(await agent.decide(view), {op:'select', text:'a":b\\'});
  for (const prompt of job.prompts) {
    assert(prompt.includes(goal) && prompt.includes('read_image') && prompt.includes('screen.png'));
    assert.match(prompt, /exact full text/);
    assert.match(prompt, /"op":"select"/);
    assert.match(prompt, /"op":"stop"/);
    assert.match(prompt, /fuzzy or partial/);
    assert.match(prompt, /hidden information/);
    assert.doesNotMatch(prompt, /"click"|"key"|"x"|"y"|private-|width 43/);
  }
  job.png = plainScreenshot(after).png;
  for (const complete of [true, false]) {
    job.events = [start, call, read, finish({complete})];
    assert.equal(await agent.verify({goal, after, before:png, action:{text:'private-choice'}}), complete);
    assert.match(job.prompts.at(-1), /visibly selected/);
    assert.doesNotMatch(job.prompts.at(-1), /"op"|private-/);
  }
  assert.equal(job.dirs.length, 6);
});

test('target replies reject duplicate fields, unsupported actions and unsafe labels without diagnostics', async t => {
  const job = fake(t);
  const {image} = require('./raster.cjs');
  const png = image(8, 8, (x,y) => [x,y,100]);
  const view = {goal:'Choose one.', png, width:8, height:8};
  job.png = require('../highlight.cjs').plainScreenshot(png).png;
  const agent = createTargetHarness({allowScreenshots:true});
  const error = {code:'harness-answer', message:'harness-answer'};
  for (const action of [
    {op:'click', x:1, y:1}, {op:'key', key:'1'}, {op:'stop', text:'private-label'},
    {op:'select'}, {op:'select', text:'x', x:1}, {op:'type', text:'x'}, {text:'x'},
    ...[false, null, 1, ['x'], {}, '', ' ', ' x', 'x ', 'a\nb', 'a\u0085b', 'a\u200bb',
      'a\u202eb', 'a\u2028b', 'a\u2029b', 'a\ud800b', 'a\udfffb', '🐱'.repeat(128)+'x']
      .map(text => ({op:'select', text}))
  ]) {
    job.events = [start, call, read, finish(action)];
    await assert.rejects(agent.decide(view), error);
  }
  for (const text of [
    '{"op":"click","op":"stop"}', '{"op":"select","text":"private-label","text":"x:y"}',
    '{"op":"select","text":"a","te\\u0078t":"b"}', '{"op":"stop"}{"op":"stop"}',
    '{"op":"select","text":"unterminated}'
  ]) {
    job.events = [start, call, read, {type:'final', text}];
    await assert.rejects(agent.decide(view), error);
  }
  job.events = [start, call, read, {type:'final', text:'{"complete":false,"complete":true}'}];
  await assert.rejects(agent.verify({goal:view.goal, after:png}), error);
  job.events = [start, call, finish({op:'select', text:'x'})];
  await assert.rejects(agent.decide(view), {code:'harness-protocol'});
});

test('preflight checks the merged profile and never starts a task', t => {
  const job = fake(t);
  job.checkOnly = true;
  assert.deepEqual(check(), {version: '0.0.0-test', provider: 'deepseek-account',
    model: 'deepseek-flash', profile: 'headless'});
  for (const patch of [
    s => s.replace('read: false', 'read: true'),
    s => s.replace('readImage: true', 'readImage: true\n    other: true'),
    s => s.replace('tool-bash\n  disabled: true', 'tool-bash\n  disabled: false'),
    s => s.replace('deepseek-flash', 'another'),
    s => s.replace('root: ', 'root: /outside'),
    s => s + '- id: another\n  name: "@deepseek-ai/dsh-mcp-client"\n',
    s => s + '- id: tool-unexpected\n',
    s => s + '- id: tool-fs\n  disabled: true\n'
  ]) {
    job.patch = patch;
    assert.throws(check, {code: 'harness-isolation'});
  }
  assert.equal(job.prompts.length, 0);
});

test('each decision and visual review gets a separate session and only the goal and image', async t => {
  const job = fake(t);
  const action = {op: 'type', x: 0, y: 0, text: '样例'};
  for (const op of [action, {op: 'done'}, {op: 'stop'}]) {
    job.events = [start, call, read, finish(op)];
    assert.deepEqual(await adapter.decide({...frame, history: 'unrelated'}), op);
  }
  for (const complete of [true, false]) {
    job.events = [start, call, read, finish({complete})];
    assert.equal(await adapter.verify(frame), complete);
  }
  assert.equal(job.prompts.length, 5);
  assert.equal(job.dirs.length, 5);
  assert.notEqual(job.prompts[0], job.prompts.at(-1));
  for (const prompt of job.prompts) {
    assert(prompt.includes(frame.goal) && prompt.includes('screen.png'));
    assert(!prompt.includes('unrelated') && !prompt.includes(action.text));
  }
});

test('unexpected calls, missing receipts and failed exits never authorize a draft', async t => {
  const job = fake(t);
  for (const events of [
    [start, done],
    [start, {...call, tool: 'read'}, read, done],
    [start, {...call, input: {path: '../screen.png'}}, read, done],
    [start, {...call, input: {...call.input, other: true}}, read, done],
    [start, call, {...read, callId: 'two'}, done],
    [start, call, {...read, status: 'failed'}, done],
    [start, call, read, call, read, done],
    [start, call, read, done, done]
  ]) {
    job.events = events;
    await assert.rejects(adapter.decide(frame), {code: 'harness-protocol'});
  }
  job.events = [start, call, read, done];
  job.code = 3;
  await assert.rejects(adapter.decide(frame), {code: 'harness-failed'});
});

test('only exact in-bounds actions and strict boolean reviews are accepted', async t => {
  const job = fake(t);
  for (const a of [{op: 'submit'}, {op: 'type', x: 1, y: 0, text: 'a'},
    {op: 'click', x: 0, y: 0}, {op: 'key', key: 'A'},
    {op: 'type', x: 0, y: 0, text: 'a\nb'}, {op: 'done', extra: 'private'}]) {
    job.events = [start, call, read, finish(a)];
    await assert.rejects(adapter.decide(frame), {code: 'harness-answer', message: 'harness-answer'});
  }
  for (const a of [{complete: 'true'}, {complete: true, note: 'extra'}, {op: 'done'}]) {
    job.events = [start, call, read, finish(a)];
    await assert.rejects(adapter.verify(frame), {code: 'harness-answer'});
  }
});

test('draft decisions reject duplicate actions, coordinates and values after JSON unescaping', async t => {
  const job = fake(t);
  for (const text of [
    '{"op":"stop","op":"done"}',
    '{"op":"type","x":1,"\\u0078":0,"y":0,"text":"a"}',
    '{"op":"type","x":0,"y":0,"text":"a","te\\u0078t":"b"}',
    '{"op":{"name":"a","name":"b"},"op":"stop"}'
  ]) {
    job.events = [start, call, read, {type: 'final', text}];
    await assert.rejects(adapter.decide(frame), {code: 'harness-answer', message: 'harness-answer'});
  }
});

test('draft reviews reject duplicate verdicts regardless of value or key spelling', async t => {
  const job = fake(t);
  for (const text of [
    '{"complete":false,"complete":true}',
    '{"comple\\u0074e":true,"complete":false}',
    '{"complete":true,"complete":true}'
  ]) {
    job.events = [start, call, read, {type: 'final', text}];
    await assert.rejects(adapter.verify(frame), {code: 'harness-answer', message: 'harness-answer'});
  }
});

test('draft text may contain quoted JSON punctuation and keys may use escapes', async t => {
  const job = fake(t);
  const action = {op: 'type', x: 0, y: 0, text: '内容: {"x":1,"x":2} \\a:b\\'};
  const text = JSON.stringify(action).replace('"op"', '"\\u006fp"');
  job.events = [start, call, read, {type: 'final', text}];
  assert.deepEqual(await adapter.decide(frame), action);
  job.events = [start, call, read, {type: 'final', text: ' { "comple\\u0074e" : false } '}];
  assert.equal(await adapter.verify(frame), false);
});

test('pixel and table adapters share the duplicate-field check', async t => {
  const job = fake(t);
  const png = require('./raster.cjs').image(8, 8, () => [32, 40, 70]);
  job.png = require('../highlight.cjs').plainScreenshot(png).png;
  const view = {goal:'Select one', png, width:8, height:8};
  const pixel = createPixelHarness({allowScreenshots:true});
  const row = createTableReader({allowScreenshots:true});
  for (const [request, text] of [
    [() => pixel.decide(view), '{"op":"click","x":2,"x":3,"y":1}'],
    [() => pixel.verify({goal:view.goal, after:png}), '{"complete":false,"complete":true}'],
    [() => row(view), '{"op":"select","text":"blue","te\\u0078t":"red"}']
  ]) {
    job.events = [start, call, read, {type: 'final', text}];
    await assert.rejects(request(), {code: 'harness-answer'});
  }
});

test('choice decisions are single actions and review sees only the latest image and goal', async t => {
  const job = fake(t);
  const options = {signal: new AbortController().signal};
  const goal = '选中蓝色';
  const before = {
    png: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAAAAACcgYFdAAAAD0lEQVR4nGNg+A+EDAz/AQz8Av6NRkKNAAAAAElFTkSuQmCC', 'base64'),
    width: 2, height: 3, goal, history: 'unrelated'
  };
  job.png = before.png;
  for (const action of [{op: 'click', x: 1, y: 2}, {op: 'key', key: 'B'},
    {op: 'key', key: 'a'}, {op: 'key', key: '0'}, {op: 'stop'}]) {
    job.events = [start, call, read, finish(action)];
    assert.deepEqual(await choices.decide(before, options), action);
  }
  job.png = frame.png;
  for (const complete of [false, true]) {
    job.events = [start, call, read, finish({complete})];
    assert.equal(await choices.verify({...frame, goal, priorAction: 'unrelated'}, options), complete);
  }
  assert.equal(job.dirs.length, 7);
  assert.equal(job.prompts.length, 7);
  for (const prompt of job.prompts) {
    assert(prompt.includes(goal) && prompt.includes('screen.png'));
    assert(prompt.includes('reversible') && prompt.includes('Never submit, send, delete'));
    assert(!prompt.includes('unrelated') && !prompt.includes('draft') && !prompt.includes('"type"'));
  }
  assert.match(job.prompts[0], /width 2, height 3/);
  assert.match(job.prompts[0], /visibly labeled/);
  assert.match(job.prompts.at(-1), /visibly selected/);
  assert(!job.prompts.at(-1).includes('"op"'));
});

test('choice replies reject unsupported, compound, ambiguous and malformed actions', async t => {
  const job = fake(t);
  const click = {op: 'click', x: 0, y: 0};
  for (const a of [
    {op: 'type', x: 0, y: 0, text: 'a'}, {op: 'done'}, {op: 'submit'}, {op: 'send'}, {op: 'delete'},
    {op: 'stop', extra: true}, [click], null, {complete: true}, {...click, key: 'a'},
    {...click, x: 1}, {...click, y: 1}, {...click, x: -1}, {...click, y: 0.5}, {...click, x: '0'},
    {op: 'key', key: 'a', ctrl: true},
    ...['', ' ', 'ab', 'Enter', 'Control+A', 'a\n', '１', '中', 1, ['a']].map(key => ({op: 'key', key}))
  ]) {
    job.events = [start, call, read, finish(a)];
    await assert.rejects(choices.decide(frame), {code: 'harness-answer'});
  }
  for (const text of ['{"op":"submit","op":"stop"}', '{"op":"stop"}{"op":"stop"}']) {
    job.events = [start, call, read, {type: 'final', text}];
    await assert.rejects(choices.decide(frame), {code: 'harness-answer'});
  }
  for (const text of ['true', '{"complete":"false"}', '{"complete":false,"complete":true}',
    '{"complete":true,"op":"stop"}', '{"op":"stop"}']) {
    job.events = [start, call, read, {type: 'final', text}];
    await assert.rejects(choices.verify(frame), {code: 'harness-answer'});
  }
  job.events = [start, call, finish(click)];
  await assert.rejects(choices.decide(frame), {code: 'harness-protocol'});
  job.events = [start, call, read, call, read, finish({complete: true})];
  await assert.rejects(choices.verify(frame), {code: 'harness-protocol'});
});

test('cancel and timeout terminate the isolated child and clean its directory', {timeout: 5000}, async t => {
  const job = fake(t);
  job.wait = true;
  const controller = new AbortController();
  const running = adapter.decide(frame, {signal: controller.signal});
  controller.abort('private');
  await assert.rejects(running, {code: 'aborted', message: 'aborted'});
  assert.throws(() => process.kill(job.pid, 0), {code: 'ESRCH'});
  const timer = setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => timer(fn, ms === 60000 ? 10 : ms));
  await assert.rejects(adapter.verify(frame), {code: 'harness-timeout'});
  assert.throws(() => process.kill(job.pid, 0), {code: 'ESRCH'});
});

test('a target grant sees only the outgoing raster after preflight, before any file or decision',async t=>{
  const job=fake(t);
  const {image}=require('./raster.cjs');
  const png=image(16,12,()=>[32,80,100]);
  const sample={width:16,height:12,png,goal:'Select a draft entry'};
  const target=createTargetHarness({allowScreenshots:true});
  job.png=require('../highlight.cjs').plainScreenshot(png).png;
  const check=actual=>{
    assert.deepEqual(Object.keys(actual).sort(),['goal','height','png','width']);
    assert.equal(actual.goal,sample.goal);assert.deepEqual(actual.png,job.png);
    assert.deepEqual(fs.readdirSync(path.join(job.dirs.at(-1),'view')),[]);
  };
  for(const value of [false,undefined,1,'true']){
    await assert.rejects(target.decide(sample,{beforeSend:async frame=>{check(frame);return value;}}),
      {code:'screenshots-not-authorized'});
  }
  await assert.rejects(target.decide(sample,{beforeSend:frame=>{frame.png.fill(0);return true;}}),
    {code:'screenshots-not-authorized'});
  const ctl=new AbortController();
  await assert.rejects(target.decide(sample,{signal:ctl.signal,beforeSend:()=>{ctl.abort();return true;}}),
    {code:'aborted'});
  assert.equal(cp.spawn.mock.callCount(),0);
  job.events=[start,call,read,finish({op:'select',text:'One'})];
  assert.deepEqual(await target.decide(sample,{beforeSend:async frame=>{check(frame);return true;}}),
    {op:'select',text:'One'});
  assert.equal(cp.spawn.mock.callCount(),1);
});
