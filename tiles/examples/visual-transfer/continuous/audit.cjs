'use strict'

// Offline verifier only. Uses the original offline receipt checker for the
// pinned prompt and ordered local match. Never imports the game, recognizer,
// model adapter or runner. The source hashes bind the local execution protocol,
// not a remote server signature or proof of user identity.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {createHash} = require('node:crypto')
const {PNG} = require('pngjs')
const {verifyUse, checkTiming, shapeClass} = require('../audit.cjs')
const hex = x => createHash('sha256').update(x).digest('hex')
const VIEWS = {
  A: {n:7, x:236, y:184, s:88, colors:[0xff526d,0x43daff,0xd6ff3e,0xc28aff,0xffb343], seed:1101},
  B: {n:7, x:342, y:202, s:80, colors:[0x64f4bf,0xff853e,0x659fff,0xff67ce,0xffe845], seed:1201},
  C: {n:8, x:151, y:163, s:82, colors:[0xbb89ff,0xe2ff54,0xff5959,0x30e5ec,0xffad45], seed:1301},
}
const ORDER = ['A-base','A-skill','B-skill','B-base','C-base','C-skill']
const EMPTY = 0x242424
const READY = 0xdddddd, SELECTED = 0xffb343, CLEARED = 0xd6ff3e, REST = 0x44eecc, FAIL = 0xff4985
const MAX_MS = 180000
const axes = [[0,1],[1,0]]
const add = ([a,b],[x,y]) => [a+x,b+y]
const get = (board,[r,c]) => board[r-1]?.[c-1]
const copy = board => board.map(row => [...row])
const holes = board => board.flat().filter(c => c===EMPTY).length
function clear(board) {
  // Maximal same-colour segments, taking their union at intersections.
  const n = board.length, outcome = copy(board)
  for (const [dr,dc] of axes) for (let i=0;i<n;i++) {
    const row = k => i*dc+k*dr, col = k => i*dr+k*dc
    for (let start=0;start<n;) {
      let end = start+1
      const color = board[row(start)][col(start)]
      while (end<n && board[row(end)][col(end)]===color) end++
      if (end-start>=3) for (let k=start;k<end;k++) outcome[row(k)][col(k)]=EMPTY
      start = end
    }
  }
  return holes(outcome) ? outcome : null
}
function exchange(board, a, b) {
  if (get(board,a)===undefined || get(board,b)===undefined ||
      Math.abs(a[0]-b[0])+Math.abs(a[1]-b[1])!==1) return null
  const next = copy(board)
  next[a[0]-1][a[1]-1] = get(board,b)
  next[b[0]-1][b[1]-1] = get(board,a)
  return clear(next)
}
function playable(board) {
  return board.some((row,i) => row.some((_,j) => {
    const a=[i+1,j+1]
    return axes.some(dir => exchange(board,a,add(a,dir)))
  }))
}
const u32 = x => BigInt.asUintN(32,x)
function streams({n,seed,colors}) {
  // Rebuild the integer streams independently using BigInt.
  let dealState = BigInt(seed)
  const states = Array.from({length:n}, (_,i) => u32(dealState+BigInt(i+1)*2654435769n)||1n)
  function draw(i) {
    let v = states[i]
    v = u32(v ^ (v<<13n))
    v ^= v>>17n
    states[i] = u32(v ^ (v<<5n))
    return colors[Number((states[i]*5n)>>32n)]
  }
  function deal() {
    for (;;) {
      const board = []
      for (let r=0;r<n;r++) {
        const row = []
        for (let c=0;c<n;c++) {
          const choices = new Set(colors)
          if (c>=2 && row[c-1]===row[c-2]) choices.delete(row[c-1])
          if (r>=2 && board[r-1][c]===board[r-2][c]) choices.delete(board[r-1][c])
          dealState = u32(1664525n*dealState+1013904223n)
          row.push([...choices][Number((dealState*BigInt(choices.size))>>32n)])
        }
        board.push(row)
      }
      if (playable(board)) return board
    }
  }
  return {draw,deal}
}
function fall(board, draw) {
  const columns = board.map((_,j) => {
    const kept = board.map(row=>row[j]).filter(c=>c!==EMPTY)
    while (kept.length<board.length) kept.unshift(draw(j))
    return kept
  })
  return board.map((_,i)=>columns.map(col=>col[i]))
}
function result(board, clicks, rng) {
  let after = board
  const clears = []
  if (clicks.length===2) {
    let holesNow = exchange(board,...clicks)
    while (holesNow) {
      clears.push(holesNow)
      after = fall(holesNow,rng.draw)
      holesNow = clear(after)
    }
  }
  const redeal = !!clears.length && !playable(after)
  return {clears,after:redeal?rng.deal():after,redeal}
}

