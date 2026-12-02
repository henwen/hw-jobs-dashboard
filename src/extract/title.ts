export type RoleFamily = "design_engineer" | "ux_engineer" | "design_technologist" | "creative_developer" | "frontend_engineer" | "product_designer" | "prototyper" | "other";
export type Seniority = "intern" | "junior" | "mid" | "senior" | "staff" | "principal" | "lead" | "founding" | "manager" | "director" | "unknown";

/** Hardware / physical engineering titles that share the words "design engineer" but aren't software design roles. */
export const NON_SOFTWARE_TITLE = /\b(mechanical|electrical|hardware|civil|structural|aerospace|cnc|pcb|analog|asic|silicon|chip|rf|hvac|piping|battery|motor|power generation|manufacturing|mechatronics|optical|thermal|physical design|rtl|fpga|vlsi)\b/i;

export function roleFamilyFromTitle(title: string): RoleFamily {
  const t = title.toLowerCase();
  if (NON_SOFTWARE_TITLE.test(t)) return "other";
  if (/design\s*eng|design engineer|\bdesign eng\b/.test(t)) return "design_engineer";
  if (/ux\s*eng|ui\s*\/?\s*ux engineer|ui engineer/.test(t)) return "ux_engineer";
  if (/design technologist/.test(t)) return "design_technologist";
  if (/creative (developer|technologist|engineer)/.test(t)) return "creative_developer";
  if (/prototyp/.test(t)) return "prototyper";
  if (/front[\s-]?end|frontend|web engineer|ui developer/.test(t)) return "frontend_engineer";
  if (/product designer|ux designer|ui designer|interaction designer/.test(t)) return "product_designer";
  return "other";
}

/** Highest seniority named in the title; "Staff / Principal" -> staff (the floor of the range). */
export function seniorityFromTitle(title: string): Seniority {
  const t = title.toLowerCase();
  if (/\bintern(ship)?\b/.test(t)) return "intern";
  if (/\bfounding\b/.test(t)) return "founding";
  if (/\bdirector\b|\bhead of\b|\bvp\b/.test(t)) return "director";
  if (/\bmanager\b/.test(t)) return "manager";
  if (/\bstaff\b/.test(t)) return "staff";
  if (/\bprincipal\b/.test(t)) return "principal";
  if (/\blead\b/.test(t)) return "lead";
  if (/\bsenior\b|\bsr\.?\b/.test(t)) return "senior";
  if (/\bjunior\b|\bjr\.?\b|\bassociate\b|\bnew grad\b/.test(t)) return "junior";
  if (/\bmid\b|\bii\b/.test(t)) return "mid";
  return "unknown";
}

export const normalizeTitle = (title: string) =>
  title.replace(/\s+/g, " ").replace(/\s*[-–—|,]\s*(remote|americas|emea|europe|us|usa)\b.*$/i, "").trim();
