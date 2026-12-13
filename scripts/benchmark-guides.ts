import { industries } from "../src/lib/industries";
import { matchBrief } from "../src/lib/brief-match";

const queries = [
  [
    "Interior trim clearance",
    "How much space is there around a centered trim bezel?"
  ],
  [
    "Dashboard clip prototype",
    "I need a cable retainer on the dashboard"
  ],
  [
    "Refurbishment part intake",
    "Welche Maße brauche ich für ein fehlendes Konsolenteil?"
  ],
  [
    "Cup holder insert",
    "Does my water bottle have room for a sleeve?"
  ],
  [
    "Yacht locker organizer",
    "Make a divider that drains after salt spray"
  ],
  [
    "Cabin panel fit",
    "Will this navigation screen fit into the cabin cutout?"
  ],
  [
    "Replacement trim budget",
    "Quanto costa stampare il rivestimento della cabina?"
  ],
  [
    "Berth reading light trim",
    "How wide can the surround for my bunk lamp be?"
  ],
  [
    "Spare part digitization",
    "Recreate a discontinued equipment cover from measurements"
  ],
  [
    "Enclosure wall review",
    "Are these housing walls too thin for my nozzle?"
  ],
  [
    "Heat-set insert spacing",
    "¿Qué medidas necesito para los insertos roscados M3?"
  ],
  [
    "Casting scan cleanup",
    "Which areas of the point cloud need scanning again?"
  ],
  [
    "Servo packaging",
    "Can the motor squeeze into the robot cavity?"
  ],
  [
    "Sensor bracket prototype",
    "Prototype a tabletop mount for my camera"
  ],
  [
    "Robot shell assembly",
    "Wie teile ich das Gehäuse für ein kleines Druckbett?"
  ],
  [
    "PCB mounting pattern",
    "Check the circuit board hole pitch against the supports"
  ],
  [
    "Sensor housing envelope",
    "Does the sensor casing fit the available space?"
  ],
  [
    "Refurbishment inventory",
    "Should I make replacement caps in batches of fifty?"
  ],
  [
    "Prototype review notes",
    "Turn our design meeting into assigned tasks"
  ],
  [
    "Returned fleet sorting",
    "Kiek kainuotų išrūšiuoti naudotus dangčius?"
  ]
];
const rows = queries.map(([title, query]) => {
  const guide = industries.find(g => g.examples.some(e => e.title === title));
  if (!guide) throw Error(title);
  const target = guide.examples.find(e => e.title === title)!;
  return { group: guide.group, query, target: target.path,
    baseline: matchBrief(guide, query)[0]?.item.path ?? null,
    docs: guide.examples.map(e => ({ path: e.path, text: [e.title, e.prompt, e.output].join(" ") })) };
});
const unrelated = [
  "Translate this short story into Portuguese",
  "Give me a recipe for a pear tart",
  "Find a jazz concert near my hotel",
  "Summarize yesterday's football match"
];
const controls = industries.flatMap(guide => unrelated.map(query => ({
  group: guide.group, query, target: null,
  baseline: matchBrief(guide, query)[0]?.item.path ?? null,
  docs: rows.find(row => row.group === guide.group)!.docs
})));
console.log(JSON.stringify([...rows, ...controls]));
