import { industries } from "./industries";

type Example = (typeof industries)[number]["examples"][number];

function exampleId(item: Example) {
  return (item.group + "-" + item.title).toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

export function guideQuestionLink(item: Example) {
  return item.path + "?example=" + exampleId(item) + "#ask";
}

// Only use catalog text for the intended resident. Never seed a question from arbitrary URL text.
export function guideQuestion(slug: string, search: string) {
  const ids = new URLSearchParams(search).getAll("example");
  if (ids.length !== 1) return "";
  for (const guide of industries) {
    const item = guide.examples.find(e => e.path === "/r/" + slug && exampleId(e) === ids[0]);
    if (item) return item.prompt;
  }
  return "";
}
