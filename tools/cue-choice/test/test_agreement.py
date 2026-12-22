"""Independent, finite checks of type-preserving action agreement."""
from itertools import permutations, product
from pathlib import Path
import sys
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from reflexloop_agreement import unanimous, choices, AlignmentError


def proposal(kinds, matrix, op="max", flag=None, *, assess=unanimous):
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
    return assess(old,fields,rule,view,new)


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

    def test_minimal_question_against_exhaustive_partitions(self):
        # Derive the answer independently by enumerating both full permutations.
        kinds = ["number","number","flag","flag"]
        observed=set()
        for bits in product((0,1),repeat=8):
            rows = [bits[:4],bits[4:]]
            matrix=[[str(a),str(b),str(bool(c)).lower(),str(bool(d)).lower()] for a,b,c,d in rows]
            for op,flag in product(("min","max"),(True,False)):
                outcomes={}
                for order in permutations((0,1)):
                    for mask in permutations((2,3)):
                        valid = [i for i,r in enumerate(rows) if r[mask[0]]==flag]
                        best = [i for i in valid if all(
                            (rows[i][order[0]] <= rows[j][order[0]] if op=="min"
                             else rows[i][order[0]] >= rows[j][order[0]]) for j in valid)]
                        outcomes[order[0],mask[0]] = "item"+str(best[0]) if len(best)==1 else None
                decision=proposal(kinds,matrix,op,flag,assess=choices)
                sufficient=[]
                if len(set(outcomes.values()))>1:
                    for axis in (0,1):
                        if all(x[axis]!=y[axis] or outcomes[x]==outcomes[y]
                               for x in outcomes for y in outcomes):
                            sufficient.append(axis)
                question=decision.question()
                if not sufficient:
                    self.assertIsNone(question)
                    observed.add("ambiguous" if len(set(outcomes.values()))>1 else "constant")
                    continue
                self.assertEqual(len(sufficient),1)
                axis=sufficient[0]
                observed.add(axis)
                expected="f0" if axis==0 else "f2"
                self.assertEqual(question,(expected,("x0","x1") if axis==0 else ("x2","x3")))
                for label in question[1]:
                    target=next(v for k,v in outcomes.items() if k[axis]==int(label[1]))
                    if target is None:
                        with self.assertRaisesRegex(AlignmentError,"agreement-undefined"):
                            decision.decide((expected,label))
                    else:
                        a=decision.decide((expected,label))
                        self.assertEqual((a.selected,a.alternatives,a.checks),(target,2,4))
                        self.assertEqual(dict(a.witness)[label],expected)
        self.assertEqual(observed,{0,1,"ambiguous","constant"})

    def test_no_question_if_both_fields_are_needed_without_ties(self):
        d=proposal(["number","number","flag","flag"],
                   [["1","4","true","false"],["2","3","true","false"],
                    ["3","2","false","true"],["4","1","false","true"]],flag=True,assess=choices)
        self.assertIsNone(d.question())
        with self.assertRaisesRegex(AlignmentError,"agreement-disputed"):
            d.decide()
        with self.assertRaises(AlignmentError):
            d.decide(("f0","x0"))
