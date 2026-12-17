import { randomUUID } from "node:crypto";
import { db } from "@/api/db";
import { Prisma } from "@/../generated/client";
import { employeeFor, type EmployeeId } from "@/lib/design-assignment";
import { decodeProject, type Project } from "@/lib/workforce-project";

export type VersionedProject = { project: Project; revision: string; updatedAt: string };
export function roleId(value: unknown): EmployeeId | null {
  try { return typeof value === "string" ? employeeFor(value).id : null; }
  catch { return null; }
}
export function normalizeProject(id: EmployeeId, project: unknown): Project | null {
  try {
    if (!project || typeof project !== "object" || Array.isArray(project)) return null;
    return decodeProject(JSON.stringify({...project, schema: 1, role: id}), id);
  } catch { return null; }
}
export function validRevision(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value));
}

export async function readAccountProject(userId: string, role: EmployeeId): Promise<VersionedProject | null> {
  const row = await db.workforceProject.findUnique({where:{userId_role:{userId,role}}});
  if (!row) return null;
  const project = decodeProject(row.payload, role);
  if (!project) throw new Error("Stored project is invalid");
  return {project, revision: row.revision, updatedAt: row.updatedAt.toISOString()};
}

// CAS tokens are fresh UUIDs, including after delete/re-create, preventing stale writes.
export async function writeAccountProject(userId: string, role: EmployeeId, project: Project, expected: string | null): Promise<VersionedProject | null> {
  const normalized = normalizeProject(role, project);
  if (!normalized || !validRevision(expected)) throw new Error("Invalid project");
  const revision = randomUUID();
  const updatedAt = new Date();
  const payload = JSON.stringify({schema:1, role, ...normalized});
  if (expected === null) {
    try {
      await db.workforceProject.create({data:{userId,role,payload,revision,updatedAt}});
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return null;
      throw error;
    }
  } else {
    const result = await db.workforceProject.updateMany({where:{userId,role,revision:expected},data:{payload,revision,updatedAt}});
    if (result.count !== 1) return null;
  }
  return {project:normalized, revision, updatedAt:updatedAt.toISOString()};
}

export async function removeAccountProject(userId: string, role: EmployeeId, expected: string): Promise<boolean> {
  if (!validRevision(expected) || expected === null) return false;
  return (await db.workforceProject.deleteMany({where:{userId,role,revision:expected}})).count === 1;
}
