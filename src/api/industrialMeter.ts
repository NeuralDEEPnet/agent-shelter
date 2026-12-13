import { randomUUID } from "node:crypto";
import { db } from "./db";

type MeterInput = {
  customer: string;
  requestKey: string;
  payload: string;
  period: string;
  limit: number;
};
export async function meteredJob(
  input: MeterInput,
  work: () => Promise<unknown>,
) {
  const { customer, requestKey, payload, period, limit } = input;
  const where = { customer_requestKey: { customer, requestKey } };
  const marker = "pending:" + randomUUID();
  // Reserve in one writer transaction. Failed jobs can leave gaps in the slots.
  const saved = await db.$transaction(async (tx) => {
    await tx.industrialReceipt.deleteMany({
      where: {
        customer,
        result: { startsWith: "pending:" },
        createdAt: { lt: new Date(Date.now() - 600000) },
      },
    });
    await tx.$executeRaw`WITH RECURSIVE slots(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM slots WHERE n < ${limit})
    INSERT INTO IndustrialReceipt (customer,requestKey,period,slot,payload,result,createdAt)
    SELECT ${customer},${requestKey},${period},n,${payload},${marker},${new Date()}
    FROM slots WHERE NOT EXISTS (SELECT 1 FROM IndustrialReceipt WHERE period=${period} AND slot=n)
    ORDER BY n LIMIT 1 ON CONFLICT(customer,requestKey) DO NOTHING`;
    return tx.industrialReceipt.findUnique({ where });
  });
  if (!saved)
    return { status: 429, body: { error: "quota_exhausted" } } as const;
  if (saved.payload !== payload)
    return { status: 409, body: { error: "key_conflict" } } as const;
  if (saved.result !== marker) {
    if (saved.result.startsWith("pending:"))
      return {
        status: 409,
        body: { error: "in_progress_retry_same_key" },
      } as const;
    return { status: 200, body: JSON.parse(saved.result) } as const;
  }
  const reserved = { customer, requestKey, result: marker };
  let result;
  try {
    result = JSON.stringify(await work());
  } catch {
    await db.industrialReceipt.deleteMany({ where: reserved });
    return { status: 502, body: { error: "provider_failed" } } as const;
  }
  const completed = await db.industrialReceipt.updateMany({
    where: reserved,
    data: { result },
  });
  if (completed.count !== 1) throw Error("Reservation lost");
  return { status: 200, body: JSON.parse(result) } as const;
}
