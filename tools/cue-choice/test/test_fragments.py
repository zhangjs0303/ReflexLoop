"""Transition learning, independent of fixture order, and paired browser regressions."""
import itertools
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from reflexloop_fragments import FragmentMemory
from reflexloop_routine import DraftRoutine
import test_menu_teacher as harness
if harness.async_playwright:
    from fragment_agent import PAGES, STEPS, data, expected, practice, sections, series
    from journey_agent import ROOT, allow, open_ticket


def teach(memory, order, i, local=()):
    memory.commit(order, local or [False]*len(order), {name:bytes([i])*32 for name in order})


class Fragments(unittest.TestCase):
    def test_all_three_teacher_histories_on_four_section_checklists(self):
        # Independent oracle groups observed transitions by the remaining set.
        names = "ABCD"
        orders = list(itertools.permutations(names))
        keys = [frozenset(s) for n in range(4) for s in itertools.combinations(names,n)]
        for paths in itertools.product(orders, repeat=3):
            m = FragmentMemory(names)
            observed = {}
            for j,path in enumerate(paths):
                teach(m,path,j)
                for k,name in enumerate(path):
                    observed.setdefault(frozenset(path[k:]), []).append(name)
            for done in keys:
                evidence = observed.get(frozenset(names)-done, [])
                target = evidence[0] if len(evidence)==3 and len(set(evidence))==1 else None
                self.assertEqual(m.lookup(sorted(done))[0], target)

    def test_repeated_data_never_promotes_or_renews_budget(self):
        m = FragmentMemory("ABC")
        for _ in range(6):
            teach(m,"ABC",1)
        self.assertEqual(m.lookup("A"), (None,"learning",1,0))
        teach(m,"ABC",2)
        teach(m,"ABC",3)
        for _ in range(5):
            teach(m,"ABC",4,[True]*3)
        self.assertEqual(m.lookup("A"), (None,"audit",3,5))
        teach(m,"ABC",1)
        self.assertFalse(m.supports("ABC"))
        teach(m,"ABC",5)
        self.assertTrue(m.supports("ABC"))

    def test_fork_is_sticky_but_independent_steps_remain_usable(self):
        m = FragmentMemory("ABCD")
        for i in range(3):
            teach(m,"ABCD",i)
        teach(m,"BACD",3)
        for i in range(4,12):
            teach(m,"ABCD",i)
        self.assertEqual(m.lookup("")[1], "branch")
        self.assertEqual(m.lookup("BA")[0], "C")
        self.assertFalse(m.supports("ABCD"))

    def test_corrupt_restore_and_fabricated_local_link_do_not_mutate_memory(self):
        m = FragmentMemory("ABCD")
        for i in range(3):
            teach(m,"ABCD",i)
        snapshot = m.export()
        for bad in [snapshot+snapshot, [[[],"A",[],2]], [[["A"],"A",["a"*64],0]],
                    [[[],None,["a"*64],0]], [[[],"B",["0"*64]*3,0]]]:
            with self.assertRaises(ValueError):
                m.restore(bad)
            self.assertEqual(m.export(),snapshot)
        with self.assertRaises(ValueError):
            teach(m,"ABDC",4,[True]*4)
        self.assertEqual(m.export(), snapshot)
        copy = FragmentMemory("DCBA")
        copy.restore(snapshot)
        self.assertTrue(copy.supports("ABCD"))

    def test_opt_in_needs_stepwise_observation_and_discovered_pages(self):
        for extra in (dict(learn_fragments=1), dict(learn_fragments=True,discover_pages=False),
                      dict(learn_fragments=True,discover_pages=True)):
            with self.assertRaises(ValueError):
                DraftRoutine(goal="G",steps={"A":("X",True),"B":("Y",True)},plan=harness.yes,
                             permit_step=harness.yes,verify_complete=harness.yes,record_route="https://a.test/r/{id}",
                             permit_navigation=harness.yes,scope="a",authority=lambda:"one",
                             approve=harness.yes,decide=harness.yes,reversible_draft=True,**extra)


