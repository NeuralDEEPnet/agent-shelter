export async function listMyBeings() { return { beings: [], trashed: [], authenticated: false }; }
export async function getBeing() { return null; }
export async function exportMindPack() { return { ok: false, notices: [{ title: "Stub", message: "AiBeing bridge stubbed outside Adaptive workspace." }] }; }
export async function listMarketPublicBeings() { return { beings: [] }; }
export async function browseListings() { return { listings: [], authenticated: false }; }
export async function getListing() { return { ok: false }; }
