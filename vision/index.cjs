'use strict';
const {connectVision,openStoredVision,createVisionRouter,createTargetRouter}=require('./example-harness.cjs');
const {clearStoredAgent}=require('./agent-store.cjs');
const {createPixelPage}=require('./pixel-web.cjs');
const {createPixelHarness,createTargetHarness,check:checkHarness}=require('./harness.cjs');
const {createOCRTargets}=require('./target-ocr.cjs');
const {createSelectionRouter}=require('./target-router.cjs');
const {createWebTargets,createWebSelection}=require('./target-web.cjs');
module.exports=Object.freeze({connectVision,openStoredVision,createVisionRouter,clearStoredAgent,
  createPixelPage,createPixelHarness,checkHarness,createTargetRouter,createTargetHarness,createWebTargets,createOCRTargets,
  createSelectionRouter,createWebSelection});
