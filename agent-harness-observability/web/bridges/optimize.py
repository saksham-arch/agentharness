"""Run a reviewed Harness Observatory job. Install opik-optimizer==3.2.0."""
import argparse
import json
import os
import math
import re
from pathlib import Path
import uuid

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("job", type=Path)
parser.add_argument("--run", action="store_true", help="Send examples and prompts to configured Opik and model providers. Charges may apply.")
args = parser.parse_args()
if not args.run:
    os.environ.update(OPIK_TRACK_DISABLE="true", OPIK_DISABLE_VERSION_CHECK="true",
                      LITELLM_LOCAL_MODEL_COST_MAP="True")
import opik
import opik_optimizer as oo
from opik.evaluation.metrics.score_result import ScoreResult

spec = json.loads(args.job.read_text())
methods = {cls.__name__: cls for cls in (
    oo.MetaPromptOptimizer, oo.GepaOptimizer, oo.EvolutionaryOptimizer,
    oo.HierarchicalReflectiveOptimizer, oo.FewShotBayesianOptimizer)}
method = methods[spec["algorithm"]]
metric_name = spec["metric"]
examples = spec["examples"]
if metric_name not in ("exact", "contains", "number", "json", "fold", "words") or type(spec["trials"]) is not int or not 1 <= spec["trials"] <= 100:
    parser.error("Invalid metric or trial count")
if not examples or not all(isinstance(x[k], str) and x[k].strip()
                           for x in examples for k in ("input", "expected_output")):
    parser.error("Each example needs input and expected_output strings.")
def equivalent(left, right):
    # Python considers True equal to 1. JSON does not.
    if type(left) is not type(right):
        return False
    if isinstance(left, dict):
        return left.keys() == right.keys() and all(equivalent(left[k], right[k]) for k in left)
    if isinstance(left, list):
        return len(left) == len(right) and all(equivalent(a,b) for a,b in zip(left,right))
    return left == right

def finite_number(value):
    n = float(value)
    if not math.isfinite(n):
        raise ValueError("Non-finite number")
    return n

def parse_json(value):
    return json.loads(value, parse_int=finite_number, parse_float=finite_number, parse_constant=finite_number)

def matches(rule, answer, ref):
    answer, ref = answer.strip(), ref.strip()
    if not answer or not ref:
        return False
    if rule == "contains":
        return ref in answer
    if rule == "fold":
        return ref.lower() == answer.lower()
    if rule == "words":
        return set(ref.lower().split()) <= set(answer.lower().split())
    try:
        if rule == "json":
            return equivalent(parse_json(answer), parse_json(ref))
        if rule == "number":
            decimal = r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?"
            return all(re.fullmatch(decimal, v) for v in (answer, ref)) and finite_number(answer) == finite_number(ref)
    except (ValueError, RecursionError, OverflowError):
        return False
    return answer == ref

if any(not matches(metric_name, x["expected_output"], x["expected_output"]) for x in examples):
    parser.error("Invalid reference for the selected scoring rule")

prompt = oo.ChatPrompt(system=spec["system"], user="{input}", model=spec["model"])

def metric(dataset_item, llm_output, **kwargs):
    ref = dataset_item["expected_output"].strip()
    answer = str(llm_output).strip()
    passed = matches(metric_name, answer, ref)
    return ScoreResult(name=metric_name, value=float(passed))

if not args.run:
    assert metric(examples[0], examples[0]["expected_output"]).value == 1
    print("Checked prompt and", len(examples), "examples. No optimization requested.")
    raise SystemExit()

# One dataset per invocation prevents contamination by previous evaluations.
dataset = opik.Opik().get_or_create_dataset(name=spec["name"]+"-"+uuid.uuid4().hex[:10])
dataset.insert([{k: e[k] for k in ("input", "expected_output")} for e in examples])
optimizer = method(model=spec["model"])
result = optimizer.optimize_prompt(prompt=prompt, dataset=dataset, metric=metric,
                                   max_trials=spec["trials"])
def encode(value):
    if isinstance(value, oo.ChatPrompt):
        return {"messages": value.get_messages(), "model": value.model}
    if hasattr(value, "model_dump"):
        return value.model_dump()
    raise TypeError(type(value).__name__)

file = Path("opik-result-"+uuid.uuid4().hex[:10]+".json")
output = json.dumps(result.model_dump(), default=encode, allow_nan=False)
with open(file, "x", opener=lambda p, flags: os.open(p, flags, 0o600)) as f:
    f.write(output)
print("Review before import:", file)
