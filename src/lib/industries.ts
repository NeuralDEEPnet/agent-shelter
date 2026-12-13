import { shelterExamples } from "./shelter-examples";

export const industries = [
  {
    slug: "automotive", group: "Automotive", title: "Automotive interior design and trim prototyping",
    description: "Plan an interior trim prototype from a measured opening, a finish sample and the gaps needed around adjoining parts.",
    brief: "Start with a straight-on photo and a scale in the plane of the opening. Record the smallest width and height at three points. Mark the visible face and note where paint or fabric adds thickness.",
    example: "A 94 × 38 mm bezel centered in a 96 × 40 mm opening leaves 1 mm on each side before coatings and manufacturing variation. Ask for a corner sample before printing the full bezel."
  },
  {
    slug: "marine", group: "Marine", title: "Marine design for yacht cabins and storage",
    description: "Plan yacht locker dividers, galley organizers and cabin trim with attention to drainage, cleaning and available space.",
    brief: "Measure the opening as well as the interior. Record how far the hinges intrude and where water collects. Identify the surfaces that need to come out for cleaning.",
    example: "Four 85 mm bins with three 5 mm gaps use 355 mm of a 380 mm shelf. A centered layout leaves 12.5 mm at each end. Check that the end bin clears the hinge when lifted."
  },
  {
    slug: "industrial", group: "Industrial", title: "Industrial design and spare part digitization",
    description: "Prepare a reverse engineering brief for a discontinued cover or enclosure and identify the dimensions that need physical inspection.",
    brief: "Identify the mating surface first. Separate measured dimensions from values inferred from a scan. Flag worn edges and ask for a fit sample at the most uncertain interface.",
    example: "A 0.6 mm label on 0.2 mm adhesive sits 0.2 mm below the face of a 1 mm recess. Ask for a section view and verify the assembled thickness on a sample."
  },
  {
    slug: "robotics", group: "Robotics", title: "Robotics enclosure and component layout",
    description: "Review servo cavities, camera brackets and service access on a stationary robot mock-up before ordering prototype parts.",
    brief: "Supply component envelopes, connector positions and a sketch of the assembly sequence. Include the space needed to insert a plug and remove the cover for inspection.",
    example: "A 40 × 20 × 38 mm servo in a 44 × 23 × 42 mm cavity leaves 4, 3 and 4 mm total clearance by axis. Check mounting tabs and connector space separately."
  },
  {
    slug: "forklift-automation", group: "Forklift automation", title: "Forklift automation and refurbishment planning",
    description: "Prepare bench mock-ups for warehouse equipment, compare refurbishment costs and turn pilot feedback into review tasks.",
    brief: "Use a disconnected bench model. Record the available envelope, the number of units and the time spent sorting returned parts. Keep operational changes subject to qualified engineering review.",
    example: "Sorting 60 returned cosmetic covers at four minutes each takes four person-hours. Ask for a cost comparison that separates sorting, cleaning and replacement."
  }
].map(page => ({ ...page, examples: shelterExamples.filter(item => item.group === page.group) }));

export const industryBySlug = (slug: string) => industries.find(page => page.slug === slug);
