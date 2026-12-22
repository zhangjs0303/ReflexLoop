"""One complete, reversible in-memory integration. No screenshots or system input."""
import asyncio
import time

from reflexloop import DesktopPractice

# Each case contains scores, eligibility and the independently checked row.
# Only review() and the final check see the expected answer.
CASES = [
    ([9, 6, 4, 3], [0, 1, 1, 0], 1),
    ([3, 2, 8, 4], [1, 0, 0, 1], 3),
    ([6, 8, 4, 7], [1, 0, 1, 0], 0),
    ([1, 3, 4, 7], [0, 1, 1, 0], 2),
    ([10, 5, 7, 8], [0, 1, 0, 1], 3),
]
HIGHEST = "Preview the highest score among eligible items"

STEPS = {"Route": (HIGHEST, True), "Carrier": (HIGHEST, True)}
GOAL = "Preview an eligible quote in each section, in any order"


class Draft:
    def __init__(self, index):
        self.record = f"quote-{index}"
        self.revision = 1
        self.active = None
        self.done = []
        self.tables = {}
        self.expected = {}
        scores, flags, expected = CASES[index]
        for offset, section in enumerate(STEPS):
            rows = [[f"{section} {index}.{i}", str(score), str(bool(flags[i])).lower()]
                    for i, score in enumerate(scores)]
            self.expected[section] = rows[expected][0]
            self.tables[section] = rows[offset:] + rows[:offset]

    async def read(self):
        return dict(record=self.record, revision=self.revision, clear=True,
                    available=[s for s in STEPS if s not in dict(self.done)],
                    done=[pair.copy() for pair in self.done], active=self.active,
                    columns=["Score", "Eligible"] if self.active else [],
                    rows=self.tables[self.active] if self.active else [])

    async def press(self, revision, kind, label, deadline_ns):
        # This private draft has a single owner. Validate and act without awaiting.
        if revision != self.revision or time.monotonic_ns() >= deadline_ns:
            return False
        if kind == "open" and self.active is None and label in STEPS and label not in dict(self.done):
            self.active = label
        elif kind == "pick" and self.active and any(
                row[0] == label and row[2] == "true" for row in self.tables[self.active]):
            self.done.append([self.active, label])
            self.active = None
        else:
            return False
        self.revision += 1
        return True


async def demo():
    async def review(final, tables):
        return len(tables) == len(STEPS) and dict(final.done) == draft.expected

    async def authorize(record, goal, steps):
        return record == draft.record and goal == GOAL and dict(steps) == STEPS

    async def permit(view, kind, label):
        if kind == "open":
            return label in view.available
        return any(row[0] == label and row[2] == "true" for row in view.rows)

    async def verify(final):
        return not final.available and final.active is None

    async def section(view):
        return view.available[0]

    async def choose(view):
        eligible = [row for row in view.rows if row[2] == "true"]
        return max(eligible, key=lambda row: int(row[1]))[0]

    memory = DesktopPractice(goal=GOAL, steps=STEPS, authority=lambda: "private-demo",
                             review=review, reversible_draft=True)
    results = []
    for i in range(len(CASES)):
        draft = Draft(i)
        result = await memory.run(draft, record=draft.record, authorize=authorize,
                                  choose_section=section, choose_row=choose,
                                  permit=permit, verify=verify)
        if result["status"] != "done" or dict(draft.done) != draft.expected:
            raise RuntimeError(f"draft {i+1} stopped: {result['reason']}")
        events = result["events"]
        results.append(dict(draft=i+1, teacher=sum(e["source"] == "teacher" for e in events),
                            local=sum(e["source"] == "local" for e in events), selected=draft.done))
    return results


if __name__ == "__main__":
    for row in asyncio.run(demo()):
        print(row)
