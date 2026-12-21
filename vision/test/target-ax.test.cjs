'use strict';
// Compile and exercise only pure geometry. Never create AX handles or a window.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {spawnSync}=require('node:child_process');
const source=join(__dirname,'..','TargetAccessibility.swift');

test('the AX example cannot discover apps, capture screens, prompt for trust or send actions',()=>{
  const swift=fs.readFileSync(source,'utf8');
  assert.doesNotMatch(swift,/AXUIElementCreate|AXIsProcessTrusted|AXUIElementPerform|AXUIElementSet|CGWindow|CGEvent|CGDisplay|NSWorkspace|NSRunningApplication|URLSession|Process\(|ScreenCaptureKit/);
});

test('AX bounds map to exact top-left image pixels and reject ambiguous geometry and labels',
  {skip:process.platform!=='darwin',timeout:120000},t=>{
    const dir=fs.mkdtempSync(join(tmpdir(),'reflexloop-target-ax-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const fixture=join(dir,'Geometry.swift'),bin=join(dir,'geometry');
    fs.writeFileSync(fixture,String.raw`
import Foundation

@main enum Geometry {
    static func main() throws {
        typealias Raster = TargetAccessibility.Raster
        typealias Pair = (String, CGRect)
        let bounds = CGRect(x:-320, y:75, width:300, height:200)
        let a = CGRect(x:-312, y:90, width:80, height:25)
        let b = CGRect(x:-312, y:115, width:80, height:25)
        let r = try Raster(bounds:bounds, width:300, height:200)
        let hi = try Raster(bounds:bounds, width:600, height:400)
        let one = try r.project([("中文: A",a),("B",b)])
        let two = try hi.project([("界",a.offsetBy(dx:0.5,dy:0.5))])
        func rejects(_ pairs: [Pair]) { precondition((try? r.project(pairs)) == nil) }
        rejects([])
        rejects([("a",a),("b",b.offsetBy(dx:0,dy:-1))])
        rejects([("a",a.offsetBy(dx:-9,dy:0))])
        rejects([("a",a.offsetBy(dx:0,dy:161))])
        rejects([("a",a.offsetBy(dx:0.5,dy:0))])
        rejects([("a",CGRect(x:-310,y:90,width:1,height:20))])
        rejects([("a",CGRect(x:-310,y:90,width:-10,height:20))])
        rejects([("a",CGRect(x:CGFloat.nan,y:90,width:10,height:20))])
        rejects([("a",a),("a",b)])
        rejects([("Ａ",a),("A",b)])
        rejects([("a  b",a),("a b",b)])
        for name in [""," A","B ","a\nb","a\u{200B}b","a\u{2029}b",String(repeating:"😀",count:129)] {
            rejects([(name,a)])
        }
        let first = try r.project([("é",a)])
        let other = try r.project([("e\u{301}",a)])
        precondition(first != other)
        for (w,h) in [(299,200),(300,201),(450,300),(0,0),(Int.max,200)] {
            precondition((try? Raster(bounds:bounds,width:w,height:h)) == nil)
        }
        precondition((try? Raster(bounds:bounds.offsetBy(dx:0.25,dy:0),width:600,height:400)) == nil)
        let data = try JSONEncoder().encode([one,two])
        print(String(decoding:data,as:UTF8.self))
    }
}`);
    const compile=spawnSync('/usr/bin/xcrun',['swiftc','-warnings-as-errors',source,fixture,'-o',bin],
      {encoding:'utf8',timeout:90000});
    assert.equal(compile.status,0,compile.stderr);
    const result=spawnSync(bin,[],{encoding:'utf8',timeout:5000});
    assert.equal(result.status,0,result.stderr);
    assert.deepEqual(JSON.parse(result.stdout),[
      [{text:'中文: A',x:8,y:15,width:80,height:25},{text:'B',x:8,y:40,width:80,height:25}],
      [{text:'界',x:17,y:31,width:160,height:50}]
    ]);
  });
