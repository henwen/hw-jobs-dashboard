export interface EnrichedJob {
  source: "ashby_api" | "greenhouse_api" | "lever_api" | "jsonld" | "html_text";
  finalUrl: string;
  title?: string | null;
  descriptionText: string | null;
  descriptionHtml?: string | null;
  employmentType?: "full_time" | "part_time" | "contract" | "internship" | "unknown";
  workplaceType?: "onsite" | "hybrid" | "remote" | "unknown";
  locations?: string[];
  department?: string | null;
  publishedAt?: string | null;
  isListed?: boolean;
  salary?: { min: number | null; max: number | null; currency: string; period: "year" | "month" | "hour" | "unknown" } | null;
  equity?: { has: boolean; text: string | null; min?: number | null; max?: number | null } | null;
  compText?: string | null;
}

export function mapEmployment(v: string | null | undefined): EnrichedJob["employmentType"] {
  const t = (v ?? "").toLowerCase().replace(/[\s_-]/g, "");
  if (t.includes("fulltime")) return "full_time";
  if (t.includes("parttime")) return "part_time";
  if (t.includes("contract") || t.includes("temporary")) return "contract";
  if (t.includes("intern")) return "internship";
  return "unknown";
}

export function mapWorkplace(v: string | null | undefined): EnrichedJob["workplaceType"] {
  const t = (v ?? "").toLowerCase();
  if (t.includes("remote") || t.includes("telecommute")) return "remote";
  if (t.includes("hybrid")) return "hybrid";
  if (t.includes("onsite") || t.includes("on-site") || t.includes("office")) return "onsite";
  return "unknown";
}

export function mapPeriod(v: string | null | undefined): "year" | "month" | "hour" | "unknown" {
  const t = (v ?? "").toLowerCase();
  if (t.includes("year") || t.includes("annual")) return "year";
  if (t.includes("month")) return "month";
  if (t.includes("hour")) return "hour";
  return "unknown";
}