@unittest.skipUnless(harness.async_playwright, "local Playwright required")
class FragmentBrowser(unittest.IsolatedAsyncioTestCase):
    async def test_new_node_child_per_ticket_and_same_actions(self):
        if sys.platform not in ("linux","darwin"):
            self.skipTest("POSIX vault")
        x = await practice(restart=True)
        self.assertEqual([len(r["asked"]) for r in x["whole"]],[14,14,14,14,7,7])
        self.assertEqual([len(r["asked"]) for r in x["fragments"]],[14,14,14,11,4,4])
        for r in x["fragments"][3:]:
            self.assertTrue(r["checkpoint"]["resumed"])
            self.assertEqual(r["order_source"],"mixed")
            self.assertEqual([d["local"] for d in r["fragments"]], [False]*2+[True]*3+[False]*2)
            self.assertEqual([d["remaining"] for d in r["fragments"] if d["local"]], [5,4,3])
            self.assertEqual([r["fragments"][i]["state"] for i in (0,5)], ["branch","branch"])

    async def test_navigation_denied_inside_fragment_cannot_click_or_continue(self):
        async with harness.async_playwright() as pw:
            browser = await pw.chromium.launch(headless=True)
            try:
                ctx = await browser.new_context(offline=True,service_workers="block")
                rows = await series(ctx,True,deny=True)
            finally:
                await browser.close()
        r = rows[-1]
        self.assertEqual((r["status"],r["reason"],r["stopped_at"]), ("inspect","navigation-denied","Carrier"))
        self.assertTrue(r["fragments"][-1]["local"])
        self.assertEqual([e[1] for e in r["events"] if e[0]=="page"],["Items","Address","Route"])
        self.assertEqual(r["grants"],["Items","Address","Route","Carrier"])


@unittest.skipUnless(harness.async_playwright and sys.platform in ("linux","darwin"), "offline CLI stub")
class FragmentHarness(unittest.IsolatedAsyncioTestCase):
    asyncSetUp = harness.MenuTeacher.asyncSetUp
    approve_image = harness.MenuTeacher.approve_image
    target = harness.MenuTeacher.target
    logs = harness.MenuTeacher.logs

    async def test_only_skipped_links_lose_uploads_under_shared_cap(self):
        self.answers = []
        for i in range(5):
            for j,name in enumerate(sections(i)):
                if i<3 or j not in (2,3,4):
                    self.answers.append(name)
                if i<4:
                    self.answers.append(expected(i,name))
        teacher = self.target(len(self.answers))
        async with DraftRoutine(goal="Prepare quote",steps=STEPS,record_route=ROOT,scope="offline",
                node=harness.OFFLINE,authority=lambda:"demo",reversible_draft=True,discover_pages=True,
                deepseek=teacher,allow_screenshots=True,navigate_from_image=True,learn_fragments=True,
                permit_step=harness.yes,permit_navigation=harness.yes,approve=allow,
                verify_complete=harness.yes) as runner:
            for i in range(5):
                page,key,_,events = await open_ticket(self.ctx,i,opaque=True,pages=PAGES,data=data)
                try:
                    r = await runner.run(page,record_id=key,reuse=True)
                finally:
                    await page.close()
                self.assertEqual((r["status"],len(events)),("done",15),r)
                self.assertEqual(r["teacher"]["grants"],[14,14,14,11,4][i])
                self.assertEqual([e["kind"] for e in r["teacher"]["events"]],["link","row"]*7)
                self.assertEqual([e[2] for e in events if e[0]=="select"],
                                 [expected(i,name) for name in sections(i)])
        self.assertEqual(teacher.remaining,0)
        self.assertEqual(len(self.logs()),len(self.answers))


@unittest.skipUnless(harness.async_playwright, "offline Playwright required")
class IncrementalAdapter(unittest.IsolatedAsyncioTestCase):
    async def test_mixed_order_is_not_transfer_authority_and_forced_teacher_can_reveal_a_fork(self):
        from test_site_transfer import SiteTransfer, B
        await SiteTransfer.asyncSetUp(self)
        self.page = None
        plans = []

        async def planner(goal, done, available):
            plans.append(tuple(done))
            return order[len(done)]

        async with SiteTransfer.session(self, plan=None, next_step=planner, learn_fragments=True) as runner:
            for i in range(4):
                order = (("Route","Carrier","Packaging") if i%2==0 else ("Carrier","Route","Packaging"))
                r, _, _ = await SiteTransfer.ticket(self, runner, i)
                self.assertEqual(r["status"], "done", r)
            self.assertEqual([d["local"] for d in r["fragments"]], [False,False,True])
            r, _, events = await SiteTransfer.ticket(self,runner,4,B)
            self.assertEqual((r["reason"], events), ("transfer-not-ready", []))

        async with SiteTransfer.session(self, plan=None, next_step=planner, learn_fragments=True) as runner:
            order = ("Route","Carrier","Packaging")
            for i in range(4):
                r, _, _ = await SiteTransfer.ticket(self, runner, i)
                self.assertEqual(r["status"], "done", r)
            self.assertTrue(r["transfer"]["ready"])
            plans.clear()
            r, _, _ = await SiteTransfer.ticket(self, runner, 4,B)
            self.assertEqual((r["status"],r["order_source"],plans), ("done","local",[]))
            order = ("Carrier","Route","Packaging")
            r, _, _ = await SiteTransfer.ticket(self,runner,4,reuse=False)
            self.assertEqual((r["status"], len(plans)), ("done",3), r)
            r, _, _ = await SiteTransfer.ticket(self,runner,5)
            self.assertEqual((r["status"], r["fragments"][0]["state"]), ("done","branch"), r)
            self.assertFalse(r["transfer"]["ready"])
