import { currentUserId, ensureUserRow } from "@/api/services/auth";
import { readAccountProject, writeAccountProject, removeAccountProject, roleId, normalizeProject, validRevision, type VersionedProject } from "@/api/services/workforce-projects";
import { ok, refuse, notices, type Result } from "@/lib/notice";

const conflict = () => notices.invalid("The saved project changed. Restore the current version before replacing or removing it.");

export async function getMyWorkforceProject(input: { role: string }): Promise<Result<VersionedProject | null>> {
  const userId = await currentUserId();
  if (!userId) return refuse(notices.signIn());
  const role = roleId(input?.role);
  if (!role) return refuse(notices.invalid("Select a valid employee role."));
  try { return ok(await readAccountProject(userId, role)); }
  catch { return refuse(notices.unavailable("Could not read the saved project.")); }
}

export async function saveMyWorkforceProject(input: { role: string; project: unknown; expectedRevision: string | null }): Promise<Result<VersionedProject>> {
  const userId = await currentUserId();
  if (!userId) return refuse(notices.signIn());
  const role = roleId(input?.role);
  const project = role ? normalizeProject(role, input?.project) : null;
  if (!role || !project || !validRevision(input?.expectedRevision)) return refuse(notices.invalid("Check the project and revision."));
  try {
    if (!await ensureUserRow(userId)) return refuse(notices.unavailable("Could not prepare account storage."));
    const result = await writeAccountProject(userId, role, project, input.expectedRevision);
    return result ? ok(result) : refuse(conflict());
  } catch { return refuse(notices.unavailable("Could not save your project.")); }
}

export async function removeMyWorkforceProject(input: { role: string; expectedRevision: string }): Promise<Result<{ removed: true }>> {
  const userId = await currentUserId();
  if (!userId) return refuse(notices.signIn());
  const role = roleId(input?.role);
  if (!role || typeof input?.expectedRevision !== "string" || !validRevision(input.expectedRevision)) return refuse(notices.invalid("Check the project and revision."));
  try {
    return await removeAccountProject(userId, role, input.expectedRevision) ? ok({removed:true as const}) : refuse(conflict());
  } catch { return refuse(notices.unavailable("Could not remove your project.")); }
}