// A practice record contributes relative offsets if and only if the swap
// removed a support triple. Ties between supports use row-major order.
function observe(board, first, move, seed) {
  const seen = []
  for (const [g,d] of [move,[...move].reverse()]) {
    if (get(first,g)!==EMPTY) continue
    for (const [dr,dc] of axes) {
      const distances = [-1,1,-2,2].filter(k=>{
        const p = add(g,[k*dr,k*dc])
        return (p[0]!==d[0] || p[1]!==d[1]) &&
          get(first,p)===EMPTY && get(board,p)===get(board,d)
      })
      if (distances.length<2 || Math.abs(distances[0]-distances[1])>2) continue
      const [p,q] = distances.map(k => [dr?k:0,dc?k:0])
      const shape = {d:[d[0]-g[0],d[1]-g[1]],p,q,seed}
      shapeClass(shape)
      seen.push(shape)
    }
  }
  return seen
}
function learn(bank, seen) {
  const added = []
  const key = ({d,p,q}) => [d,p,q].flat().join(',')
  for (const shape of seen) if (!bank.some(old=>key(old)===key(shape))) {
    bank.push(shape)
    added.push(shape)
  }
  return added
}
function expand(patterns) {
  const expanded = []
  for (const {d,p,q,seed} of patterns) {
    for (const indices of [[1,2],[-2,1],[-1,-2],[2,-1],[1,-2],[2,1],[-1,2],[-2,-1]]) {
      const map = v => indices.map(j => v[Math.abs(j)-1]*Math.sign(j)||0)
      expanded.push({d:map(d),p:map(p),q:map(q),seed})
    }
  }
  return {patterns,expanded,hash:hex(json(patterns))}
}
// Screen reconstruction anchored once per paired opening. Every subsequent
// pixel must be accounted for by that static frame, an opening token crop,
// an empty tile, a selection border or a status light. This is a check on
// changed pixels, not a claim that screenshots prove all model inputs.
function reference(bytes,{x,y,n,s,colors}) {
  const opening=PNG.sync.read(bytes), tiles=new Map(), width=s-4
  for (let r=0;r<n;r++) for (let c=0;c<n;c++) {
    const cx=x+c*s, cy=y+r*s
    const key=opening.data.readUIntBE((cy*1000+cx)*4,3)
    if (tiles.has(key)) continue
    const tile=new PNG({width,height:width})
    PNG.bitblt(opening,tile,cx-width/2,cy-width/2,width,width,0,0)
    tiles.set(key,tile)
  }
  assert.deepEqual(new Set(tiles.keys()),new Set(colors))
  const empty=new PNG({width,height:width})
  empty.data.fill(Buffer.from([36,36,36,255]))
  tiles.set(EMPTY,empty)
  return (image,board,lamp,selection)=>{
    const expected={width:1000,height:850,data:Buffer.from(opening.data)}
    function fill(x,y,w,h,color) {
      const rgba=Buffer.alloc(4)
      rgba.writeUInt32BE(color*256+255)
      for(let j=y;j<y+h;j++) expected.data.fill(rgba,(j*1000+x)*4,(j*1000+x+w)*4)
    }
    fill(30,30,20,20,lamp)
    for(let i=0;i<n;i++)for(let j=0;j<n;j++){
      const left=x+j*s-width/2, top=y+i*s-width/2
      PNG.bitblt(tiles.get(board[i][j]),expected,0,0,width,width,left,top)
      if(selection?.[0]===i+1&&selection[1]===j+1){
        fill(left,top,width,3,SELECTED)
        fill(left,top+width-3,width,3,SELECTED)
        fill(left,top,3,width,SELECTED)
        fill(left+width-3,top,3,width,SELECTED)
      }
    }
    assert.ok(image.data.equals(expected.data),'unexplained screen pixels outside the expected changes')
  }
}
function inspectImage(bytes,{x,y,s,n},board,lamp,selection,verifyFrame) {
  const img = PNG.sync.read(bytes)
  assert.deepEqual([img.width,img.height],[1000,850])
  function color(x,y) {
    const idx = (y*img.width+x)*4
    assert.equal(img.data[idx+3],255)
    return img.data.readUIntBE(idx,3)
  }
  assert.equal(color(40,40),lamp,'status light')
  if (verifyFrame) verifyFrame(img,board,lamp,selection)
  for (let i=0;i<n;i++) for (let j=0;j<n;j++) {
    const cx=x+j*s, cy=y+i*s
    for (const dx of [-3,0,3]) for (const dy of [-3,0,3]) {
      assert.equal(color(cx+dx,cy+dy),board[i][j],'cell '+(i+1)+','+(j+1))
    }
    const offset=1-(s-4)/2
    const selected = selection?.[0]===i+1 && selection[1]===j+1
    assert.equal(color(cx+offset,cy+offset),selected?SELECTED:EMPTY,'selection box')
  }
}

