'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const os=require('node:os');
const {createMemory,parseMemory}=require('../src/tile-memory.cjs');
const corner={d:[-1,0],p:[0,-1],q:[0,-2]};
const straight={d:[0,1],p:[0,-1],q:[0,-2]};
const middle={d:[-1,0],p:[0,1],q:[0,-1]};
const record=(patterns=[corner])=>({version:1,scope:'reflexloop.match3',patterns});
const text=patterns=>JSON.stringify(record(patterns))+'\n';
async function fixture(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tile-memory-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  return {dir,file:path.join(dir,'local lesson.json')};
}

test('D4 transforms and reversed neighbors collapse but donor geometry and first orientation persist',()=>{
  const mem=createMemory(),all=[corner,straight,middle];
  for(const input of all){
    assert.equal(mem.learn([input]),1);
    for(const flip of [1,-1])for(const swap of [true,false])for(let turn=0;turn<4;turn++){
      const transform=([x,y])=>{
        y*=flip;
        for(let k=0;k<turn;++k)[x,y]=[-y,x];
        return [x,y];
      };
      const {d,p,q}=input;
      assert.equal(mem.learn([{d:transform(d),p:transform(swap?q:p),q:transform(swap?p:q),seed:1101}]),0);
    }
  }
  assert.deepEqual(mem.patterns(),all);
});

test('no alias, absolute coordinates, hidden data or invalid geometry enter memory even in mixed batches',()=>{
  const mem=createMemory(),input=structuredClone(corner);
  mem.learn([{...input,seed:1101}]);
  input.p[0]=8;mem.patterns()[0].q[1]=19;
  assert.deepEqual(mem.patterns(),[corner]);
  let calls=0;
  for(const wrong of [{...corner,d:[0,0]},{...corner,d:corner.p},{...corner,d:[1,1]},
    {...corner,q:[2,0]},{...corner,q:[0,0]},{...corner,q:[0,3]},
    {...corner,p:[0,-1.1]},{...corner,p:[0,1],q:[0,-2]},
    {...corner,q:corner.p},{...corner,d:[0,1,2]},{...corner,g:[3,5]},
    {...corner,seed:'private'},{...corner,get d(){calls++;return [1,0]}},
    {...corner,seed:1,image:'private'},{...corner,[Symbol('private')]:true},
    {...corner,p:[0,,]},Object.create(corner),null]){
    assert.throws(()=>mem.learn([middle,wrong]),{code:'TILE_FORMAT'});
    assert.deepEqual(mem.patterns(),[corner]);
  }
  assert.equal(calls,0);
  assert.equal(mem.learn([straight,{...middle,seed:undefined}]),2);
});

test('codec accepts only a versioned, private, canonical and deduplicated action list',()=>{
  assert.deepEqual(parseMemory(JSON.stringify(record(),null,2)),[corner]);
  assert.deepEqual(parseMemory(text([])),[]);
  for(const raw of ['',null,Buffer.from(text()),'null','[]','x'.repeat(4097),
    JSON.stringify({...record(),version:2}),JSON.stringify({...record(),scope:'other'}),
    JSON.stringify({...record(),board:'forbidden'}),text([{...corner,seed:2}]),text([corner,corner]),
    text([corner,{d:[0,-1],p:[1,0],q:[2,0]}]),text([corner,straight,middle,corner]),
    text().replace('"version":1','"version":0,"version":1'),text().replace('"d":','"d":0,"d":'),
    text().replace('"version":1','"version":1.000000000000000001')]){
    assert.throws(()=>parseMemory(raw),{code:'TILE_FORMAT'});
  }
});

test('fresh process state after save, load, clear and delete stays separate from the file',async t=>{
  const {dir,file}=await fixture(t),a=createMemory(),b=createMemory();
  a.learn([{...corner,seed:1234},straight]);
  assert.equal(await a.save(file),2);
  assert.equal((await fs.stat(file)).mode&0o777,0o600);
  assert.equal(await fs.readFile(file,'utf8'),text([corner,straight]));
  assert.deepEqual(b.patterns(),[]);
  assert.equal(await b.restore(file),2);
  assert.deepEqual(b.patterns(),[corner,straight]);
  assert.equal(b.clear(),2);
  assert.deepEqual(b.patterns(),[]);
  assert.equal(await b.restore(file),2);
  b.learn([middle]);assert.equal(await b.save(file),3);
  assert.equal(await b.remove(file),true);
  assert.equal(await b.remove(file),false);
  assert.deepEqual(b.patterns(),[corner,straight,middle]);
  assert.deepEqual(await fs.readdir(dir),[]);
  await assert.rejects(a.save(file),{code:'TILE_CHANGED'});
});

