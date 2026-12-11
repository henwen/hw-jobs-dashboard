// Mirrors src/export/snapshot.ts (the pipeline side). Keep the two in sync.
export interface Posting {
  id: number;
  company: string;
  domain: string | null;
  stage: string | null;
  /** Recruiting agency posting on behalf of an unnamed client. */
  agency?: boolean;
  title: string;
  role: string;
  seniority: string;
  employment: string;
  posted: string;
  lastSeen: string;
  closed: string | null;
  active: boolean;
  url: string;
  sources: string[];
  salaryMin: number | null;
  salaryMax: number | null;
  salaryMid: number | null;
  equity: boolean | null;
  equityMinPct: number | null;
  equityMaxPct: number | null;
  locations: { raw: string; metro: string | null; country: string | null; workplace: string; scope: string | null }[];
  yearsMin: number | null;
  focus: string | null;
  designSystem: boolean | null;
  portfolio: boolean | null;
  ai: boolean | null;
  extracted: boolean;
  skills: { slug: string; req: "required" | "preferred" | "mentioned" }[];
}

export interface Snapshot {
  meta: {
    generatedAt: string;
    windowMonths: number;
    windowStart: string;
    postings: number;
    datedExcluded: number;
    sources: { slug: string; name: string; url: string }[];
  };
  skills: Record<string, { name: string; category: string }>;
  postings: Posting[];
}
