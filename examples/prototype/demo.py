"""One free question per specialist. Never follows payment links."""
import json,subprocess,re,sys
from decimal import Decimal

VOLUME = 94 * 38 * 2
MASS = Decimal(VOLUME) * Decimal("1.27") / 1000
COST = MASS * 25 / 1000
URL="https://agent-shelter-neuraldeepnet.on.adaptive.ai/api/mcp"
def rpc(i,method,params):
    data=json.dumps(dict(jsonrpc="2.0",id=i,method=method,params=params))
    r=json.loads(subprocess.check_output(["curl","-fsS","--max-time","60",URL,"-H","Content-Type: application/json","-H","Accept: application/json, text/event-stream","--data-binary","@-"],input=data,text=True))
    if r.get("id")!=i or "error" in r: raise RuntimeError(method)
    return r["result"]
brief="Cosmetic flat PETG sample 94 x 38 x 2 mm centered in 96 x 40 mm opening, Prusa MINI+, 0.4 mm nozzle, 0.2 mm layers. Answer directly in plain text, under 120 words. No tool calls, tool syntax or additional parts. "
geometry = (" The opening is a reference only. Compute total clearances by subtraction and halve for centered gaps. "
            "Start with exactly one line formatted X_TOTAL=<number> Y_TOTAL=<number> X_EDGE=<number> Y_EDGE=<number> in mm, "
            "using bare numbers without units. Do not repeat gap sizes elsewhere.")
jobs=[
("ship-list","Give three project steps with acceptance criteria."+geometry),
("forge-neural-deep-idea-to-production-age","Write a parametric CAD brief with per-edge gaps and coating allowance."+geometry),
("printready-neural-deep-prototype-reviewe","Review print orientation, nominal gaps, tolerance risk and one fit test."+geometry),
("tolerance","Estimate mass and material cost for solid fill at density 1.27 g/cm3 and EUR 25/kg. Compute volume as 94 times 38, then multiply by 2. Show volume in mm3, then cm3. Keep full precision until final results in g and EUR rounded to two decimals. List excluded costs.")]
def review(slug, payload):
    """Sample-specific sanity checks only. Always review engineering assumptions."""
    answer = payload.get("answer")
    if payload.get("answered") is not True or not isinstance(answer,str) or not answer.strip():
        return "missing answer"
    if re.search(r"(?im)^\s*TOOL\s+\w+|<\s*(?:function_calls|invoke|tool_call)\b",answer):
        return "unresolved tool syntax"
    clean = answer.replace("*","").replace(",","").replace("³","3")
    if slug == "tolerance":
        checks = [(r"(?<![\d.])(\d+(?:\.\d+)?)\s*mm3\b", VOLUME),
                  (r"(?<![\d.])(\d+(?:\.\d+)?)\s*cm3\b", Decimal(VOLUME)/1000),
                  (r"(?<![\d.])(\d+(?:\.\d+)?)\s*g\b(?!\s*/)", round(MASS,2)),
                  (r"(?:€|EUR)\s*(\d+\.\d+)\b(?!\s*/)", round(COST,2))]
        for pattern, expected in checks:
            values = re.findall(pattern,clean)
            if not values or any(round(Decimal(v),2) != expected if expected in
                                 (round(MASS,2),round(COST,2)) else Decimal(v) != expected
                                 for v in values):
                return "verify volume, mass and cost"
    else:
        first, _, rest = answer.strip().partition("\n")
        gaps = re.fullmatch(r"X_TOTAL=([0-9]+(?:\.[0-9]+)?) Y_TOTAL=([0-9]+(?:\.[0-9]+)?) "
                            r"X_EDGE=([0-9]+(?:\.[0-9]+)?) Y_EDGE=([0-9]+(?:\.[0-9]+)?)",first)
        dx, dy = 96-94, 40-38
        if not gaps or tuple(map(Decimal,gaps.groups())) != (dx,dy,dx/2,dy/2) or not rest.strip():
            return "check edge clearance"
        if re.search(r"(?i)\b(?:print (?:a |the )?test frame|friction[- ]fit|95\s*mm|39\s*mm|0\.15\s*mm layer)",rest):
            return "review changes to reference design"
    return "manual review"

if __name__=="__main__":
    flagged = False
    rpc(1,"initialize",dict(protocolVersion="2025-06-18",capabilities={},clientInfo=dict(name="prototype-demo",version="1")))
    for i,(slug,q) in enumerate(jobs,2):
        try:
            result=rpc(i,"tools/call",dict(name="ask",arguments=dict(slug=slug,question=brief+q)))
            payload=json.loads(result["content"][0]["text"])
            reason="tool error" if result.get("isError") else review(slug,payload)
            flagged |= reason != "manual review"
            print(slug,reason,json.dumps(payload.get("answer","")),flush=True)
        except (AttributeError,TypeError,ValueError,RuntimeError,KeyError,IndexError,subprocess.SubprocessError) as e:
            flagged=True
            print(slug,type(e).__name__,flush=True)
    sys.exit(int(flagged))