const json = v => JSON.stringify(v,null,2)+'\n'
const readJSON = file => JSON.parse(fs.readFileSync(file,'utf8'))
const readLamp = bytes => {
  const image=PNG.sync.read(bytes)
  assert.deepEqual([image.width,image.height],[1000,850])
  return image.data.readUIntBE((image.width*40+40)*4,3)
}
function clock(...xs) {
  for (const [i,x] of xs.entries()) assert.ok(Number.isFinite(x) && x >= (xs[i-1]??0),'invalid or reversed timestamp')
}
function decision(row, board, bank, arm) {
  const h = row.harness
  assert.equal(row.bankSha,hex(json(bank)),'wrong prior experience')
  assert.equal(row.blocked,!!(h && !h.imageRead && h.exit!==0 && h.reason!=='TIMEOUT'))
  if (row.source==='limit') {
    assert.ok(row.seenMs>=MAX_MS-1)
    for (const item of [h,row.pattern,row.action]) assert.equal(item,null)
    return
  }
  const frozen = expand(bank)
  verifyUse({...row,arm,mh:row.bankSha},board,frozen)
  if (row.source==='model') {
    assert.ok(h && h.ms>0)
    assert.ok(h.ms<=row.decisionMs-row.seenMs)
    if (row.action!==null) {
      assert.equal(h.reason,'OK')
      assert.ok(h.finalMs<=Math.min(60000,MAX_MS-row.seenMs),'late answer cannot authorize a move')
      assert.equal(h.imageRead,true)
      assert.equal(h.imageError,undefined)
      assert.ok(h.steps>=1)
      assert.ok(h.firstStepMs>=h.startupMs && h.firstStepMs<=h.imageAtMs)
    }
  }
  if (row.blocked) {
    assert.equal(h.imageSha,row.sha)
    assert.deepEqual(row.clicks,[])
    assert.equal(row.action,null)
    assert.equal(row.ok,false)
    return
  }
  // Reuse the independent pinned prompt, receipt and time checks. The old
  // verifier uses relative clocks and reads only entries of this projection.
  checkTiming({
    ...row,arm,perceptionMs:row.seenMs-row.startMs,decisionMs:row.decisionMs-row.startMs,
    learnMs:0,penaltyMs:row.ms,modelMs:h?.ms??0,startupMs:h?.startupMs??0,
  },frozen)
}
function verifyClicks(row,view) {
  const {n,s,x,y}=view, a=row.action
  if (a!==null) assert.ok(Array.isArray(a) && a.length===4 && a.every(Number.isInteger))
  const legal = a && a.every(i=>i>=1 && i<=n)
  assert.ok(row.clicks.length<=2)
  if (!legal) assert.equal(row.clicks.length,0)
  else if (row.endMs<MAX_MS) assert.equal(row.clicks.length,2,'unexecuted decision')
  return row.clicks.map((c,i) => {
    const [r,k]=a.slice(2*i,2*i+2)
    assert.deepEqual([c.x,c.y],[x+(k-1)*s,y+(r-1)*s],'unexpected mouse destination')
    return [r,k]
  })
}
function inspectStep(row, ctx) {
  const {view,bank,arm,variant,dir,board,previous,rng,files}=ctx
  const prefix = String(row.id).padStart(2,'0')+'-'
  function read(name) {
    const filename=prefix+name
    assert.ok(files.delete(filename),'missing or reused '+filename)
    return fs.readFileSync(path.join(dir,filename))
  }
  assert.deepEqual(JSON.parse(read('step.json')),row,'step receipt changed')
  const {n,x,y,s}=view
  assert.deepEqual(row.geometry,{n,x,y,s},'geometry')
  const pre=read('before.png'),post=read('after.png')
  assert.equal(row.sha,hex(pre),'before digest')
  assert.equal(row.afterSha,hex(post),'after digest')
  if (previous) assert.equal(row.sha,previous.afterSha,'next screen discontinuity')
  const lamp=previous?readLamp(pre):READY
  assert.ok([READY,REST,FAIL].includes(lamp))
  if(!previous) ctx.verifyFrame=reference(pre,view)
  const check=(bytes,b,light,pick)=>inspectImage(bytes,view,b,light,pick,ctx.verifyFrame)
  check(pre,board,lamp)
  const deadline = row.endMs>=MAX_MS
  clock(previous?.endMs??0,row.startMs,row.seenMs,row.decisionMs,
    ...row.clicks.map(c=>c.ms),...row.clears.map(c=>c.ms),row.settledMs,row.endMs)
  assert.ok(row.startMs<MAX_MS)
  assert.equal(row.ms,row.endMs-row.startMs)
  clock(row.learnMs,row.endMs-row.settledMs)
  if (variant!=='A'||(!row.ok&&!deadline)) assert.equal(row.learnMs,0)
  decision(row,board,bank,arm)
  // verifyUse has already enforced first-match order. Identify the original
  // A pattern responsible for this particular match, before appending any.
  const donor=row.source==='local' ? 1+bank.findIndex(shape =>
    expand([shape]).expanded.some(test=> ['d','p','q'].every(k =>
      test[k][0]===row.pattern[k][0] && test[k][1]===row.pattern[k][1]))) : null
  if (row.source==='local') assert.ok(donor>0)
  const move=verifyClicks(row,view)
  if (move.length) check(read('selected.png'),board,SELECTED,move[0])
  const sim=result(board,move,rng)
  const status=readLamp(post)
  let incomplete=false
  if (!move.length) {
    assert.equal(row.afterSha,row.sha,'no-click attempt changed pixels')
  } else if (move.length===2 && (status===REST||status===FAIL)) {
    check(post,sim.after,sim.clears.length?REST:FAIL)
  } else {
    // A time limit can leave the last two-click animation or single selection
    // incomplete. Never count unobserved future cascades or an unfinished hand.
    assert.ok(deadline && [0x555555,CLEARED,SELECTED].includes(status))
    incomplete=true
  }
  if (!incomplete) assert.equal(row.clears.length,sim.clears.length,'missing or surplus cascade')
  assert.ok(row.clears.length<=sim.clears.length)
  let count=0
  for (const [i,receipt] of row.clears.entries()) {
    const name='clear'+(i?'-'+(i+1):'')
    assert.equal(receipt.name,name)
    const img=read(name+'.png')
    assert.equal(receipt.sha,hex(img),'clear digest')
    check(img,sim.clears[i],CLEARED)
    assert.equal(receipt.count,holes(sim.clears[i]),'incorrect removal count')
    count+=receipt.count
  }
  assert.equal(row.cleared,count)
  const complete=!!sim.clears.length && !incomplete && row.endMs<=MAX_MS
  assert.equal(row.ok,complete,'success flag')
  if (complete && variant==='A') {
    const fresh=observe(board,sim.clears[0],move,view.seed)
    assert.deepEqual(row.learned,learn(bank,fresh),'experience differs from first observed removal')
  } else assert.deepEqual(row.learned,[],'spurious learning')
  ctx.board=sim.after
  ctx.previous=row
  return {screens:1+Number(!incomplete)+Number(!!move.length)+row.clears.length,donor,redeal:!incomplete && sim.redeal, incomplete, rejected:move.length===2 && status===FAIL}
}

