"""No teacher, click, vocabulary, column index or label translation is required."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from reflexloop_columns import AlignmentError, align


def view(headers, data):
    return dict(ok=True, mapping=dict(labelColumn=headers[0],checkColumn=headers[1]),
                rows=[dict(text=name,values=dict(zip(headers[2:],values,strict=True)))
                      for name,*values in data])


class ColumnAlignment(unittest.TestCase):
    source = ["Id","Choose","Rank","Weight"]
    dest = ["项目","预览","克数","名次"]
    a = [("a","1","3"),("b","2","1"),("c","3","2")]
    b = [("b","1","2"),("c","2","3"),("a","3","1")]

    def match(self, a=None, b=None, names=None):
        names = names or self.dest
        return align(view(self.source,a or self.a),view(names,b or self.b),self.source,names)

    def test_two_number_columns_with_the_same_histogram(self):
        self.assertEqual(self.match(), (("项目","Id"),("预览","Choose"),("克数","Weight"),("名次","Rank")))

    def test_missing_duplicate_altered_or_unmatched_rows(self):
        for b in (self.b[:-1], self.b+[self.b[0]], self.b[:2]+[("A","3","1")],
                  self.b[:2]+[("a","4","1")],self.b[:2]+[("ｃ","3","1")]):
            with self.assertRaisesRegex(AlignmentError,"reference-mismatch"):
                self.match(b=b)

    def test_duplicate_columns_and_constant_columns(self):
        for x,reason in (([("a","1","1"),("b","2","2"),("c","3","3")],"ambiguous"),
                         ([("a","1","1"),("b","1","2"),("c","1","3")],"constant")):
            with self.assertRaisesRegex(AlignmentError,"reference-"+reason):
                self.match(a=x,b=x)

    def test_forbid_existing_name_switching_role_or_measure(self):
        for k in (0,1,2):
            target = self.dest.copy()
            target[k]="rank"
            with self.assertRaisesRegex(AlignmentError,"reference-conflict"):
                self.match(names=target)
