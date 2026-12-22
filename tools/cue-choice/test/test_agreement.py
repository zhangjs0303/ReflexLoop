"""Independent, finite checks of type-preserving action agreement."""
from itertools import permutations, product
from pathlib import Path
import sys
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from reflexloop_agreement import unanimous, AlignmentError


def proposal(kinds, matrix, op="max", flag=None):
    old = ["Label", "Action"] + ["f"+str(i) for i in range(len(kinds))]
    new = ["项目", "预览"] + ["x"+str(i) for i in range(len(kinds))]
    fields = [dict(column=name,kind=t) for name,t in zip(old[2:],kinds,strict=True)]
    view = dict(ok=True,mapping=dict(labelColumn=new[0],checkColumn=new[1]),
                rows=[dict(text=f"item{i}",values=dict(zip(new[2:],row,strict=True)))
                      for i,row in enumerate(matrix)])
    rule = dict(op=op)
    if op != "only":
        rule["key"] = "f0"
    if flag is not None:
        rule["where"] = dict(key="f"+str(kinds.index("flag")),value=flag)
    return unanimous(old,fields,rule,view,new)


class Agreement(unittest.TestCase):
    def test_exhaustive_binary_two_by_four_against_full_permutations(self):
        kinds = ["number","number","flag","flag"]
        for bits in product((0,1),repeat=8):
            rows = [bits[:4],bits[4:]]
            data = [[str(a),str(b),str(bool(c)).lower(),str(bool(d)).lower()] for a,b,c,d in rows]
            for op,flag in product(("min","max"),(False,True)):
                votes = set()
                for ranking,filters in product(permutations((0,1)),permutations((2,3))):
                    eligible = [j for j,r in enumerate(rows) if r[filters[0]]==flag]
                    ordered = sorted(eligible,key=lambda j:rows[j][ranking[0]],reverse=op=="max")
                    if not ordered or (len(ordered)>1 and rows[0][ranking[0]]==rows[1][ranking[0]]):
                        votes.add(None)
                    else:
                        votes.add("item"+str(ordered[0]))
                if None in votes or len(votes)!=1:
                    with self.assertRaises(AlignmentError):
                        proposal(kinds,data,op,flag)
                else:
                    a=proposal(kinds,data,op,flag)
                    self.assertEqual((a.selected,a.alternatives,a.checks),(votes.pop(),4,4))

    def test_irrelevant_columns_do_not_create_factorial_work(self):
        a=proposal(["number"]*8,[["2"]*8,["11"]*8])
        self.assertEqual((a.selected,a.alternatives,a.checks),("item1",40320,8))
        self.assertEqual(len(set(k for k,v in a.witness)),10)
        self.assertEqual(len(set(v for k,v in a.witness)),10)

    def test_filter_only_and_dates(self):
        self.assertEqual(proposal(["flag"]*2,[["true","true"],["false","false"]],
                                  "only",False).selected,"item1")
        a=proposal(["date","date"],[["2026-04-01","2026-06-01"],["2026-02-01","2026-01-15"]],"min")
        self.assertEqual(a.selected,"item1")
        with self.assertRaisesRegex(AlignmentError,"agreement-disputed"):
            proposal(["flag"]*2,[["true","false"],["false","true"]],"only",True)

    def test_undefined_beats_a_valid_vote(self):
        with self.assertRaisesRegex(AlignmentError,"agreement-undefined"):
            proposal(["number"]*2,[["1","1"],["2","1"]])
        with self.assertRaisesRegex(AlignmentError,"agreement-undefined"):
            proposal(["number","flag","flag"],[["1","true","false"],["2","true","false"]],"min",True)

    def test_reject_mixed_schema_unsupported_types_and_operators(self):
        for bad in ("-0","2.5","2026-02-29","true","9007199254740992","01","３","1e2"):
            with self.assertRaisesRegex(AlignmentError,"agreement-schema"):
                proposal(["number"],[["1"],[bad]])
        for op in ("next","slot","only"):
            with self.assertRaisesRegex(AlignmentError,"agreement-schema"):
                proposal(["number"],[["1"],["2"]],op)
        with self.assertRaisesRegex(AlignmentError,"agreement-schema"):
            proposal(["date"],[["1"],["2"]])