test('no unseen overwrite or delete and no clobber from another session',async t=>{
  const {file}=await fixture(t),a=createMemory(),b=createMemory();
  a.learn([corner]);await a.save(file);
  for(const op of ['save','remove'])await assert.rejects(b[op](file),{code:'TILE_LOAD_FIRST'});
  await b.restore(file);a.learn([middle]);await a.save(file);
  for(const op of ['save','remove'])await assert.rejects(b[op](file),{code:'TILE_CHANGED'});
  assert.equal(await fs.readFile(file,'utf8'),text([corner,middle]));
  // A distinct inode containing the exact same bytes is still a new owner.
  await fs.writeFile(file+'.other',text([corner,middle]),{mode:0o600});
  await fs.rename(file+'.other',file);
  for(const op of ['save','remove'])await assert.rejects(a[op](file),{code:'TILE_CHANGED'});
  assert.equal(await b.restore(file),2);
  assert.equal(await b.remove(file),true);
});

test('invalid, unsafe, missing, oversized and linked files do not replace live memory',async t=>{
  const {dir,file}=await fixture(t),a=createMemory();
  a.learn([middle]);
  await assert.rejects(a.restore(file),{code:'ENOENT'});
  await assert.rejects(a.save('relative.json'),{code:'TILE_UNSAFE'});
  await assert.rejects(a.save(path.join(dir,'missing','x')),{code:'ENOENT'});
  assert.deepEqual(await fs.readdir(dir),[]);
  for(const [bytes,mode] of [['{',0o600],['x'.repeat(4097),0o600],[text(),0o644]]){
    await fs.writeFile(file,bytes);await fs.chmod(file,mode);
    for(const op of ['restore','save','remove'])await assert.rejects(a[op](file));
    assert.equal(await fs.readFile(file,'utf8'),bytes);
    assert.deepEqual(a.patterns(),[middle]);await fs.unlink(file);
  }
  await fs.writeFile(file,text(),{mode:0o600});
  const sym=file+'.link',alias=path.join(dir,'nested');
  await fs.symlink(file,sym);await fs.symlink(dir,alias);
  for(const p of [sym,path.join(alias,path.basename(file))]){
    for(const op of ['restore','remove','save'])await assert.rejects(a[op](p),{code:'TILE_UNSAFE'});
  }
  await fs.link(file,file+'.hard');
  for(const op of ['restore','remove','save'])await assert.rejects(a[op](file),{code:'TILE_UNSAFE'});
  assert.equal(await fs.readFile(file,'utf8'),text());
  assert.deepEqual(a.patterns(),[middle]);
});

test('a competing writer cannot change the snapshot or steal a staging lock',async t=>{
  const {dir,file}=await fixture(t),a=createMemory(),b=createMemory();
  a.learn([corner]);b.learn([straight]);
  const writing=a.save(file);
  assert.throws(()=>a.learn([straight]),{code:'TILE_BUSY'});
  assert.throws(()=>a.clear(),{code:'TILE_BUSY'});
  await assert.rejects(a.remove(file),{code:'TILE_BUSY'});
  await writing;
  await b.restore(file);
  const outcomes=await Promise.allSettled([a.save(file),b.save(file)]);
  assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,1);
  assert.deepEqual(await fs.readdir(dir),[path.basename(file)]);
  await fs.mkdir(file+'.writing');
  await assert.rejects(a.remove(file),{code:'TILE_BUSY'});
  await assert.rejects(b.save(file),{code:'TILE_BUSY'});
  assert.equal(await fs.readFile(file,'utf8'),text());
});

test('a fresh Node process reads only the offsets and locates a rotated match in new pixel classes',async t=>{
  const {file}=await fixture(t),writer=createMemory();
  const vision=require('../examples/visual-transfer/vision.cjs');
  const board={geometry:{n:4},colors:Array.from({length:16},(_,i)=>i+30)};
  for(const i of [2,4,5])board.colors[i]=88;
  const cleared=structuredClone(board);
  cleared.lamp=0xd6ff3e;cleared.colors[2]=board.colors[6];
  for(const i of [4,5,6])cleared.colors[i]=0x242424;
  assert.equal(writer.learn(vision.extract(board,cleared,[1,3,2,3],101)),1);
  await writer.save(file);
  writer.clear();
  assert.equal(await fs.readFile(file,'utf8'),text());
  const source=`
    const bank=require(process.argv[1]).createMemory();
    const {find}=require(process.argv[2]);
    const pic={geometry:{n:4},colors:Array.from({length:16},(_,i)=>i+11)};
    for(const i of [0,5,9])pic.colors[i]=7;
    if(find(pic,bank.patterns())!==null)throw Error('warm start');
    bank.restore(process.argv[3]).then(()=>{
      process.stdout.write(JSON.stringify(find(pic,bank.patterns()).action));
    }).catch(()=>{process.exitCode=1});
  `;
  const output=require('node:child_process').execFileSync(process.execPath,[
    '-e',source,require.resolve('../src/tile-memory.cjs'),
    require.resolve('../examples/visual-transfer/vision.cjs'),file
  ],{encoding:'utf8',env:{},timeout:5000});
  assert.deepEqual(JSON.parse(output),[1,1,1,2]);
});
