"""Check two complete, matching offline walkthrough traces. No model calls."""
import argparse
from datetime import date
import json
import math
from pathlib import Path
import re


def require(condition, message):
    if not condition:
        raise ValueError(message)


def inspect(rows, direct):
    require(len(rows)==10, "incomplete ten-step trace")
    config = rows[0]["settings"]
    require(config["screen"] is True and config["teacher"] in ("scripted","harness-interface"),
            "expected a two-view route")
    choices = reads = clicks = 0
    skipped = []
    for step, row in enumerate(rows,1):
        result, frames = row["result"], row["frames"]
        require(row["settings"]==config and row["step"]==step and row["alwaysAsk"] is direct,
                f"step {step} configuration or order")
        if "restartAfter" in config:
            require(config["restartAfter"]==5 and row["delivery"]["phase"]==("learn" if step<=5 else "resume"),
                    f"step {step} restart phase")
            if step==6:
                require(result["route"]=="agent" and result["choice"]["source"]=="agent"
                        and (direct or result["choice"]["rechecking"] is True), "missing restart review")
        else:
            require("phase" not in row["delivery"], f"step {step} unexpected restart")
        require(row["passed"] is True and result["status"] in ("changed","already")
                and not result["closed"] and not result.get("pendingHost"), f"step {step} unfinished")
        # Cross-arm agreement alone misses a shared wrong choice. Rescore
        # the two supported instructions independently of the controller.
        rule = {"Enable the preview with the earliest scheduled date": min,
                "Enable the preview with the latest scheduled date": max}[row["instruction"]]
        labels, dates = zip(*row["observed"])
        require(len(set(labels))==len(labels) and len(set(dates))==len(dates)
                and all(isinstance(x,str) and x.strip() for x in labels)
                and dates==tuple(date(2026,1,day).isoformat() for day in row["days"])
                and row["label"]==labels[dates.index(rule(dates))], f"step {step} incorrect row")
        changed = result["status"]=="changed"
        require(set(frames)==({"source","before","after","dispatch"} if changed
                               else {"source","before","after"}), f"step {step} frame inventory")
        require(len(row["actionChecks"])==2 and row["actionChecks"][0]==row["actionChecks"][1]
                and all(re.fullmatch("[0-9a-f]{64}", key)
                for key in [*frames.values(),*row["actionChecks"]]), f"step {step} missing evidence")
        require(frames.get("dispatch",frames["before"])==frames["before"] and
                (frames["before"]!=frames["after"])==changed, f"step {step} frame change")
        require(result["dispatched"] is changed and len(row["events"])==int(changed)
                and all(e["trusted"] is True and e["text"]==row["label"] for e in row["events"]),
                f"step {step} browser events")
        label, state = result["choice"]["source"], result["route"]
        require(result["choice"]["accepted"] and label in ("local","agent") and state in ("local","agent")
                and (not direct or label==state=="agent" and result.get("alwaysAsk") is True),
                f"step {step} unexpected decision route")
        n, m = row["teacherChoices"], row["stateReads"]
        require(n==int(label=="agent") and m==2*int(state=="agent"), f"step {step} teacher accounting")
        if config["teacher"]=="harness-interface":
            roles = ["sheet"]*n+["switch"]*m
            require([e["role"] for e in result["uploads"]]==roles and
                    all(e["authorized"] is True for e in result["uploads"]) and
                    [e["role"] for e in result["harness"]]==roles and
                    [e["outcome"] for e in result["harness"]]==["select"]*n+["observed"]*m,
                    f"step {step} incomplete interface record")
        else:
            require("harness" not in result and "uploads" not in result, f"step {step} unexpected teacher")
        for k in ("totalMs","includingSetupMs"):
            require(math.isfinite(row["delivery"][k]) and row["delivery"][k]>0, f"step {step} timing")
        if n+m==0:
            skipped.append(step)
        choices+=n
        reads+=m
        clicks+=int(changed)
    return dict(teacherChoices=choices, stateReads=reads, noTeacher=skipped, clicks=clicks,
                taskMs=round(sum(r["delivery"]["totalMs"] for r in rows),2),
                withSetupMs=round(sum(r["delivery"]["includingSetupMs"] for r in rows),2))


def compare(direct, adaptive):
    left, right = inspect(direct,True), inspect(adaptive,False)
    for a,b in zip(direct,adaptive):
        for key in ("settings","panel","days","instruction","frames","observed","label","actionChecks","events"):
            require(a[key]==b[key],f"step {a['step']} mismatch in {key}")
        for key in ("status","binding"):
            require(a["result"].get(key)==b["result"].get(key),f"step {a['step']} mismatch in {key}")
        for key in ("mode","id","samples"):
            require(a["result"]["watch"][key]==b["result"]["watch"][key],
                    f"step {a['step']} mismatch in watch {key}")
    return dict(matchedSteps=len(direct), teacher=direct[0]["settings"]["teacher"],
                alwaysAsk=left,reuse=right,liveInferenceVerified=False)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("direct",type=Path)
    parser.add_argument("adaptive",type=Path)
    args=parser.parse_args()
    try:
        print(json.dumps(compare(*([json.loads(s) for s in path.read_text().splitlines()]
                                   for path in (args.direct,args.adaptive))),indent=2))
    except (ValueError,KeyError,TypeError,OverflowError,OSError) as error:
        parser.error(str(error))
