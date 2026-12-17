import { useEffect, useRef, useState } from "react";
import { useAuth } from "@adaptive-ai/sdk/client";
import { client } from "@/lib/client";
import type { EmployeeId } from "@/lib/design-assignment";
import type { Project } from "@/lib/workforce-project";

const button = "min-h-11 rounded-lg border border-border px-4 py-2 text-sm font-semibold disabled:opacity-50";

export function AccountProjectControls({role, project, busy, onRestore, onAccountExit, onBusyChange}: {
  role: EmployeeId; project: Project; busy: boolean;
  onRestore: (project: Project) => void; onAccountExit: () => void; onBusyChange: (busy: boolean) => void;
}) {
  const auth = useAuth();
  const [revision, setRevision] = useState<string | null>(null);
  const [accountBusy, setAccountBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const accountLoaded = useRef(false);
  const pending = useRef(false);
  const signedIn = auth.status === "authenticated";
  const signedInRef = useRef(signedIn);
  signedInRef.current = signedIn;
  const epoch = useRef(0);

  useEffect(() => {
    if (signedIn) return;
    epoch.current++;
    pending.current = false;
    setRevision(null);
    setAccountBusy(false);
    onBusyChange(false);
    setNotice("");
    if (accountLoaded.current) {
      accountLoaded.current = false;
      onAccountExit();
    }
  }, [signedIn, onAccountExit, onBusyChange]);

  async function action(kind: "save" | "restore" | "remove") {
    if (!signedIn || busy || pending.current || (kind === "save" && !project.brief.trim()) || (kind === "remove" && !revision)) return;
    pending.current = true;
    const run = epoch.current;
    const active = () => signedInRef.current && run === epoch.current;
    setAccountBusy(true); onBusyChange(true); setNotice("");
    try {
      if (kind === "restore") {
        const response = await client.getMyWorkforceProject({role});
        if (!active()) return;
        if (!response.ok) { setNotice(response.notices[0]?.message ?? "Could not restore project."); return; }
        if (!response.data) {setRevision(null);setNotice("No saved account project for this role.");return;}
        setRevision(response.data.revision);
        accountLoaded.current = true;
        onRestore(response.data.project);
        setNotice("Account project restored.");
      } else if (kind === "save") {
        const response = await client.saveMyWorkforceProject({role, project, expectedRevision:revision});
        if (!active()) return;
        if (!response.ok) {setNotice(response.notices[0]?.message ?? "Could not save project.");return;}
        setRevision(response.data.revision);
        accountLoaded.current = true;
        setNotice("Saved to your account. Restore on another signed-in device.");
      } else if (revision) {
        const response = await client.removeMyWorkforceProject({role,expectedRevision:revision});
        if (!active()) return;
        if (!response.ok) {setNotice(response.notices[0]?.message ?? "Could not remove project.");return;}
        setRevision(null);
        setNotice("Saved account copy removed. Open draft remains until sign-out.");
      }
    } catch { if (active()) setNotice("Account storage unavailable. Your open draft is still here."); }
    finally { if (active()) { pending.current = false; setAccountBusy(false); onBusyChange(false); } }
  }

  return <div className="mt-4 rounded-lg border border-border p-3">
    <p className="text-sm font-semibold">Continue on another device</p>
    <p className="mt-1 text-xs text-muted-foreground">Save explicitly to your signed-in account. Non-confidential briefs only. Restore replaces the open draft; device copies are separate.</p>
    {signedIn ? <div className="mt-2 flex flex-wrap gap-2">
      <button type="button" className={button} disabled={busy || accountBusy || !project.brief.trim()} onClick={() => action("save")}>{revision ? "Replace account project" : "Save to account"}</button>
      <button type="button" className={button} disabled={busy || accountBusy} onClick={() => action("restore")}>{project.brief ? "Restore and replace open draft" : "Restore from account"}</button>
      {revision && <button type="button" className={button} disabled={busy || accountBusy} onClick={() => action("remove")}>Remove account copy</button>}
    </div> : <button type="button" className={button+" mt-2"} disabled={auth.status === "loading"} onClick={() => auth.signIn()}>Sign in to save across devices</button>}
    <p role="status" className="mt-2 text-sm text-muted-foreground">{notice}</p>
  </div>;
}
