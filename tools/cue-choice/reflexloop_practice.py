"""Incremental, memory-only practice on independently reviewed reversible checklists.

Section choices and row selections learn separately. A local action spends
credit but cannot provide a new example. A failed record commits nothing.
"""
from dataclasses import dataclass, replace
import hashlib
import json

if __package__:
    from .reflexloop_agreement import _parse
    from .reflexloop_checklist import Checklist, _need, _name, _predict, _Stop
    from .reflexloop_columns import AlignmentError
    from .reflexloop_fragments import FragmentMemory
else:
    from reflexloop_agreement import _parse
    from reflexloop_checklist import Checklist, _need, _name, _predict, _Stop
    from reflexloop_columns import AlignmentError
    from reflexloop_fragments import FragmentMemory


def _digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, separators=(",",":")).encode()).digest()


def _schema(table):
    try:
        schema = []
        for i, label in enumerate(table.columns, 1):
            kinds = {_parse(row[i])[0] for row in table.rows}
            _need(len(kinds) == 1, "schema-changed")
            schema.append((label, kinds.pop()))
        return tuple(sorted(schema))
    except AlignmentError:
        raise _Stop("schema-changed") from None


def _signature(table):
    # Column presentation, record IDs, captions and revisions do not add evidence.
    order = sorted(range(len(table.columns)), key=table.columns.__getitem__)
    return _digest([[row[i+1] for i in order] for row in table.rows])


@dataclass(frozen=True)
class _Rule:
    op: str
    key: str | None = None
    where: tuple | None = None

    def predict(self, table, schema):
        fields = [dict(column=k,kind=t) for k,t in schema]
        rule = dict(op=self.op, key=self.key)
        if self.where:
            rule["where"] = dict(key=self.where[0], value=self.where[1])
        return _predict(table, fields, rule)


def _programs(schema):
    filters = tuple((k,b) for k,t in schema if t == "flag" for b in (False,True))
    for where in filters:
        yield _Rule("only", where=where)
    for k,t in schema:
        if t != "flag":
            for where in (None,*filters):
                for op in ("min","max"):
                    yield _Rule(op,k,where)


@dataclass(frozen=True)
class _Rows:
    schema: tuple
    rules: tuple
    inputs: frozenset = frozenset()
    fixed_label: bytes | None = None
    fixed_slot: int | None = None
    shadow: tuple | None = None
    ready: bool = False
    uses: int = 0

    @property
    def unique(self):
        return len(self.rules)==1 and self.fixed_label is None and self.fixed_slot is None

    def predict(self, table):
        _need(_schema(table)==self.schema, "schema-changed")
        if self.ready and self.uses < 5:
            # Do not break a tie or a missing match with a guess.
            return self.rules[0].predict(table,self.schema)
        return None

    def update(self, table, answer, local, signature, prediction):
        if local:
            _need(self.predict(table)==answer, "practice-conflict")
            return replace(self,uses=self.uses+1)
        slot = next(i for i,row in enumerate(table.rows) if row[0]==answer)
        name = _digest(answer)
        viable, matched = [], []
        for rule in self.rules:
            try:
                result = rule.predict(table,self.schema)
            except _Stop as e:
                if str(e) not in ("no-match","ambiguous-choice"):
                    raise
                # An undefined extremum cannot prove a prediction or disprove
                # a rule that leaves the decision to the teacher on ties.
                if rule.op != "only":
                    viable.append(rule)
                continue
            if result == answer:
                viable.append(rule)
                matched.append(rule)

        first = not self.inputs
        fresh = signature not in self.inputs
        state = replace(self, rules=tuple(viable), inputs=self.inputs | {signature},
                        fixed_slot=slot if first or self.fixed_slot==slot else None,
                        fixed_label=name if first or self.fixed_label==name else None)
        # On a contradiction, never replace the policy by a recent guess.
        if not self.unique or not matched:
            return replace(state,shadow=None,ready=False,uses=0)
        _need(prediction == answer, "shadow-conflict")
        if not fresh:
            return state
        if self.ready:
            return replace(state,uses=0)
        if self.shadow is None:
            return replace(state,shadow=(name,slot))
        if self.shadow[0]!=name and self.shadow[1]!=slot:
            return replace(state,ready=True)
        return state

    def summary(self):
        candidates=len(self.rules)+int(self.fixed_label is not None)+int(self.fixed_slot is not None)
        stage=("teacher-only" if not self.rules else "audit" if self.uses>=5 else
               "ready" if self.ready else "shadow" if self.unique else "learning")
        result=dict(stage=stage,candidates=candidates,examples=len(self.inputs),
                    checks=2 if self.ready else int(self.shadow is not None),uses=self.uses)
        if self.unique:
            rule=self.rules[0]
            result["rule"]=dict(op=rule.op,key=rule.key,where=rule.where)
        return result


class DesktopPractice(Checklist):
    """Keep one instance per owner, surface family, and immutable task.

    review(final_view, tables) must independently confirm the record. It runs
    after the last read. Never use 'click succeeded' as a business verifier.
    """
    def __init__(self, *, goal, steps, authority, review, reversible_draft=False):
        _need(reversible_draft is True and callable(authority) and callable(review))
        _need(type(steps) is dict and 2<=len(steps)<=8)
        for spec in steps.values():
            _need(type(spec) is tuple and len(spec)==2 and spec[1] is True)
            _name(spec[0])
        super().__init__(FragmentMemory(steps), {}, 256, authority, _name(authority()), _name(goal), steps)
        self._review = review
        self._records = set()

    def _begin(self, record):
        _need(_digest(record) not in self._records, "duplicate-record")

    def _propose(self, table):
        known = self._rules.get(table.active)
        if known is None:
            _schema(table)
            return None,None
        local = known.predict(table)
        if local is not None or not known.unique:
            return local,None
        # Commit to a forecast before asking. It is never added to the prompt.
        try:
            return None,known.rules[0].predict(table,known.schema)
        except _Stop as e:
            if known.ready or str(e) not in ("no-match","ambiguous-choice"):
                raise
            return None,None

    def _commit(self, record, observations, guard):
        updated = self._rules.copy()
        fragments = FragmentMemory(self._names)
        fragments.restore(self._fragments.export())
        order, reused, inputs = [], [], {}
        for table, answer, local_link, local_row, prediction in observations:
            key = table.active
            inputs[key] = _signature(table)
            order.append(key)
            reused.append(local_link)
            state = updated.get(key)
            if state is None:
                schema = _schema(table)
                state = _Rows(schema,tuple(_programs(schema)))
            updated[key] = state.update(table,answer,local_row,inputs[key],prediction)
        fragments.commit(order,reused,inputs)
        records = self._records | {_digest(record)}
        guard()
        self._rules, self._fragments, self._records = updated, fragments, records

    def summary(self):
        return dict(records=len(self._records),retired=self._retired,
                    rows={name:state.summary() for name,state in self._rules.items()},
                    transitions=[dict(done=done,target=target,examples=len(samples),uses=uses)
                                 for done,target,samples,uses in self._fragments.export()])

    async def run(self, host, *, record, authorize, choose_section, choose_row, permit, verify,
                  within_ms=30000):
        result=await self._execute(host,record=record,authorize=authorize,
                                   choose_section=choose_section,choose_row=choose_row,
                                   permit=permit,verify=verify,within_ms=within_ms,practice=self)
        result["practice"]=self.summary()
        return result
