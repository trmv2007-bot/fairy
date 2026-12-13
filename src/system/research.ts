// Deep research (v1.3): several angles, then read the pages that survive.
//
// One search answers "what is X". Research answers "what is the state of X":
// it runs three differently-angled queries, dedupes by title, then reads up to
// two encyclopedic pages and keeps a labelled excerpt from each. Everything is
// time-stamped and sourced, so the model synthesises evidence instead of
// recalling it. Costs about six HTTP requests, capped and time-limited.
import { fetchPage, searchStructured, type NewsItem, type WikiItem } from './web.js';

const MAX_PAGES = 2;
const MAX_EXCERPT = 1_200;

export interface ResearchFinding {
  query: string;
  title: string;
  source: string;
  date: string;
  url: string;
}

export interface ResearchPage {
  url: string;
  title: string;
  excerpt: string;
}

export interface ResearchBrief {
  question: string;
  queries: string[];
  findings: ResearchFinding[];
  pages: ResearchPage[];
  failures: string[];
  at: string;
}

/** Three angles on one question. Deterministic so results are reproducible. */
export function researchQueries(question: string): string[] {
  const base = question.trim().replace(/\s+/g, ' ').replace(/[?.!]+$/, '');
  if (base === '') return [];
  return [base, `${base} latest developments`, `${base} explained background`].map(q => q.slice(0, 180));
}

export async function deepResearch(
  question: string,
  fetchImpl: typeof fetch,
  now: () => Date = () => new Date(),
): Promise<ResearchBrief> {
  const queries = researchQueries(question);
  if (queries.length === 0) throw new Error('research question is required');

  const failures: string[] = [];
  const settled = await Promise.allSettled(queries.map(q => searchStructured(q, fetchImpl)));

  const seen = new Set<string>();
  const findings: ResearchFinding[] = [];
  const wikiCandidates: WikiItem[] = [];

  for (const [index, result] of settled.entries()) {
    const query = queries[index] ?? '';
    if (result.status === 'rejected') {
      failures.push(`${query}: unreachable`);
      continue;
    }
    const value = result.value;
    for (const failure of value.failures) failures.push(`${query}: ${failure}`);
    const news: NewsItem[] = value.news;
    const wiki: WikiItem[] = value.wiki;
    for (const item of news) {
      const key = item.title.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push({ query, title: item.title, source: item.source, date: item.date, url: item.link });
    }
    for (const item of wiki) {
      const key = item.title.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push({ query, title: item.title, source: 'Wikipedia', date: '', url: item.url });
      wikiCandidates.push(item);
    }
  }

  if (findings.length === 0 && failures.length > 0) {
    throw new Error(`no source answered: ${failures.slice(0, 2).join('; ')}`);
  }

  const pages: ResearchPage[] = [];
  for (const candidate of wikiCandidates.slice(0, MAX_PAGES)) {
    try {
      const page = await fetchPage(candidate.url, fetchImpl);
      const excerpt = page.split('\n').slice(2).join('\n').trim().slice(0, MAX_EXCERPT);
      if (excerpt !== '') pages.push({ url: candidate.url, title: candidate.title, excerpt });
    } catch {
      failures.push(`page read failed: ${candidate.title}`);
    }
  }

  return {
    question: question.trim().slice(0, 300),
    queries,
    findings: findings.slice(0, 18),
    pages,
    failures,
    at: now().toISOString(),
  };
}

/** Render the brief into the evidence block the model receives. */
export function formatResearch(brief: ResearchBrief): string {
  const out: string[] = [`deep_research("${brief.question}") at ${brief.at}`];
  out.push(`ANGLES: ${brief.queries.join(' | ')}`);
  out.push(brief.findings.length > 0
    ? `FINDINGS:\n${brief.findings.map(f => `- ${f.title} | ${f.source}${f.date === '' ? '' : ` | ${f.date}`} | ${f.url}`).join('\n')}`
    : 'FINDINGS: none.');
  if (brief.pages.length > 0) {
    out.push(`READ PAGES:\n${brief.pages.map(p => `## ${p.title} — ${p.url}\n${p.excerpt}`).join('\n\n')}`);
  }
  if (brief.failures.length > 0) out.push(`UNAVAILABLE: ${brief.failures.slice(0, 6).join('; ')}`);
  out.push('Synthesise from the evidence above. Cite publisher and date. Name what is missing instead of guessing.');
  return out.join('\n\n');
}
