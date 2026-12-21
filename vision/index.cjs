'use strict';
const {connectVision,openStoredVision,createVisionRouter}=require('./example-harness.cjs');
const {clearStoredAgent}=require('./agent-store.cjs');
const {createPixelPage}=require('./pixel-web.cjs');
const {createPixelHarness,check:checkHarness}=require('./harness.cjs');
module.exports=Object.freeze({connectVision,openStoredVision,createVisionRouter,clearStoredAgent,
  createPixelPage,createPixelHarness,checkHarness});
