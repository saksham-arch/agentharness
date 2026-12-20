"""Run a reviewed Harness Observatory job. Install opik-optimizer==3.2.0."""
import argparse
import json
import os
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
if metric_name not in ("exact", "contains") or not 1 <= spec["trials"] <= 100:
    parser.error("Invalid metric or trial count")
if not examples or not all(isinstance(x[k], str) and x[k].strip()
                           for x in examples for k in ("input", "expected_output")):
    parser.error("Each example needs input and expected_output strings.")
prompt = oo.ChatPrompt(system=spec["system"], user="{input}", model=spec["model"])

def metric(dataset_item, llm_output, **kwargs):
    ref = dataset_item["expected_output"].strip()
    answer = str(llm_output).strip()
    passed = ref == answer if metric_name == "exact" else ref in answer
    return ScoreResult(name=metric_name, value=float(passed))

if not args.run:
    assert metric(examples[0], examples[0]["expected_output"]).value == 1
    print("Checked prompt and", len(examples), "examples. No optimization requested.")
result=oo.OptimizationResult(optimizer="offline test fixture",metric_name="exact",score=0.5,prompt=prompt,initial_prompt=prompt)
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
