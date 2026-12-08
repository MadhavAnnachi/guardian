import { connection } from "next/server";
import { getRuntime } from "@/lib/runtime";

export async function GET() {
  await connection();
  const csv = getRuntime().exportCsv();
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="guardian-telemetry.csv"',
      "Cache-Control": "no-store",
    },
  });
}
