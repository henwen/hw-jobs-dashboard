import type { Db } from "../lib/db.js";

export interface SkillRow { id: number; slug: string; name: string; aliases: string[] }

export const normTerm = (t: string) => t.toLowerCase().replace(/[’']/g, "").replace(/\s+/g, " ").replace(/\.$/, "").trim();

/** term -> skill id, using slug, name and aliases (plus a few spelling variants). */
export function buildSkillIndex(skills: SkillRow[]): Map<string, number> {
  const idx = new Map<string, number>();
  const add = (k: string, id: number) => {
    const n = normTerm(k);
    for (const v of [n, n.replace(/[\s.-]/g, ""), n.replace(/-/g, " ")]) if (!idx.has(v)) idx.set(v, id);
  };
  for (const s of skills) { add(s.slug, s.id); add(s.name, s.id); s.aliases.forEach((a) => add(a, s.id)); }
  return idx;
}

export function matchSkill(idx: Map<string, number>, term: string): number | null {
  const n = normTerm(term);
  return idx.get(n) ?? idx.get(n.replace(/[\s.-]/g, "")) ?? idx.get(n.replace(/\s*\(.*\)$/, "")) ?? null;
}

export async function loadSkillIndex(db: Db) {
  const rows = await db.query<SkillRow>(`select id, slug, name, aliases from skills`);
  return buildSkillIndex(rows);
}
