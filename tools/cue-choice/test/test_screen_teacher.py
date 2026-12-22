"""Verify the real bridge with synthetic responses at the CLI boundary."""
import asyncio
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from test_screen_source import Sheet
from test_switch_bridge import Host, ROOT
from reflexloop_switch import DeepSeekScreens, ScreenSource, SwitchSession

NODE = "/nonexistent/only-use-offline-stub"


def select(label):
    return dict(op="select", text=label)


def state(label, on):
    return dict(op="observed", text=label, on=on)


class ScreensTeacher(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name)/"log.jsonl"
        self.records = []
        self.replies = [select("BASS"), state("BASS",False), state("BASS",True)]
        self.host, self.sheet = Host(), Sheet()
        real = asyncio.create_subprocess_exec
        async def replace(executable,*args,**kwargs):
            if executable == NODE:
                self.assertEqual(args, (str(ROOT/"switch-port.cjs"),))
                kwargs["env"].update(REFLEX_TEST_LOG=str(self.path), REFLEX_TEST_REPLIES=json.dumps(self.replies))
                return await real("node", "--require", str(ROOT/"test"/"screen-harness-stub.cjs"),*args,**kwargs)
            self.assertFalse(any(str(a).endswith("switch-port.cjs") for a in args))
            return await real(executable,*args,**kwargs)
        patched = patch.object(asyncio,"create_subprocess_exec",replace)
        patched.start()
        self.addCleanup(patched.stop)

    def calls(self):
        if not self.path.exists():
            return []
        return [d for d in map(json.loads,self.path.read_text().splitlines()) if d["type"]=="request"]

    async def allow(self,role,png,goal):
        self.records.append((role,hashlib.sha256(png).hexdigest(),goal))
        return True

    def teacher(self,limit=3,authorize=None):
        return DeepSeekScreens(allow_upload=True, max_calls=limit, authorize_upload=authorize or self.allow)

    def session(self,teacher):
        h,t=self.host,self.sheet
        source=ScreenSource(snapshot=lambda:t.intent, capture=t.capture,columns=["Name","Value"],
                            recognize=t.recognize,approve=t.approve)
        return SwitchSession(node=NODE, authority=lambda:h.owner, visit=lambda:h.visit,
                             capture=h.capture, recognize=h.recognize, act=h.act, permit=h.permit,
                             exclusive_reversible=True,row_source=source,deepseek=teacher)

    async def test_blind_prompts_and_exact_granted_rasters(self):
        teacher = self.teacher()
        async with self.session(teacher) as session:
            result=await session.run_rows()
        self.assertEqual(result["status"],"changed",result)
        self.assertEqual(teacher.grants,3)
        self.assertEqual(self.sheet.chosen,[])
        self.assertEqual(self.host.reads,0)
        self.assertEqual(len(self.host.clicks),1)
        self.assertEqual([e["outcome"] for e in result["harness"]],["select","observed","observed"])
        calls=self.calls()
        self.assertEqual([r[1] for r in self.records],[c["hash"] for c in calls])
        self.assertEqual([(r[0],r[2]) for r in self.records],
                         [("sheet","smallest"),("switch","BASS"),("switch","BASS")])
        self.assertNotIn("BASS",calls[0]["prompt"])
        self.assertIn("smallest",calls[0]["prompt"])
        self.assertNotIn("smallest",calls[1]["prompt"])
        self.assertIn("BASS",calls[1]["prompt"])
        self.assertEqual(calls[1]["prompt"],calls[2]["prompt"])
        self.assertNotEqual(calls[1]["hash"],calls[2]["hash"])
        self.assertEqual(len({c["view"] for c in calls}),3)
        self.assertTrue(all(not Path(c["view"]).exists() for c in calls))



    async def test_deny_and_stale_images_never_start_inference(self):
        for mode in ("deny","truthy","source","account","profile"):
            with self.subTest(mode=mode):
                self.host,self.sheet=Host(),Sheet()
                if mode=="profile":
                    self.replies=["profile-error"]
                async def authorize(role,png,goal):
                    if mode=="source":
                        self.sheet.fault=self.sheet.captures+1
                    if mode=="account":
                        self.host.owner="other"
                    return {"deny":False,"truthy":1}.get(mode,True)
                teacher=self.teacher(authorize=authorize)
                async with self.session(teacher) as session:
                    r=await session.run_rows()
                    self.assertEqual(r["status"],"handoff",r)
                self.assertEqual((self.calls(),teacher.grants,self.host.clicks),([],0,[]))

    async def test_target_change_during_upload_approval_prevents_state_request(self):
        async def approve(role, png, goal):
            if role == "switch":
                self.host.version += 1
            return True
        teacher=self.teacher(authorize=approve)
        async with self.session(teacher) as session:
            out=await session.run_rows()
        self.assertEqual(out["status"],"handoff",out)
        self.assertEqual((len(self.calls()),teacher.grants,self.host.clicks),(1,1,[]))
        self.assertTrue(out["closed"])

    async def test_no_budget_cannot_be_bypassed_by_reopening_session(self):
        teacher=self.teacher(1)
        for _ in range(2):
            async with self.session(teacher) as session:
                out=await session.run_rows()
            self.assertEqual(out["status"],"handoff",out)
        self.assertEqual((len(self.calls()),teacher.remaining,self.host.clicks),(1,0,[]))

    async def test_no_first_state_read_when_pair_exceeds_budget(self):
        teacher=self.teacher(2)
        async with self.session(teacher) as session:
            out=await session.run_rows()
            self.assertEqual(out["status"],"handoff",out)
            self.assertEqual(out["uploads"][-1]["reason"],"budget")
        self.assertEqual((teacher.grants,len(self.calls()),self.host.clicks),(1,1,[]))

    async def test_no_automatic_retry_after_click_if_upload_declined_or_wrong_state(self):
        for decline in (True,False):
            with self.subTest(decline=decline):
                self.host,self.sheet=Host(),Sheet()
                self.replies[-1]=state("BASS",False)
                async def authorize(role,png,goal):
                    return not (decline and self.host.clicks)
                teacher=self.teacher(authorize=authorize)
                async with self.session(teacher) as session:
                    out=await session.run_rows()
                self.assertEqual(out["status"],"inspect",out)
                self.assertEqual(len(self.host.clicks),1)
                self.assertTrue(out["closed"])
                self.assertEqual(teacher.grants,2 if decline else 3)

    async def test_unknown_label_action_duplicate_key_or_stop_refused(self):
        for invalid in (select("OTHER"),dict(op="stop"),dict(op="click",x=1,y=1),
                        '{"op":"select","text":"BASS","text":"BASS"}'):
            with self.subTest(reply=invalid):
                self.host,self.sheet=Host(),Sheet()
                self.replies=[invalid]
                teacher=self.teacher()
                async with self.session(teacher) as session:
                    out=await session.run_rows()
                self.assertEqual(out["status"],"handoff",out)
                self.assertEqual((len(self.host.clicks),teacher.grants),(0,1))
                self.assertFalse(self.sheet.checked)

    async def test_deadline_stops_detached_worker(self):
        self.replies=["stall"]
        teacher=self.teacher()
        async with self.session(teacher) as session:
            out=await session.run_rows(timeout_ms=1200)
        self.assertFalse(self.host.clicks)
        self.assertTrue(out["closed"] or out.get("pendingHost"))
        self.assertEqual(teacher.grants,1)
        [call]=self.calls()
        with self.assertRaises(ProcessLookupError):
            os.kill(call["pid"],0)
        self.assertFalse(Path(call["view"]).exists())

    async def test_constructor_rejects_mixed_or_implicit_teachers(self):
        with self.assertRaises(ValueError):
            DeepSeekScreens(max_calls=1,authorize_upload=self.allow)
        with self.assertRaises(ValueError):
            self.teacher(True)
        with self.assertRaises(ValueError):
            self.host.session(row_source=self.sheet.source(),deepseek=self.teacher())
        with self.assertRaises(ValueError):
            self.session(None)
        async with self.session(self.teacher()) as session:
            with self.assertRaises(ValueError):
                await session.set("BASS",True)
        self.assertFalse(self.calls())

    @unittest.skipUnless(sys.platform=="darwin" and importlib.util.find_spec("playwright"),
                         "Apple Vision and headless Chromium")
    async def test_ten_requests_production_routing_with_stubbed_cli(self):
        from row_practice import practice
        # Test-only provider transcript. The learner receives none of it ahead of time.
        self.replies=[]
        for label,before in (("API",False),("API",True),("VPN",False),("DNS",False)):
            self.replies += [select(label),state(label,before),state(label,True)]
        self.replies += [select("TLS"),select("Blue")]
        teacher=self.teacher(14)
        records=await practice(screen=True,deepseek=teacher,node=NODE)
        self.assertTrue(all(r["passed"] for r in records))
        self.assertEqual([r["teacherChoices"] for r in records],[1,1,1,1,1,0,0,1,0,0])
        self.assertEqual([r["stateReads"] for r in records],[2,2,2,2,0,0,0,0,0,0])
        self.assertEqual([r["step"] for r in records if not r["result"]["harness"]],[6,7,9,10])
        self.assertEqual(len(self.calls()),14)
        self.assertEqual(len(self.records),14)
        self.assertEqual((teacher.remaining,records[-1]["result"]["remaining"]),(0,0))
        self.assertEqual(sum(len(r["events"]) for r in records),8)
        self.assertEqual([r[1] for r in self.records],[c["hash"] for c in self.calls()])


    @unittest.skipUnless(sys.platform=="darwin" and importlib.util.find_spec("playwright"),
                         "Apple Vision and headless Chromium")
    async def test_matched_asks_use_same_images_and_authorizations(self):
        from row_practice import practice
        from compare_rows import compare
        from copy import deepcopy
        script=[("API",False),("API",True),("VPN",False),("DNS",False),("TLS",True),
                ("Mail",False),("Gray",False),("Blue",False),("Mint",False),("Chat",False)]
        traces=[]
        for direct in (True,False):
            self.replies=[]
            for step,(label,before) in enumerate(script,1):
                if direct or step in (1,2,3,4,5,8):
                    self.replies.append(select(label))
                if direct or step<=4:
                    self.replies.extend([state(label,before),state(label,True)])
            teacher=self.teacher(30)
            rows=await practice(screen=True,deepseek=teacher,node=NODE,always_ask=direct)
            self.assertEqual(teacher.grants,30 if direct else 14)
            traces.append(rows)
        summary=compare(*traces)
        self.assertEqual(summary["alwaysAsk"]["teacherChoices"],10)
        self.assertEqual(summary["alwaysAsk"]["stateReads"],20)
        self.assertEqual(summary["reuse"]["noTeacher"],[6,7,9,10])
        self.assertFalse(summary["liveInferenceVerified"])
        self.assertEqual(len(self.calls()),44)
        # The first four steps use three requests each. After that only
        # step 5 and step 8 request the row label. Match even the outbound
        # normalized image and the exact CLI instruction at shared calls.
        shared = [*range(12),12,21]
        self.assertEqual([self.records[i] for i in shared],self.records[30:])
        prompts = [c["prompt"] for c in self.calls()]
        self.assertEqual([prompts[i] for i in shared],prompts[30:])
        self.assertEqual([r[1] for r in self.records],[c["hash"] for c in self.calls()])
        for key in ("instruction","label","grant"):
            with self.subTest(shared_error=key):
                left,right=deepcopy(traces)
                for trace in (left,right):
                    if key=="instruction":
                        trace[7][key]=trace[6][key]
                    elif key=="label":
                        trace[7][key]=trace[7]["events"][0]["text"]="Gray"
                    else:
                        trace[7]["actionChecks"][1]="0"*64
                with self.assertRaises(ValueError):
                    compare(left,right)
        for key in ("source","before","dispatch","after","events","actionChecks","harness","mode","missing"):
            with self.subTest(key=key):
                left,right=deepcopy(traces)
                if key=="missing":
                    left.pop()
                elif key=="events":
                    right[5]["events"][0]["x"]+=1
                elif key=="actionChecks":
                    right[5]["actionChecks"][0]="0"*64
                elif key=="mode":
                    right[5]["settings"]["reuseParts"]=True
                elif key=="harness":
                    left[5]["result"]["harness"].pop()
                else:
                    right[5]["frames"][key]="0"*64
                with self.assertRaises(ValueError):
                    compare(left,right)

    async def test_reject_conflicting_control_flags_before_reading_task(self):
        h,t=self.host,self.sheet
        async with h.session(row_source=t.source(),always_ask=True,node=NODE) as session:
            for opts in (dict(allow_local=True),dict(reuse_choice=True)):
                with self.assertRaises(ValueError):
                    await session.run_rows(**opts)
            self.assertEqual((t.captures,h.clicks),(0,[]))
        with self.assertRaises(ValueError):
            h.session(always_ask=True)


if __name__ == "__main__":
    unittest.main()
