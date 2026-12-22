'use strict';
// Use the adjacent source tree. No registry lookup or external tools.
// Public checkouts have vision/; in the full developer tree it is kit/.
const path=require('node:path');
const fs=require('node:fs');
const parent=path.resolve(__dirname,'../..');
const root=path.join(parent,fs.existsSync(path.join(parent,'vision'))?'vision':'kit');
const {rgbPlane,encodePlane}=require(path.join(root,'highlight.cjs'));
const {createGate,scope}=require(path.join(root,'stream.cjs'));
const {createAgentLoop}=require(path.join(root,'agent-loop.cjs'));
const {createOCRTargets}=require(path.join(root,'target-ocr.cjs'));
const {createWebTargets}=require(path.join(root,'target-web.cjs'));
const {createPixelPage}=require(path.join(root,'pixel-web.cjs'));
const {armDispatch}=require(path.join(root,'dispatch-window.cjs'));
const {createSwitchReader,createTargetHarness,check:checkHarness}=require(path.join(root,'harness.cjs'));
const {openJournalVault,clearJournalVault}=require(path.join(root,'vault.cjs'));
module.exports=Object.freeze({openJournalVault,clearJournalVault,rgbPlane,encodePlane,createGate,scope,createAgentLoop,armDispatch,createPixelPage,createWebTargets,createOCRTargets,
  createSwitchReader,createTargetHarness,checkHarness,
  fixture:()=>require(path.join(root,'test','visual-match.test.cjs'))});
