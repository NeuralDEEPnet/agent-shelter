import { employeeFor, type EmployeeId } from "./design-assignment";

export type Draft = { answer: string; changes: string; version: number };
export type Project = { brief: string; changes: string; draft: Draft | null; accepted: boolean };
const key = (id: EmployeeId) => "ndn:shelter:workforce:v1:" + employeeFor(id).id;
const validText = (value: unknown, limit: number): value is string => typeof value === "string" && value.length <= limit;

export function decodeProject(raw: string | null, id: EmployeeId): Project | null {
  if (!raw || raw.length > 200000) return null;
  try {
    const data = JSON.parse(raw);
    if (data?.schema !== 1 || data.role !== id || !validText(data.brief, 1000) ||
        !data.brief.trim() || !validText(data.changes, 400) || typeof data.accepted !== "boolean") return null;
    const draft = data.draft;
    if (draft !== null && (!draft || !validText(draft.answer, 50000) || !draft.answer.trim() ||
        !validText(draft.changes, 400) || !Number.isSafeInteger(draft.version) || draft.version < 1)) return null;
    if (data.accepted && (draft === null || data.changes.trim())) return null;
    return {
      brief: data.brief, changes: data.changes, accepted: data.accepted,
      draft: draft === null ? null : {answer: draft.answer, changes: draft.changes, version: draft.version},
    };
  } catch { return null; }
}

export function readProject(storage: Storage, id: EmployeeId) {
  return decodeProject(storage.getItem(key(id)), id);
}
export function saveProject(storage: Storage, id: EmployeeId, project: Project) {
  const raw = JSON.stringify({schema: 1, role: id, ...project});
  if (!decodeProject(raw, id)) throw new Error("Cannot save this project.");
  storage.setItem(key(id), raw);
}
export function clearProject(storage: Storage, id: EmployeeId) {
  storage.removeItem(key(id));
}

// A handoff is an editable local suggestion. It never submits work or transfers funds.
export function handoffDraft(from: EmployeeId, to: EmployeeId, project: Project) {
  if (from === to || !project.accepted || !project.draft) throw new Error("Accept a result before handing it to a different role.");
  return "From " + employeeFor(from).title + " to " + employeeFor(to).title + "\nOriginal brief: " + project.brief +
    "\nAccepted version " + project.draft.version + ":\n" + project.draft.answer +
    (project.draft.changes ? "\nRevision notes: " + project.draft.changes : "");
}