const sum = xs => xs.reduce((a,b)=>a+b,0)
function totals(games) {
  const rows = games.flatMap(g=>g.rows)
  const first = rows.find(t=>t.clicks.length)
  const count = fn => rows.filter(fn).length
  const total = fn => sum(rows.map(fn))
  const ms = sum(games.map(g=>g.ms))
  const startupMs=total(t=>t.harness?.startupMs??0)
  const take = rows.filter(t=>t.ok)
  return {
    fullFrameChecks:total(t=>t.screens??0),
    done:games.every(g=>g.done),ms,attempts:rows.length,successes:take.length,failures:rows.length-take.length,
    rejected:count(t=>t.rejected),localMisclicks:count(t=>t.rejected&&t.source==='local'),
    unfinishedAnimations:count(t=>t.incomplete),
    modelRequests:count(t=>t.source==='model'),imageReads:count(t=>t.harness?.imageRead),
    missingImageActions:count(t=>t.source==='model'&&t.action&&!t.harness?.imageRead),
    modelTimeouts:count(t=>t.harness?.reason==='TIMEOUT'),
    localSuccesses:count(t=>t.source==='local'&&t.ok),
    localFailures:count(t=>t.source==='local'&&!t.ok),
    patternUses:Object.fromEntries([...new Set(rows.map(t=>t.donor).filter(Boolean))]
      .map(k=>[k,count(t=>t.donor===k)])),
    cleared:total(t=>t.cleared),primaryCleared:total(t=>t.clears[0]?.count??0),
    extraCascades:total(t=>Math.max(0,t.clears.length-1)),redeals:count(t=>t.redeal),
    decisionMs:total(t=>t.decisionMs-t.startMs),modelMs:total(t=>t.harness?.ms??0),
    mouseMs:total(t=>t.clicks.length?t.clicks.at(-1).ms-t.decisionMs:0),
    postClickToReceiptMs:total(t=>t.clicks.length?t.settledMs-t.clicks.at(-1).ms:0),
    afterDecisionMs:total(t=>t.endMs-t.decisionMs),interTurnAndOpeningMs:ms-total(t=>t.ms),
    failedAttemptMs:total(t=>t.ok?0:t.ms),startupMs,withoutStartupMs:ms-startupMs,
    learnMs:total(t=>t.learnMs),
    ...(games.length===1?{
      firstClickMs:first?.clicks[0].ms??null,firstSuccessMs:take[0]?.endMs??null,
      successMs:take.map(t=>t.endMs),readyReceiptMs:take.map(t=>t.settledMs),
      tilesPerSuccess:take.map(t=>t.cleared),patternsAtStart:games[0].patternsBefore.length,
      patternsAtEnd:games[0].patternsAfter.length,
      modelAttempts:rows.filter(t=>t.source==='model').map(t=>t.id),
      failedAttempts:rows.filter(t=>!t.ok).map(t=>t.id),
    }:{}),
  }
}
function game(root,key,banks) {
  const dir=path.join(root,key), [variant,arm]=key.split('-'), view=VIEWS[variant]
  const g=readJSON(path.join(dir,'game.json'))
  assert.deepEqual([g.arm,g.variant,g.seed,g.goal,g.stop,g.attempts],[arm,variant,view.seed,10,MAX_MS,20])
  assert.ok(g.rows.length>0 && g.rows.length<=20)
  const bank=banks[arm]
  assert.deepEqual(g.patternsBefore,bank,'loaded experience')
  const files=new Set(fs.readdirSync(dir).filter(k=>/^\d+-/.test(k)))
  const rng=streams(view),ctx={dir,view,arm,variant,bank,rng,board:rng.deal(),previous:null,files}
  const rows=[]
  let successes=0
  for (const [i,row] of g.rows.entries()) {
    assert.ok(successes<10 && !ctx.previous?.blocked,'continued past terminal event')
    assert.equal(row.id,i+1)
    try {rows.push({...row,...inspectStep(row,ctx)})}
    catch(error){throw new Error(key+' step '+(i+1)+' audit failed',{cause:error})}
    successes+=+row.ok
  }
  assert.deepEqual([...files],[],'orphan receipts')
  assert.deepEqual(g.patternsAfter,bank,'final experience')
  assert.equal(g.successes,successes)
  assert.equal(g.done,successes===10)
  assert.equal(!!g.blocked,ctx.previous.blocked)
  assert.equal(g.ms,ctx.previous.endMs)
  assert.ok(g.done || g.blocked || rows.length===20 || g.ms>=MAX_MS,'premature stop')
  assert.equal(fs.readFileSync(path.join(dir,'window.webm')).readUInt32BE(0),0x1a45dfa3)
  if (!g.blocked) assert.equal(fs.readFileSync(path.join(root,arm+'-frozen.json'),'utf8'),json(bank),'frozen bank mismatch')
  return {...g,rows}
}
function manifest(meta) {
  const spec=ORDER.map(k=>{
    const [v,arm]=k.split('-')
    return [v,VIEWS[v].seed,arm]
  })
  assert.deepEqual(meta.spec,spec,'precommitted schedule')
  assert.deepEqual([meta.goal,meta.stop,meta.attempts],[10,MAX_MS,20])
  const names=['../research_contract.md','../harness.cjs','../vision.cjs','../screen-only.yml','scene.cjs','run.cjs']
  const hashes=Object.fromEntries(names.map(name=>[name,hex(fs.readFileSync(path.join(__dirname,name)))]))
  assert.deepEqual(meta.signature,hashes,'contract, executable or config changed')
  assert.deepEqual(meta.profile,{version:'0.3.0-rc.2',provider:'deepseek-account',model:'deepseek-flash',
    profile:'headless',patch:hashes['../screen-only.yml']},'unrecognized model profile')
}
function verdict(games,base,skill) {
  const faster = base.done && skill.done && !base.missingImageActions && !skill.missingImageActions &&
    !skill.localMisclicks && skill.ms<base.ms
  const transfer = faster && ['B','C'].every(v=>games[v+'-skill'].ms<games[v+'-base'].ms &&
    games[v+'-skill'].localSuccesses>0)
  return {faster,transfer}
}
function audit(root=path.join(__dirname,'records'),partial=false) {
  const canonical=path.join(root,'manifest.json')
  manifest(readJSON(canonical))
  assert.equal(hex(fs.readFileSync(canonical)),
    'a29c0c4f8ae67f00820b8bc7d556d18cbde6e53c7d97e32913bd44bc1c3aca9f','unexpected run manifest')
  const banks={base:[],skill:[]},games={}, detail=[], paired={}
  for (const key of ORDER) {
    const dir=path.join(root,key)
    if (partial && !fs.existsSync(path.join(dir,'window.webm'))) break
    const g=game(root,key,banks)
    const v=g.variant, first=fs.readFileSync(path.join(dir,'01-before.png'))
    if (paired[v]) assert.ok(paired[v].equals(first),'different opening PNGs '+v)
    else paired[v]=first
    games[key]=totals([g])
    detail.push(g)
    if (g.blocked && partial) break
    assert.ok(!g.blocked,'blocked Harness')
  }
  if (partial) return {scope:'prefix only',games}
  const extra=fs.readdirSync(root,{withFileTypes:true}).filter(d=>d.isDirectory()&&!ORDER.includes(d.name))
  assert.deepEqual(extra,[],'unexpected extra game directory')
  assert.deepEqual(readJSON(path.join(root,'finished.json')),{completedGames:6})
  const group = arm => totals(detail.filter(g=>g.arm===arm))
  const base=group('base'), skill=group('skill')
  return {games,base,skill,deltaMs:base.ms-skill.ms,
    deltaWithoutStartupMs:base.withoutStartupMs-skill.withoutStartupMs,
    sameOpeningPNGs:Object.keys(paired),...verdict(games,base,skill)}
}
module.exports={audit,manifest,reference,inspectStep,inspectImage,decision,verifyClicks,verdict,totals,
  VIEWS,EMPTY,clear,exchange,streams,fall,result,observe,learn,expand}
if(require.main===module) {
  const args=process.argv.slice(2),root=args.find(x=>x!=='--partial')
  console.log(JSON.stringify(audit(root?path.resolve(root):undefined,args.includes('--partial')),null,2))
}
