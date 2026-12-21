'use strict';
// Typecheck the AX calls, exercise only pure logic with integer identities.
// No real handles, system permission prompts, windows, input or screenshots.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {spawnSync}=require('node:child_process');
const sources=['TargetAccessibility.swift','SelectionAccessibility.swift'].map(n=>join(__dirname,'..',n));

test('AX selection reader only uses caller-supplied handles and the existing target checks',()=>{
  const swift=fs.readFileSync(sources[1],'utf8');
  assert.match(swift,/TargetAccessibility\.read\(/);
  assert.doesNotMatch(swift,/AXUIElementCreate|AXIsProcessTrusted|AXUIElementPerform|AXUIElementSet|CGWindow|CGEvent|CGDisplay|NSWorkspace|NSRunningApplication|URLSession|Process\(|ScreenCaptureKit/);
});

test('selection transition needs a single fresh choice on unchanged controls and an unchanged grant',
  {skip:process.platform!=='darwin',timeout:120000},t=>{
    const dir=fs.mkdtempSync(join(tmpdir(),'reflexloop-selection-ax-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const fixture=join(dir,'SelectionTests.swift'),bin=join(dir,'logic');
    fs.writeFileSync(fixture,String.raw`
import Foundation

@main enum Check {
    static func main() throws {
        typealias AX = SelectionAccessibility
        typealias State = AX.State<Int>
        func reject<T>(_ body: @autoclosure () throws -> T) {
            do { _ = try body(); fatalError("expected rejection") } catch {}
        }
        for role in ["AXRow","AXRadioButton"] {
            let off = try AX.decode(kCFBooleanFalse,role:role)
            let on = try AX.decode(kCFBooleanTrue,role:role)
            precondition(!off && on)
            reject(try AX.decode("1" as NSString,role:role))
            reject(try AX.decode(NSNumber(value:2),role:role))
            reject(try AX.decode(NSNumber(value:-1),role:role))
            reject(try AX.decode(NSNumber(value:0.5),role:role))
            reject(try AX.decode(NSNumber(value:1.0),role:role))
        }
        reject(try AX.decode(NSNumber(value:1),role:"AXRow"))
        reject(try AX.decode(kCFBooleanTrue,role:"AXCheckBox"))
        let on = try AX.decode(NSNumber(value:1),role:"AXRadioButton")
        let off = try AX.decode(NSNumber(value:0),role:"AXRadioButton")
        precondition(on && !off)

        let area = CGRect(x:-20,y:10,width:300,height:120)
        let first = CGRect(x:0,y:16,width:100,height:40), second = first.offsetBy(dx:0,dy:44)
        let raster = try TargetAccessibility.Raster(bounds:area,width:600,height:240)
        let targets = try raster.project([("左",first),("é",second)])
        func snapshot(_ flags: [Bool] = [false,true], _ version: UInt64 = 8,
                      grant: UInt64 = 3, owner: [Int] = [10,20,30],
                      paths: [[Int]] = [[40,41],[50,51]], role: String = "AXRow",
                      labels: [AX.Target]? = nil, shift: Int = 0, w: Int = 600) throws -> State {
            try State(authority:grant,version:version,owner:owner,paths:paths,role:role,
                      bounds:area.offsetBy(dx:CGFloat(shift),dy:0),width:w,height:240,
                      targets:labels ?? targets,selected:flags)
        }
        for role in ["AXRow","AXRadioButton"] {
            let a = try snapshot([false,false],7,role:role), b = try snapshot(role:role)
            let got = try a.confirm(b,target:targets[1])
            precondition(got == targets[1] && b.selectedIndex == 1 && a.selectedIndex == nil)
            reject(try a.confirm(b,target:targets[0]))
            reject(try b.confirm(snapshot([false,true],9,role:role),target:targets[1]))
            reject(try b.confirm(snapshot([true,false],9,role:role),target:targets[0]))
        }
        reject(try snapshot([true,true]))
        reject(try snapshot([true]))
        reject(try snapshot(role:"AXButton"))
        reject(try snapshot(paths:[[40],[ ]]))
        let a = try snapshot([false,false],7)
        let changed = try raster.project([("右",first),("é",second)])
        let unicode = try raster.project([("左",first),("e\u{301}",second)])
        let moved = try raster.project([("左",first.offsetBy(dx:1,dy:0)),("é",second)])
        for b in try [
            snapshot([false,false]), snapshot([true,false]), snapshot([false,true],7),
            snapshot([false,true],9), snapshot(grant:4), snapshot(owner:[12,20,30]),
            snapshot(owner:[10,22,30]), snapshot(owner:[10,20,33]),
            snapshot(paths:[[40,42],[50,51]]), snapshot(paths:[[50,51],[40,41]]),
            snapshot(paths:[[40,41],[52,51]]), snapshot(role:"AXRadioButton"),
            snapshot(labels:changed), snapshot(labels:unicode), snapshot(labels:moved),
            snapshot(shift:1), snapshot(w:300)
        ] { reject(try a.confirm(b,target:targets[1])) }
        reject(try snapshot([false,false],.max).confirm(snapshot(),target:targets[1]))
        print("ok")
    }
}`);
    const build=spawnSync('/usr/bin/xcrun',['swiftc','-warnings-as-errors',...sources,fixture,'-o',bin],
      {encoding:'utf8',timeout:90000});
    assert.equal(build.status,0,build.stderr);
    const run=spawnSync(bin,[],{encoding:'utf8',timeout:5000});
    assert.equal(run.status,0,run.stderr);
    assert.equal(run.stdout.trim(),'ok');
  });
