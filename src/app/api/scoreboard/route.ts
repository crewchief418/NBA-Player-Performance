import { NextRequest, NextResponse } from "next/server";

type Event = {
  id?: string;
  date?: string;
  status?: { type?: { state?: string; completed?: boolean; shortDetail?: string }; period?: number; displayClock?: string };
  competitions?: Array<{ id?: string; competitors?: Array<{ homeAway?: string; team?: { abbreviation?: string } }>; odds?: any[] }>;
};

type OddsLine = { total: number | null; spread: number | null; priority: number };

const asNumber = (value: unknown): number | null => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

function readOddsTree(root: any): OddsLine[] {
  const found: OddsLine[] = [];
  const seen = new Set<any>();
  const visit = (node: any, depth = 0) => {
    if (!node || typeof node !== "object" || depth > 8 || seen.has(node)) return;
    seen.add(node);
    const total = asNumber(node.overUnder ?? node.total ?? node.totalPoints);
    const spread = asNumber(node.spread ?? node.pointSpread);
    if (total !== null || spread !== null) {
      found.push({
        total,
        spread,
        priority: asNumber(node.provider?.priority ?? node.provider?.id) ?? 999
      });
    }
    if (Array.isArray(node)) {
      for (const child of node) visit(child, depth + 1);
    } else {
      for (const [key, value] of Object.entries(node)) {
        if (key === "provider" || key === "links") continue;
        if (value && typeof value === "object") visit(value, depth + 1);
      }
    }
  };
  visit(root);
  return found;
}

function collectRefs(root: any): string[] {
  const refs: string[] = [];
  const seen = new Set<any>();
  const visit = (node: any, depth = 0) => {
    if (!node || typeof node !== "object" || depth > 7 || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) return node.forEach(value => visit(value, depth + 1));
    for (const key of ["$ref", "ref", "href"]) {
      const value = node[key];
      if (typeof value === "string") {
        try {
          const url = new URL(value, "https://sports.core.api.espn.com");
          if (["sports.core.api.espn.com", "site.api.espn.com"].includes(url.hostname)) refs.push(url.toString());
        } catch { /* Ignore malformed provider references. */ }
      }
    }
    for (const value of Object.values(node)) if (value && typeof value === "object") visit(value, depth + 1);
  };
  visit(root);
  return [...new Set(refs)].slice(0, 20);
}

async function fetchJson(url: string, timeout = 9000): Promise<any | null> {
  try {
    const response = await fetch(url, {
      next: { revalidate: 300 },
      signal: AbortSignal.timeout(timeout),
      headers: { accept: "application/json" }
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

async function loadOdds(eventId: string, competitionId: string, embedded: any[] = []) {
  const sources: any[] = [...embedded];
  const coreBase = "https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba";
  const urls = [
    `${coreBase}/events/${eventId}/competitions/${competitionId}/odds?limit=100`,
    `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=${eventId}`
  ];
  const payloads = await Promise.all(urls.map(url => fetchJson(url, 12000)));
  for (const payload of payloads) if (payload) sources.push(payload);

  const refs = [...new Set(sources.flatMap(collectRefs))].slice(0, 24);
  const referenced = await Promise.all(refs.map(url => fetchJson(url)));
  for (const payload of referenced) if (payload) sources.push(payload);

  const candidates = sources.flatMap(readOddsTree).filter(line => line.total !== null || line.spread !== null);
  candidates.sort((a, b) => a.priority - b.priority);
  const best = candidates.find(line => line.total !== null) ?? candidates[0];
  return {
    total: best?.total ?? null,
    spread: best?.spread ?? null
  };
}

export async function GET(request: NextRequest) {
  const dates = (request.nextUrl.searchParams.get("dates") ?? "").split(",").filter(value => /^\\d{8}$/.test(value)).slice(0, 14);
  if (!dates.length) return NextResponse.json({ games: [] });
  const results = await Promise.all(dates.map(async date => {
    try {
      const response = await fetch(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${date}`, { next: { revalidate: 15 } });
      if (!response.ok) return [];
      const data = await response.json() as { events?: Event[] };
      const games = await Promise.all((data.events ?? []).map(async event => {
        const competition = event.competitions?.[0];
        const competitors = competition?.competitors ?? [];
        const home = competitors.find(team => team.homeAway === "home")?.team?.abbreviation;
        const away = competitors.find(team => team.homeAway === "away")?.team?.abbreviation;
        if (!home || !away || !event.id) return null;
        const normalize = (team: string) => ({ PHX: "PHO", GS: "GSW", NO: "NOP", SA: "SAS", NY: "NYK" } as Record<string, string>)[team] ?? team;
        const status = event.status;
        const state = status?.type?.completed || status?.type?.state === "post" ? "final" : status?.type?.state === "in" ? "live" : "scheduled";
        const gameOdds = await loadOdds(event.id, competition?.id ?? event.id, competition?.odds ?? []);
        const eventDate = event.date ? new Date(event.date) : null;
        const dateParts = eventDate && !Number.isNaN(eventDate.getTime())
          ? new Intl.DateTimeFormat("en-US", { timeZone: "America/Denver", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(eventDate)
          : [];
        const localDate = dateParts.length
          ? `${dateParts.find(part => part.type === "year")?.value}-${dateParts.find(part => part.type === "month")?.value}-${dateParts.find(part => part.type === "day")?.value}`
          : "";
        return {
          date: localDate, home: normalize(home), away: normalize(away), state,
          displayClock: status?.displayClock, period: status?.period,
          total: gameOdds.total, spread: gameOdds.spread
        };
      }));
      return games.filter((game): game is NonNullable<typeof game> => game !== null);
    } catch {
      return [];
    }
  }));
  return NextResponse.json({ games: results.flat() }, {
    headers: { "Cache-Control": "public, s-maxage=15, stale-while-revalidate=30" }
  });
}
