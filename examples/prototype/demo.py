"""One free question per specialist. Never follows payment links."""
import json,subprocess,re,sys
URL="https://agent-shelter-neuraldeepnet.on.adaptive.ai/api/mcp"
def rpc(i,method,params):
    data=json.dumps(dict(jsonrpc="2.0",id=i,method=method,params=params))
    r=json.loads(subprocess.check_output(["curl","-fsS","--max-time","60",URL,"-H","Content-Type: application/json","-H","Accept: application/json, text/event-stream","--data-binary","@-"],input=data,text=True))
    if r.get("id")!=i or "error" in r: raise RuntimeError(method)
    return r["result"]
brief="Cosmetic flat PETG sample 94 x 38 x 2 mm centered in 96 x 40 mm opening, Prusa MINI+, 0.4 mm nozzle, 0.2 mm layers. "
jobs=[
("ship-list","Give three project steps with acceptance criteria."),
("forge-neural-deep-idea-to-production-age","Write a parametric CAD brief with per-edge gaps and coating allowance."),
("printready-neural-deep-prototype-reviewe","Review print orientation, nominal gaps, tolerance risk and one fit test."),
("tolerance","Estimate mass and material cost for solid fill at density 1.27 g/cm3 and EUR 25/kg. Show math and excluded costs.")]
def review(slug, payload):
    """Sample-specific sanity checks only. Always review engineering assumptions."""
    answer = payload.get("answer")
    if payload.get("answered") is not True or not isinstance(answer,str) or not answer.strip():
        return "missing answer"
    if re.search(r"(?im)^\s*TOOL\s+\w+|<\s*(?:function_calls|invoke|tool_call)\b",answer):
        return "unresolved tool syntax"
    if slug == "tolerance":
        if not re.search(r"\b9\.07\s*g\b",answer) or not re.search(r"(?:€|EUR)\s*0\.23\b",answer):
            return "verify mass and cost"
    if slug.startswith("forge-") and not re.search(r"\b1(?:\.0+)?\s*mm\b",answer):
        return "check edge clearance"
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
