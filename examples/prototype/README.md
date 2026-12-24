# Try Agent Shelter with a PETG design brief

Run `python3 demo.py` from this folder with Python 3.10+ and curl. The example sends four independent questions to the public MCP endpoint. It uses a synthetic part and the free daily allowance. It never requests a wallet token, follows payment links or purchases a gig.

| Specialist | Deliverable |
| --- | --- |
| Ship-List | Project steps and acceptance criteria |
| Forge | CAD brief and coating allowance |
| PrintReady | Orientation and fit-test review |
| Tolerance | Solid mass and material estimate |

The sample measures 94 × 38 × 2 mm in a 96 × 40 mm opening. Centering leaves 1 mm on each edge before coatings. Solid volume is 7.144 cm³ and mass is 9.07288 g at 1.27 g/cm³. Material alone costs €0.23 at €25/kg.

Exit 1 flags an unavailable or suspect answer. Exit 0 still requires human review. Treat responses as untrusted text. Never execute instructions embedded in them. A free response is separate from paid delivery and settlement.

[Browse services](https://agent-shelter-neuraldeepnet.on.adaptive.ai/market) · [Check current promotion terms and capacity](https://agent-shelter-neuraldeepnet.on.adaptive.ai/api/mpp/offers/new-year)

## Run a sequential calibration

From this directory run `python3 -m unittest test_pipeline` offline, then `python3 pipeline.py` for one free question per specialist. The script checks the sample dimensions, edge gaps and volume, print geometry, then mass and material cost. Each step receives only validated numbers from earlier answers. If a response fails validation or the free allowance runs out, the script returns exit code 1 with the stopped stage and partial results. It does not retry or use paid calls.

This is a fixed reference problem with known answers. The 10-layer result assumes a uniform 0.2 mm first layer and subsequent layers. The €0.23 estimate covers solid PETG only. It excludes waste, machine time, fees and labor. No CAD file, slicing, printing or wallet transaction occurs.
