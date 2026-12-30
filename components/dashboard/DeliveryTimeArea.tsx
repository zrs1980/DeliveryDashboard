"use client";
import { useEffect, useState } from "react";
import { C } from "@/lib/constants";
import { TimeAnalysis } from "@/components/dashboard/TimeAnalysis";
import { MyTimeEntries } from "@/components/dashboard/MyTimeEntries";

type Sub = "analysis" | "entries";

/**
 * Delivery Time tab. Everyone sees the analysis exactly as before; the
 * "Time Entries" subtab appears only for users on the pilot list
 * (lib/my-time-access.ts, asked via /api/my-time/access). Without access there
 * is no subtab bar at all, so the tab looks unchanged.
 */
export function DeliveryTimeArea() {
  const [allowed, setAllowed] = useState(false);
  const [sub, setSub] = useState<Sub>("analysis");

  useEffect(() => {
    fetch("/api/my-time/access")
      .then(r => (r.ok ? r.json() : { allowed: false }))
      .then(b => setAllowed(!!b.allowed))
      .catch(() => setAllowed(false));
  }, []);

  const analysis = <TimeAnalysis title="Delivery Time" filterDepartment="Consulting,PMO,Support,Consulting Manager" />;
  if (!allowed) return analysis;

  const tab = (id: Sub, label: string) => (
    <button key={id} onClick={() => setSub(id)} style={{
      border: 0, background: "none", cursor: "pointer", padding: "8px 14px", fontSize: 13, fontFamily: C.font,
      fontWeight: sub === id ? 700 : 500, color: sub === id ? C.blue : C.textMid,
      borderBottom: `2px solid ${sub === id ? C.blue : "transparent"}`, marginBottom: -1,
    }}>{label}</button>
  );

  return (
    <div>
      <div style={{ display: "flex", gap: 4, borderBottom: `1px solid ${C.border}`, marginBottom: 16 }}>
        {tab("analysis", "Analysis")}
        {tab("entries", "Time Entries")}
      </div>
      {sub === "analysis" ? analysis : <MyTimeEntries />}
    </div>
  );
}
