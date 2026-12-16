"""Free, fixed PETG calibration example. No wallet, manufacturing or paid fallback."""
import json
import sys
import subprocess
from decimal import Decimal
from demo import jobs, rpc, VOLUME, MASS, COST

SPEC = ("Flat solid PETG rectangular sample 94 x 38 x 2 mm centered in a 96 x 40 mm "
        "opening. Opening is reference only. Prusa MINI+, 0.4 mm nozzle, 0.2 mm layers. "
        "Density 1.27 g/cm3, material EUR 25/kg. No coating or added parts.")
STAGES = (
    ("plan", "Extract sample width, height, thickness and layer height in mm. "
     "Use keys width,height,thickness,layer.", dict(width=94,height=38,thickness=2,layer=0.2)),
    ("cad", "Calculate centered clearance per edge in mm and solid rectangular volume "
     "in cubic mm. Use keys gap_x,gap_y,volume_mm3.", dict(gap_x=1,gap_y=1,volume_mm3=VOLUME)),
    ("review", "With largest face on bed and uniform layer thickness, calculate layer count, "
     "footprint area in mm2 and unsupported bridge length in mm for this solid slab. "
     "Use keys layers,area_mm2,bridge_mm.", dict(layers=10,area_mm2=94*38,bridge_mm=0)),
    ("cost", "Use volume_mm3 divided by 1000 times density. Calculate solid mass in grams and "
     "material-only cost in EUR. Round final numbers to two decimals. Use keys mass_g,cost_eur.",
     dict(mass_g=float(round(MASS,2)),cost_eur=float(round(COST,2))))
)


def unique(pairs):
    if len(dict(pairs)) != len(pairs):
        raise ValueError("duplicate key")
    return dict(pairs)


def validate(answer, expected):
    if not isinstance(answer,str) or len(answer)>1024:
        raise ValueError("invalid answer")
    text=answer.strip()
    if text.startswith("```json\n") and text.endswith("\n```"):
        text=text[8:-4]
    data=json.loads(text,object_pairs_hook=unique,parse_float=Decimal,parse_int=Decimal)
    if not isinstance(data,dict) or data.keys()!=expected.keys():
        raise ValueError("unexpected fields")
    for key,value in data.items():
        if type(value) is not Decimal or value != Decimal(str(expected[key])):
            raise ValueError("incorrect "+key)
    # Pass only canonical numeric facts, never provider-generated instructions.
    return dict(expected)


def run(exchange=rpc):
    verified={}
    stage="initialize"
    try:
        exchange(1,"initialize",dict(protocolVersion="2025-06-18",capabilities={},
                 clientInfo=dict(name="shelter-calibration",version="1")))
        for i,(stage,task,expected) in enumerate(STAGES,2):
            question=(SPEC+" Validated prior results: "+json.dumps(verified)+". "+task+
                      " Return ONLY one raw JSON object with numeric values. No prose, units, "
                      "markdown, code or tools.")
            result=exchange(i,"tools/call",dict(name="ask",arguments=dict(
                slug=jobs[i-2][0],question=question)))
            if result.get("isError") or len(result["content"])!=1:
                raise ValueError("MCP error or ambiguous response")
            payload=json.loads(result["content"][0]["text"],object_pairs_hook=unique)
            if payload.get("answered") is not True:
                raise ValueError("free answer unavailable")
            verified[stage]=validate(payload["answer"],expected)
    except (ValueError,TypeError,KeyError,AttributeError,RuntimeError,subprocess.SubprocessError,
            ArithmeticError,RecursionError) as error:
        return dict(ok=False,verified=verified,stopped=stage,
                    reason=str(error) if type(error) is ValueError else type(error).__name__)
    return dict(ok=True,verified=verified)


if __name__=="__main__":
    report=run()
    print(json.dumps(report,indent=2))
    sys.exit(int(not report["ok"]))
