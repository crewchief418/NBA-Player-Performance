import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ESPN = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba";
const SEASON = 2027;
const CANON: Record<string, string> = {
  ATL:"ATL", BOS:"BOS", BKN:"BRK", CHA:"CHO", CHI:"CHI", CLE:"CLE",
  DAL:"DAL", DEN:"DEN", DET:"DET", GS:"GSW", HOU:"HOU", IND:"IND",
  LAC:"LAC", LAL:"LAL", MEM:"MEM", MIA:"MIA", MIL:"MIL", MIN:"MIN",
  NO:"NOP", NY:"NYK", OKC:"OKC", ORL:"ORL", PHI:"PHI", PHX:"PHO",
  POR:"POR", SAC:"SAC", SA:"SAS", TOR:"TOR", UTAH:"UTA", WSH:"WAS"
};

type EspnTeam = { id: string; abbreviation: string; displayName: string };
type EspnEvent = {
  id: string; date: string; name?: string; competitors: Array<{
    homeAway: string; team_id: string; abbr: string; score?: string;
  }>;
  completed: boolean; status_name?: string; status_detail?: string;
  neutralSite?: boolean;
};

async function espn(path: string, params?: Record<string, string>) {
  const url = new URL(ESPN + path);
  Object.entries(params ?? {}).forEach(([k,v]) => url.searchParams.set(k,v));
  let lastError: unknown;
  for (let attempt=0; attempt<4; attempt++) {
    try {
      const response = await fetch(url, {
        headers: { "User-Agent": "CourtsidePlayerModel/1.0" },
        cache: "no-store",
        signal: AbortSignal.timeout(25000)
      });
      if (response.status === 429 || response.status >= 500) {
        if (attempt < 3) { await new Promise(r => setTimeout(r, (attempt+1)*1500)); continue; }
      }
      if (!response.ok) throw new Error(`ESPN ${response.status} at ${path}`);
      return await response.json();
    } catch (error) {
      lastError = error;
      if (attempt < 3) await new Promise(r => setTimeout(r, (attempt+1)*1000));
    }
  }
  throw lastError ?? new Error("ESPN request failed");
}

function gameDate(date: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Denver" }).format(new Date(date));
}
function numeric(value: unknown): number | null {
  if (value === null || value === undefined || value === "" || value === "--") return null;
  const n = Number(String(value).replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) ? n : null;
}
function made(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(String(value).split("-")[0]);
  return Number.isFinite(n) ? n : null;
}
function displayValue(value: any): unknown {
  if (value && typeof value === "object") return value.displayValue ?? value.value ?? value.text ?? null;
  return value;
}
function minutes(value: unknown): number | null {
  const raw = displayValue(value);
  if (raw === null || raw === undefined || raw === "" || raw === "--" || raw === "DNP") return null;
  const s = String(raw).trim();
  const iso = s.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/i);
  if (iso) {
    const total = Number(iso[1] ?? 0) * 60 + Number(iso[2] ?? 0) + Number(iso[3] ?? 0) / 60;
    return Number.isFinite(total) && total >= 0 && total <= 70 ? total : null;
  }
  if (s.includes(":")) {
    const [m, sec] = s.split(":").map(Number);
    return Number.isFinite(m) && Number.isFinite(sec) ? m + sec/60 : null;
  }
  const n = numeric(s);
  return n !== null && n >= 0 && n <= 70 ? n : null;
}

function asTeam(item: any): EspnTeam {
  const t = item.team ?? item;
  return { id: String(t.id), abbreviation: String(t.abbreviation), displayName: String(t.displayName ?? t.name) };
}

function asEvent(event: any): EspnEvent | null {
  const competition = event.competitions?.[0];
  if (!event.id || !event.date || !competition) return null;
  const status = competition.status?.type ?? {};
  const competitors = (competition.competitors ?? []).map((x: any) => ({
    homeAway: x.homeAway,
    team_id: String(x.team?.id ?? ""),
    abbr: String(x.team?.abbreviation ?? ""),
    score: x.score
  }));
  if (competitors.length !== 2) return null;
  return {
    id: String(event.id), date: event.date, name: event.name,
    competitors, completed: Boolean(status.completed),
    status_name: status.name, status_detail: status.detail,
    neutralSite: Boolean(competition.neutralSite)
  };
}

async function mapLimit<T,U>(items: T[], limit: number, fn: (item:T)=>Promise<U>): Promise<U[]> {
  const results: U[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({length: Math.min(limit, items.length)}, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await fn(items[index]);
    }
  }));
  return results;
}

function normalizeInjuryStatus(value: unknown): string {
  const s = String(value ?? "").trim().toUpperCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  if (/\b(OUT|INACTIVE|IR)\b|INJURED RESERVE/.test(s)) return "OUT";
  if (/\bDOUBTFUL\b/.test(s)) return "DOUBTFUL";
  if (/\bQUESTIONABLE\b/.test(s)) return "QUESTIONABLE";
  if (/\bPROBABLE\b/.test(s)) return "PROBABLE";
  if (/\bDAY TO DAY\b|\bDTD\b/.test(s)) return "DAY-TO-DAY";
  if (/\bAVAILABLE\b|\bACTIVE\b/.test(s)) return "AVAILABLE";
  return s || "UNKNOWN";
}

function collectDepthEntries(root: any) {
  const found: Array<{playerId:string; rank:number; position:string}> = [];
  const seen = new Set<string>();
  const walk = (node: any, inheritedPosition = "") => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { for (const item of node) walk(item, inheritedPosition); return; }
    const posValue = node.position?.displayName ?? node.position?.name ?? node.position?.abbreviation
      ?? (typeof node.position === "string" ? node.position : "")
      ?? node.positionName ?? node.abbreviation ?? "";
    const position = String(posValue || inheritedPosition || node.name || "");
    const athlete = node.athlete ?? node.player;
    const id = athlete?.id ?? node.athleteId ?? node.playerId;
    const rankValue = node.rank ?? node.depth ?? node.order;
    const rank = Number(rankValue);
    if (id !== undefined && Number.isFinite(rank) && rank > 0 && rank <= 20) {
      const key = String(id) + ":" + position;
      if (!seen.has(key)) {
        seen.add(key);
        found.push({playerId:String(id),rank,position:position.slice(0,80)});
      }
    }
    for (const [key,value] of Object.entries(node)) {
      if (key === "athlete" || key === "player") continue;
      const nextPosition = /position|depthchart/i.test(key) ? position : (position || inheritedPosition);
      if (value && typeof value === "object") walk(value,nextPosition);
    }
  };
  walk(root?.depthchart ?? root?.depthChart ?? root);
  return found;
}

async function syncAvailabilityAndDepth(teamRows: Array<EspnTeam & {canonical:string}>, teamDb: Map<string,number>, includeDepth = true) {
  const failures: string[] = [];
  let injuryRows = 0, depthRows = 0;
  try {
    const payload = await espn("/injuries");
    const groups = Array.isArray(payload?.injuries) ? payload.injuries : null;
    if (!groups || payload?.status === "error") throw new Error("ESPN injury feed did not return a valid injuries array");
    const current = new Date();
    const reportDate = new Intl.DateTimeFormat("en-CA",{timeZone:"America/Denver"}).format(current);
    const entries: any[] = [];
    let skippedMissingPlayerId = 0;
    const providerTeamIds = new Map(teamRows.map(team => [String(team.id), team.canonical]));
    for (const group of groups) {
      // ESPN's league injury feed uses {id, displayName, injuries}; it does not
      // include group.team.abbreviation. Resolve the group's ESPN team id instead.
      const teamAbbr = providerTeamIds.get(String(group.id ?? ""));
      const teamId = teamAbbr ? teamDb.get(teamAbbr) ?? null : null;
      for (const item of (group.injuries ?? [])) {
        const athlete = item.athlete ?? {};
        // The injury feed omits athlete.id. The ESPN player-card URL contains
        // the same provider ID used by the roster and box-score feeds.
        const playerHref = (athlete.links ?? []).find((link: any) =>
          Array.isArray(link.rel) && link.rel.includes("playercard")
        )?.href ?? (athlete.links ?? []).find((link: any) =>
          /\/player\//i.test(String(link.href ?? ""))
        )?.href ?? "";
        const playerProviderId = String(athlete.id ?? String(playerHref).match(/\/id\/(\d+)/)?.[1] ?? "");
        if (!playerProviderId) { skippedMissingPlayerId++; continue; }
        entries.push({playerProviderId,teamId,status:normalizeInjuryStatus(`${item.status ?? item.type?.name ?? ""} ${item.shortComment ?? item.longComment ?? item.details ?? item.detail ?? ""}`),
          injury:String(item.shortComment ?? item.longComment ?? item.details ?? item.detail ?? item.type?.description ?? item.type?.name ?? "Injury report"),
          raw:item});
      }
    }
    if (groups.length === 0) throw new Error("ESPN injury feed contained no team groups; existing reports preserved");
    if (entries.length === 0) throw new Error(`ESPN injury feed had ${groups.length} groups but no resolvable player IDs; existing reports preserved`);
    let unmatchedPlayers = 0;
    const resolved: Array<{playerId:number;teamId:number|null;status:string;injury:string;raw:any}> = [];
    for (const item of entries) {
      const player = await pool.query(
        "SELECT id FROM players WHERE provider='espn' AND provider_player_id=$1 LIMIT 1",
        [item.playerProviderId]
      );
      if (!player.rowCount) { unmatchedPlayers++; continue; }
      resolved.push({...item,playerId:Number(player.rows[0].id)});
    }
    if (resolved.length === 0) throw new Error(`ESPN returned ${entries.length} injuries, but none matched the ESPN player IDs in the database; existing reports preserved`);
    // Only clear stale statuses after a non-empty, player-resolved league snapshot is confirmed.
    await pool.query(
      "UPDATE injury_reports SET status='AVAILABLE',injury=NULL,captured_at=now() WHERE report_date=$1 AND source='espn'",
      [reportDate]
    );
    for (const item of resolved) {
      await pool.query(
        `INSERT INTO injury_reports(player_id,team_id,report_date,status,injury,source,captured_at,raw_report)
         VALUES($1,$2,$3,$4,$5,'espn',now(),$6::jsonb)
         ON CONFLICT(player_id,report_date,source) DO UPDATE SET
           team_id=EXCLUDED.team_id,status=EXCLUDED.status,injury=EXCLUDED.injury,
           captured_at=now(),raw_report=EXCLUDED.raw_report`,
        [item.playerId,item.teamId,reportDate,item.status,item.injury,JSON.stringify(item.raw)]
      );
      injuryRows++;
    }
    console.log("ESPN injury snapshot imported", {groups:groups.length,feedEntries:entries.length,
      matchedPlayers:resolved.length,unmatchedPlayers,skippedMissingPlayerId});
  } catch (error) {
    failures.push("Injuries: " + (error instanceof Error ? error.message : String(error)));
  }

  if (includeDepth) {
    try {
      const charts = await mapLimit(teamRows,5,async team => ({
        team,
        payload: await espn(`/teams/${team.id}/depthcharts`)
      }));
      const allEntries = charts.flatMap(({team,payload}) =>
        collectDepthEntries(payload).map(entry => ({...entry,team}))
      );
      if (charts.length !== 30 || allEntries.length < 60) {
        throw new Error(`Depth chart feed incomplete (${allEntries.length} player-position entries); existing roles preserved`);
      }
      // Replace only after all 30 team charts produced a meaningful combined snapshot.
      await pool.query(
        `UPDATE players SET metadata=metadata-'depth_chart_rank'-'depth_chart_position'-'depth_chart_updated_at'-'depth_chart_source'
         WHERE provider='espn'`
      );
      for (const entry of allEntries) {
        const team = entry.team;
        await pool.query(
          `UPDATE players SET metadata=metadata || $1::jsonb,updated_at=now()
           WHERE provider='espn' AND provider_player_id=$2`,
          [JSON.stringify({depth_chart_rank:String(entry.rank),depth_chart_position:entry.position,
            depth_chart_updated_at:new Date().toISOString(),depth_chart_source:"espn"}),entry.playerId]
        );
        depthRows++;
      }
    } catch (error) {
      failures.push("Depth charts: " + (error instanceof Error ? error.message : String(error)));
    }
  }
  return {injuryRows,depthRows,failures};
}


export async function forceAvailabilityRefresh() {
  const teamPayload = await espn("/teams");
  const teams: EspnTeam[] = (teamPayload.sports?.[0]?.leagues?.[0]?.teams ?? [])
    .map(asTeam).filter((t: EspnTeam) => CANON[t.abbreviation]);
  if (teams.length !== 30) throw new Error(`Expected 30 NBA teams; received ${teams.length}`);
  const teamRows = teams.map(team => ({...team,canonical:CANON[team.abbreviation]}));
  const teamDbResult = await pool.query("SELECT id,abbreviation FROM teams");
  const teamDb = new Map<string,number>(teamDbResult.rows.map((r:any) => [r.abbreviation, Number(r.id)]));
  const result = await syncAvailabilityAndDepth(teamRows,teamDb,false);
  await pool.query(
    `INSERT INTO ingestion_runs(provider,dataset,started_at,completed_at,status,records_received,records_written,error_message,metadata)
     VALUES('espn','nba_manual_availability_refresh',now(),now(),$1,30,$2,$3,$4::jsonb)`,
    [result.failures.length ? "completed_with_errors" : "completed",
     result.injuryRows+result.depthRows,result.failures.length ? result.failures.join("\\n") : null,
     JSON.stringify({injury_rows:result.injuryRows,depth_chart_entries:result.depthRows,failures:result.failures})]
  );
  return result;
}


async function nbaJson(url: string) {
  const response = await fetch(url, {headers:{
    "User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept":"application/json,text/plain,*/*","Origin":"https://www.nba.com","Referer":"https://www.nba.com/"
  },cache:"no-store",signal:AbortSignal.timeout(25000)});
  if (!response.ok) throw new Error(`NBA feed ${response.status} at ${url}`);
  return response.json();
}
type NbaScheduleGame = {gameId:string;gameDateUTC?:string;gameDate?:string;homeTeam?:{teamTricode?:string};awayTeam?:{teamTricode?:string}};
const NBA_SLUG_TO_TRICODE:Record<string,string> = {
  atl:"ATL",bos:"BOS",bkn:"BRK",brk:"BRK",cha:"CHO",cho:"CHO",chi:"CHI",cle:"CLE",
  dal:"DAL",den:"DEN",det:"DET",gs:"GSW",gsw:"GSW",hou:"HOU",ind:"IND",lac:"LAC",
  lal:"LAL",mem:"MEM",mia:"MIA",mil:"MIL",min:"MIN",no:"NOP",nop:"NOP",ny:"NYK",
  nyk:"NYK",okc:"OKC",orl:"ORL",phi:"PHI",phx:"PHO",pho:"PHO",por:"POR",sac:"SAC",
  sa:"SAS",sas:"SAS",tor:"TOR",uta:"UTA",utah:"UTA",wsh:"WAS",was:"WAS"
};
async function loadNbaSchedule(events:EspnEvent[]): Promise<NbaScheduleGame[]> {
  let primaryError="";
  try {
    const payload = await nbaJson("https://cdn.nba.com/static/json/staticData/scheduleLeagueV2.json");
    const games = (payload?.leagueSchedule?.gameDates ?? []).flatMap((d:any)=>Array.isArray(d.games)?d.games:[]);
    const valid = games.filter((g:any)=>/^\d{10}$/.test(String(g.gameId??"")));
    if (valid.length) return valid;
    primaryError="official schedule returned no games";
  } catch(error) {
    primaryError=error instanceof Error?error.message:String(error);
  }
  // The static schedule CDN is intermittently blocked. NBA.com’s public games
  // pages still expose the official NBA game IDs needed by the live box-score API.
  const dates=[...new Set(events.map(e=>gameDate(e.date)))];
  const results=await Promise.all(dates.map(async day=>{
    const url="https://www.nba.com/games?date="+day;
    const response=await fetch(url,{headers:{
      "User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Accept":"text/html,application/xhtml+xml","Referer":"https://www.nba.com/"
    },cache:"no-store",signal:AbortSignal.timeout(25000)});
    if(!response.ok)throw new Error("NBA.com games page HTTP "+response.status+" for "+day);
    const html=await response.text();
    const found:NbaScheduleGame[]=[];
    const pattern=/href=["'](?:https?:\/\/www\.nba\.com)?\/game\/([a-z]{2,4})-(?:vs|at)-([a-z]{2,4})-(\d{10})\/box-score/gi;
    for(const match of html.matchAll(pattern)){
      const away=NBA_SLUG_TO_TRICODE[match[1].toLowerCase()];
      const home=NBA_SLUG_TO_TRICODE[match[2].toLowerCase()];
      if(away&&home)found.push({gameId:match[3],gameDateUTC:day+"T12:00:00Z",awayTeam:{teamTricode:away},homeTeam:{teamTricode:home}});
    }
    return found;
  }));
  const fallback=results.flat().filter((g,i,a)=>a.findIndex(x=>x.gameId===g.gameId)===i);
  if(!fallback.length)throw new Error("NBA schedule CDN failed ("+primaryError+"); NBA.com games-page fallback found no game IDs for "+dates.join(", "));
  return fallback;
}
function findNbaGame(event:EspnEvent,schedule:NbaScheduleGame[]) {
  const home=event.competitors.find(x=>x.homeAway==="home"), away=event.competitors.find(x=>x.homeAway==="away");
  if(!home||!away) return undefined;
  const h=CANON[home.abbr]??home.abbr, a=CANON[away.abbr]??away.abbr;
  return schedule.find(g=>{
    const gh=String(g.homeTeam?.teamTricode??""), ga=String(g.awayTeam?.teamTricode??"");
    const gd=g.gameDateUTC??g.gameDate??"";
    return (CANON[gh]??gh)===h && (CANON[ga]??ga)===a && gd && gameDate(gd)===gameDate(event.date);
  });
}
function nbaMinutes(value:unknown):number|null {
  if(value===null||value===undefined||value==="") return null;
  const s=String(displayValue(value)??value).trim();
  const m=s.match(/^PT(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/i);
  if(m){const n=Number(m[1]??0)+Number(m[2]??0)/60;return n>0&&Number.isFinite(n)?n:null;}
  return minutes(s);
}
async function importNbaBoxscore(event:EspnEvent,nbaGame:NbaScheduleGame,teamDb:Map<string,number>,gameDb:Map<string,number>){
  const payload=await nbaJson(`https://cdn.nba.com/static/json/liveData/boxscore/boxscore_${nbaGame.gameId}.json`);
  const game=payload?.game??payload?.boxscore??payload, gameId=gameDb.get(event.id);
  if(!gameId) throw new Error(`Missing database game ${event.id}`);
  const sides=[{side:game.awayTeam,opponent:game.homeTeam},{side:game.homeTeam,opponent:game.awayTeam}];
  let written=0; const client=await pool.connect();
  try{
    await client.query("BEGIN");
    for(const {side,opponent} of sides){
      const raw=String(side?.teamTricode??side?.teamAbbreviation??"");
      const oppRaw=String(opponent?.teamTricode??opponent?.teamAbbreviation??"");
      const teamId=teamDb.get(CANON[raw]??raw), opponentId=teamDb.get(CANON[oppRaw]??oppRaw);
      if(!teamId||!opponentId) throw new Error(`NBA team mapping failed for ${raw}/${oppRaw}`);
      const players=Array.isArray(side.players)?side.players:[];
      if(!players.length) throw new Error(`NBA boxscore has no players for ${raw}`);
      for(const player of players){
        if(player.played===false||player.status==="INACTIVE") continue;
        const st=player.statistics??{}, min=nbaMinutes(st.minutes??st.minutesCalculated??player.minutes);
        const nbaId=String(player.personId??player.playerId??"");
        if(min===null||!nbaId) continue;
        const name=String(player.name??[player.firstName,player.familyName].filter(Boolean).join(" ")??"Unknown").trim();
        const first=player.firstName??name.split(/\s+/)[0]??null, last=player.familyName??name.split(/\s+/).slice(1).join(" ")??null;
        const found=await client.query(`SELECT id FROM players
          WHERE metadata->>'nba_player_id'=$1 OR
            (provider='espn' AND regexp_replace(normalize(lower(full_name), NFD),'[^a-z0-9]','','g')=$2
             AND (metadata->>'roster_team'=$3 OR metadata->>'roster_team' IS NULL))
          ORDER BY CASE WHEN metadata->>'nba_player_id'=$1 THEN 0
                        WHEN metadata->>'roster_team'=$3 THEN 1 ELSE 2 END
          LIMIT 1`,[nbaId,name.toLowerCase().replace(/[^a-z0-9]/g,""),(CANON[raw]??raw)]);
        let playerId:number;
        if(found.rowCount){
          playerId=Number(found.rows[0].id);
          await client.query("UPDATE players SET metadata=metadata || $1::jsonb,updated_at=now() WHERE id=$2",[JSON.stringify({nba_player_id:nbaId,nba_player_name:name}),playerId]);
        }else{
          const ins=await client.query(`INSERT INTO players(provider,provider_player_id,full_name,first_name,last_name,position,active,metadata)
            VALUES('nba',$1,$2,$3,$4,$5,true,$6::jsonb)
            ON CONFLICT(provider,provider_player_id) DO UPDATE SET full_name=EXCLUDED.full_name,updated_at=now() RETURNING id`,
            [nbaId,name,first,last,player.position?.abbreviation??player.position??null,JSON.stringify({nba_player_id:nbaId})]);
          playerId=Number(ins.rows[0].id);
        }
        await client.query(`INSERT INTO player_game_stats
          (game_id,player_id,team_id,opponent_team_id,started,minutes,points,rebounds,assists,threes_made,steals,blocks,turnovers,
           field_goals_made,field_goals_attempted,free_throws_made,free_throws_attempted,source,raw_stats)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,'nba',$18::jsonb)
          ON CONFLICT(game_id,player_id) DO UPDATE SET team_id=EXCLUDED.team_id,opponent_team_id=EXCLUDED.opponent_team_id,
          started=EXCLUDED.started,minutes=EXCLUDED.minutes,points=EXCLUDED.points,rebounds=EXCLUDED.rebounds,assists=EXCLUDED.assists,
          threes_made=EXCLUDED.threes_made,steals=EXCLUDED.steals,blocks=EXCLUDED.blocks,turnovers=EXCLUDED.turnovers,
          field_goals_made=EXCLUDED.field_goals_made,field_goals_attempted=EXCLUDED.field_goals_attempted,
          free_throws_made=EXCLUDED.free_throws_made,free_throws_attempted=EXCLUDED.free_throws_attempted,
          source='nba',raw_stats=EXCLUDED.raw_stats,updated_at=now()`,
          [gameId,playerId,teamId,opponentId,Boolean(player.starter),min,numeric(st.points),numeric(st.reboundsTotal??st.rebounds),
           numeric(st.assists),numeric(st.threePointersMade),numeric(st.steals),numeric(st.blocks),numeric(st.turnovers),
           numeric(st.fieldGoalsMade),numeric(st.fieldGoalsAttempted),numeric(st.freeThrowsMade),numeric(st.freeThrowsAttempted),JSON.stringify(st)]);
        written++;
      }
    }
    if(written<10) throw new Error(`NBA boxscore only mapped ${written} player rows; refusing incomplete import`);
    await client.query("COMMIT");
  }catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}
  return written;
}

async function espnCdnBoxscore(eventId: string) {
  const url = new URL("https://cdn.espn.com/core/nba/boxscore");
  url.searchParams.set("xhr", "1");
  url.searchParams.set("gameId", eventId);
  const response = await fetch(url, {
    headers: { "User-Agent": "CourtsidePlayerModel/1.0", "Accept": "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(25000)
  });
  if (!response.ok) throw new Error(`ESPN CDN boxscore ${response.status} for game ${eventId}`);
  return response.json();
}

function findBoxscorePlayers(payload: any): any[] {
  const seen = new Set<any>();
  const walk = (node: any, depth = 0): any[] | null => {
    if (!node || typeof node !== "object" || depth > 6 || seen.has(node)) return null;
    seen.add(node);
    if (!Array.isArray(node)) {
      const players = node.boxscore?.players;
      if (Array.isArray(players) && players.length) return players;
      for (const value of Object.values(node)) {
        const result = walk(value, depth + 1);
        if (result?.length) return result;
      }
    } else {
      for (const value of node) {
        const result = walk(value, depth + 1);
        if (result?.length) return result;
      }
    }
    return null;
  };
  return walk(payload) ?? [];
}

async function importBoxscore(event: EspnEvent, teamDb: Map<string, number>, teamProviderDb: Map<string, number>, gameDb: Map<string, number>) {
  let summary: any = await espn("/summary", { event: event.id });
  let boxTeams = findBoxscorePlayers(summary);
  let boxscoreSource = "site-summary";
  if (boxTeams.length === 0) {
    // ESPN's Site v2 summary occasionally omits the player boxscore even when
    // the game is final. Retry through ESPN's CDN boxscore package before
    // treating the game as unavailable.
    const cdnPayload = await espnCdnBoxscore(event.id);
    boxTeams = findBoxscorePlayers(cdnPayload);
    if (boxTeams.length > 0) {
      summary = cdnPayload.gamepackageJSON ?? cdnPayload.content?.gamepackageJSON ?? cdnPayload;
      boxscoreSource = "cdn-boxscore";
    }
  }
  if (boxTeams.length === 0) {
    const responseKeys = Object.keys(summary ?? {}).slice(0, 20).join(", ") || "none";
    throw new Error(`ESPN summary and CDN boxscore both returned no player rows (summary keys: ${responseKeys})`);
  }
  const gameId = gameDb.get(event.id);
  if (!gameId) throw new Error(`Missing database game ${event.id}`);
  const sides = event.competitors;
  const home = sides.find(x => x.homeAway === "home");
  const away = sides.find(x => x.homeAway === "away");
  if (!home || !away) throw new Error(`Missing home/away for ${event.id}`);
  // ESPN IDs are the canonical join keys. Never infer a team from a name
  // when ESPN already supplies its team ID.
  const homeDb = teamProviderDb.get(String(home.team_id));
  const awayDb = teamProviderDb.get(String(away.team_id));
  if (!homeDb || !awayDb) {
    throw new Error(`ESPN team ID mapping missing for game ${event.id}: home=${home.team_id}, away=${away.team_id}`);
  }
  if (!gameDb.has(event.id)) throw new Error(`ESPN game ID ${event.id} is not mapped to a database game`);

  // boxTeams was extracted from either the Site API summary or CDN payload above.
  let written = 0;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const side of boxTeams) {
      const providerTeamId = String(side.team?.id ?? side.teamId ?? side.id ?? "");
      const teamId = teamProviderDb.get(providerTeamId);
      if (!teamId) throw new Error(`Unmapped ESPN team ID ${providerTeamId} in game ${event.id}`);
      const opponentId = teamId === homeDb ? awayDb : homeDb;
      const rawStatistics = side.statistics;
      let categories: any[] = Array.isArray(rawStatistics) ? rawStatistics
        : Array.isArray(rawStatistics?.categories) ? rawStatistics.categories
        : Array.isArray(side.stats) ? side.stats : [];
      // ESPN has served both category-grouped box scores and player-row
      // box scores. Normalize the latter into the same category pipeline.
      if (!categories.length && rawStatistics && typeof rawStatistics === "object" &&
          (Array.isArray(rawStatistics.athletes) || Array.isArray(rawStatistics.players) || Array.isArray(rawStatistics.entries))) {
        categories = [rawStatistics];
      }
      if (!categories.length && Array.isArray(side.athletes)) categories = [{athletes:side.athletes,labels:side.labels ?? side.keys}];
      if (!categories.length && Array.isArray(side.players)) categories = [{athletes:side.players,labels:side.labels ?? side.keys}];
      if (categories.length && categories.every((item:any) => item && (item.athlete || item.player || item.athleteId || item.playerId))) {
        categories = [{athletes:categories,labels:side.labels ?? side.keys}];
      }
      for (const category of categories) {
        // ESPN keys are canonical stat abbreviations; prefer them over display labels.
        const rawLabels = category.keys ?? category.labels ?? category.names ?? category.displayNames ?? category.headers ?? [];
        const labels: string[] = Array.isArray(rawLabels)
          ? rawLabels.map((x: any) => String(displayValue(x) ?? x))
          : Object.keys(rawLabels ?? {});
        let athleteRows = category.athletes ?? category.players ?? category.entries ?? category.items ?? [];
        if (!Array.isArray(athleteRows)) athleteRows = [];
        if (!athleteRows.length && (category.athlete || category.player || category.athleteId || category.playerId)) athleteRows = [category];
        for (const athleteRow of athleteRows) {
          const athlete = athleteRow.athlete ?? athleteRow.player ?? athleteRow;
          const playerProviderId = String(athlete.id ?? athleteRow.athleteId ?? athleteRow.playerId ?? athlete.uid ?? "");
          const didNotPlay = athleteRow.didNotPlay === true || String(athleteRow.didNotPlay ?? "").toLowerCase() === "true";
          if (!playerProviderId || didNotPlay) continue;
          const stats: Record<string,string> = {};
          const rawStats = athleteRow.stats ?? athleteRow.statistics ?? athleteRow.values ?? athleteRow.statValues ?? {};
          const fallbackLabels = ["MIN","FG","3PT","FT","OREB","DREB","REB","AST","STL","BLK","TO","PF","+/-","PTS"];
          if (Array.isArray(rawStats)) {
            rawStats.forEach((value: unknown, i: number) => {
              const key = labels[i] ?? fallbackLabels[i] ?? "";
              if (key) stats[String(key).toUpperCase()] = String(displayValue(value) ?? "");
            });
          } else if (Array.isArray(rawStats?.categories)) {
            for (const stat of rawStats.categories) {
              const key = String(stat.name ?? stat.abbreviation ?? stat.label ?? "").toUpperCase();
              if (key) stats[key] = String(displayValue(stat) ?? "");
            }
          } else if (rawStats && typeof rawStats === "object") {
            for (const [key, value] of Object.entries(rawStats)) {
              stats[String(key).toUpperCase()] = String(displayValue(value) ?? "");
            }
          }
          const min = minutes(stats.MIN ?? stats.MINS ?? stats.MINUTES ??
            athleteRow.minutes ?? athleteRow.min ?? athlete.minutes);
          if (min === null) continue;
          const playerName = athlete.fullName ?? athlete.displayName ?? "Unknown";
          const parts = String(playerName).trim().split(/\s+/);
          const firstName = athlete.firstName ?? parts[0] ?? null;
          const lastName = athlete.lastName ?? parts.slice(1).join(" ") ?? null;
          const pos = athlete.position?.abbreviation ?? athlete.position ?? null;
          const playerResult = await client.query(
            `INSERT INTO players(provider,provider_player_id,full_name,first_name,last_name,position,active,metadata)
             VALUES('espn',$1,$2,$3,$4,$5,true,$6::jsonb)
             ON CONFLICT(provider,provider_player_id) DO UPDATE SET
               full_name=EXCLUDED.full_name, first_name=COALESCE(EXCLUDED.first_name,players.first_name),
               last_name=COALESCE(EXCLUDED.last_name,players.last_name),
               position=COALESCE(EXCLUDED.position,players.position), updated_at=now()
             RETURNING id`,
            [playerProviderId, playerName, firstName, lastName, pos, JSON.stringify({espn_id:playerProviderId})]
          );
          const playerId = Number(playerResult.rows[0].id);
          // ESPN boxscore payloads use both abbreviations (PTS/REB/AST) and
          // long-form keys (POINTS/REBOUNDS/ASSISTS). Normalize both before
          // writing canonical numeric columns.
          const statValue = (...keys: string[]) => {
            for (const key of keys) {
              const value = stats[key];
              if (value !== undefined && value !== null && value !== "") return value;
            }
            return null;
          };
          const pointsValue = statValue("PTS","POINTS","POINT");
          const reboundsValue = statValue("REB","REBOUNDS","TOTALREBOUNDS","TOTAL_REBOUNDS");
          const assistsValue = statValue("AST","ASSISTS","ASSIST");
          const stealsValue = statValue("STL","STEALS","STEAL");
          const blocksValue = statValue("BLK","BLOCKS","BLOCK");
          const turnoversValue = statValue("TO","TOV","TURNOVERS","TURNOVER");
          const fg = statValue("FG","FIELDGOALSMADE-FIELDGOALSATTEMPTED","FIELDGOALS");
          const three = statValue("3PT","3P","THREEPOINTFIELDGOALSMADE-THREEPOINTFIELDGOALSATTEMPTED","THREEPOINTFIELDGOALS");
          const ft = statValue("FT","FREETHROWSMADE-FREETHROWSATTEMPTED","FREETHROWS");
          await client.query(
            `INSERT INTO player_game_stats
              (game_id,player_id,team_id,opponent_team_id,started,minutes,points,rebounds,assists,
               threes_made,steals,blocks,turnovers,field_goals_made,field_goals_attempted,
               free_throws_made,free_throws_attempted,source,raw_stats)
             VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,'espn',$18::jsonb)
             ON CONFLICT(game_id,player_id) DO UPDATE SET
               team_id=EXCLUDED.team_id,opponent_team_id=EXCLUDED.opponent_team_id,
               started=EXCLUDED.started,minutes=EXCLUDED.minutes,points=EXCLUDED.points,
               rebounds=EXCLUDED.rebounds,assists=EXCLUDED.assists,threes_made=EXCLUDED.threes_made,
               steals=EXCLUDED.steals,blocks=EXCLUDED.blocks,turnovers=EXCLUDED.turnovers,
               field_goals_made=EXCLUDED.field_goals_made,field_goals_attempted=EXCLUDED.field_goals_attempted,
               free_throws_made=EXCLUDED.free_throws_made,free_throws_attempted=EXCLUDED.free_throws_attempted,
               raw_stats=EXCLUDED.raw_stats,updated_at=now()`,
            [gameId, playerId, teamId, opponentId, Boolean(athleteRow.starter),
             min, numeric(pointsValue), numeric(reboundsValue), numeric(assistsValue), made(three),
             numeric(stealsValue), numeric(blocksValue), numeric(turnoversValue),
             made(fg), numeric(String(fg ?? "").split("-")[1]),
             made(ft), numeric(String(ft ?? "").split("-")[1]), JSON.stringify(stats)]
          );
          written++;
        }
      }
    }
    if (written < 10) {
      const shape = boxTeams.slice(0,2).map((side:any) => {
        const raw = side.statistics;
        const cats = Array.isArray(raw) ? raw : Array.isArray(raw?.categories) ? raw.categories : [];
        return {
          teamId: side.team?.id ?? side.teamId ?? side.id ?? null,
          sideKeys: Object.keys(side ?? {}),
          statisticsType: Array.isArray(raw) ? "array" : typeof raw,
          categoryCount: cats.length,
          firstCategoryKeys: cats[0] && typeof cats[0] === "object" ? Object.keys(cats[0]) : [],
          firstCategoryAthleteCount: Array.isArray(cats[0]?.athletes) ? cats[0].athletes.length : null,
          firstAthleteKeys: cats[0]?.athletes?.[0] ? Object.keys(cats[0].athletes[0]) : [],
          firstAthleteId: cats[0]?.athletes?.[0]?.athlete?.id ?? null,
          firstAthleteDidNotPlay: cats[0]?.athletes?.[0]?.didNotPlay ?? null,
          firstAthleteStats: Array.isArray(cats[0]?.athletes?.[0]?.stats) ? cats[0].athletes[0].stats.slice(0,4) : null,
          canonicalStatKeys: cats[0]?.keys ?? null,
          displayLabels: cats[0]?.labels ?? null
        };
      });
      console.error("ESPN boxscore parsed fewer than 10 player rows", {
        eventId:event.id, source:boxscoreSource, boxTeams:boxTeams.length, written, shape
      });
      throw new Error(`ESPN player parser produced only ${written} rows (source=${boxscoreSource}, teams=${boxTeams.length}, shape=${JSON.stringify(shape)})`);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  return written;
}


let statsNextIndexHtmlPromise:Promise<string>|null=null;
const statsNextPageCache=new Map<string,Promise<{href:string;rows:any[];teams:Set<string>}>>();

function htmlText(value:string):string {
  return value.replace(/<script[\s\S]*?<\/script>/gi,"").replace(/<style[\s\S]*?<\/style>/gi,"")
    .replace(/<[^>]+>/g," ").replace(/&nbsp;|&#160;/gi," ").replace(/&amp;/gi,"&")
    .replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'")
    .replace(/&#(\d+);/g,(_,n)=>String.fromCharCode(Number(n))).replace(/\s+/g," ").trim();
}
function statsNextRows(html:string) {
  const trs=[...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(m=>m[1]);
  const cells=(tr:string)=>[...tr.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(m=>htmlText(m[1]));
  let headerIndex=-1, headers:string[]=[];
  for(let i=0;i<trs.length;i++){const h=cells(trs[i]).map(x=>x.toUpperCase());if(h.includes("PLAYER")&&h.includes("TEAM")&&h.includes("MIN")&&h.includes("PTS")){headerIndex=i;headers=h;break;}}
  if(headerIndex<0) throw new Error("StatsNext player table header not found");
  const out:any[]=[];
  for(const tr of trs.slice(headerIndex+1)){
    const values=cells(tr);if(values.length<headers.length)continue;
    const row:any={};headers.forEach((h,i)=>row[h]=values[i]??"");
    const team=String(row.TEAM??"").toUpperCase(),name=String(row.PLAYER??"").trim(),min=numeric(row.MIN);
    if(name&&team&&min!==null&&min>0&&row.PTS!==undefined)out.push({name,team,minutes:min,points:numeric(row.PTS),rebounds:numeric(row.REB),assists:numeric(row.AST),steals:numeric(row.STL),blocks:numeric(row.BLK),turnovers:numeric(row.TO),fg:String(row.FG??""),three:String(row["3PT"]??""),ft:String(row.FT??""),raw:row});
  }
  if(out.length<10)throw new Error("StatsNext returned only "+out.length+" player lines");
  return out;
}
async function importStatsNextBoxscore(event:EspnEvent,teamDb:Map<string,number>,gameDb:Map<string,number>){
  const gameId=gameDb.get(event.id);if(!gameId)throw new Error("Missing database game "+event.id);
  const home=event.competitors.find(x=>x.homeAway==="home"),away=event.competitors.find(x=>x.homeAway==="away");
  if(!home||!away)throw new Error("Missing home/away teams");
  const homeAbbr=CANON[home.abbr]??home.abbr,awayAbbr=CANON[away.abbr]??away.abbr;
  const utcDay=new Date(event.date).toISOString().slice(0,10);
  const localDay=new Intl.DateTimeFormat("en-CA",{timeZone:"America/New_York",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(event.date));
  const gameDays=[...new Set([localDay,utcDay])];
  if(!statsNextIndexHtmlPromise)statsNextIndexHtmlPromise=(async()=>{const response=await fetch("https://statsnext.com/nba/games",{headers:{"User-Agent":"Mozilla/5.0 CourtsidePlayerModel/1.0","Accept":"text/html"},cache:"no-store",signal:AbortSignal.timeout(25000)});if(!response.ok)throw new Error("StatsNext index HTTP "+response.status);return response.text();})();
  const indexHtml=await statsNextIndexHtmlPromise;
  const hrefs=[...indexHtml.matchAll(/href=["'](\/nba\/games\/\d{4}-\d{2}-\d{2}-[^"']+)["']/gi)].map(m=>m[1]).filter((v,i,a)=>a.indexOf(v)===i);
  const candidates=hrefs.filter(h=>gameDays.some(day=>h.includes("/"+day+"-")));
  if(!candidates.length)throw new Error("StatsNext has no game pages for local/UTC dates "+gameDays.join(" or "));
  let selected:any[]|null=null,selectedUrl="";
  for(let i=0;i<candidates.length;i+=4){
    const batch=await Promise.all(candidates.slice(i,i+4).map(async href=>{
      let pagePromise=statsNextPageCache.get(href);
      if(!pagePromise){pagePromise=(async()=>{const response=await fetch("https://statsnext.com"+href,{headers:{"User-Agent":"Mozilla/5.0 CourtsidePlayerModel/1.0","Accept":"text/html"},cache:"no-store",signal:AbortSignal.timeout(25000)});if(!response.ok)throw new Error("StatsNext game page HTTP "+response.status);const rows=statsNextRows(await response.text()),teams=new Set(rows.map(r=>CANON[r.team]??r.team));return {href,rows,teams};})();statsNextPageCache.set(href,pagePromise);}
      return pagePromise;
    }));
    const match=batch.find(x=>x.teams.has(homeAbbr)&&x.teams.has(awayAbbr));
    if(match){selected=match.rows;selectedUrl=match.href;break;}
  }
  if(!selected)throw new Error("StatsNext had no matching box score for "+awayAbbr+" at "+homeAbbr);
  const client=await pool.connect();let written=0;
  try{
    await client.query("BEGIN");
    for(const row of selected){
      const teamAbbr=CANON[row.team]??row.team,opponentAbbr=teamAbbr===homeAbbr?awayAbbr:homeAbbr;
      if(teamAbbr!==homeAbbr&&teamAbbr!==awayAbbr)continue;
      const teamId=teamDb.get(teamAbbr),opponentId=teamDb.get(opponentAbbr);
      if(!teamId||!opponentId)throw new Error("Team mapping failed for StatsNext row "+row.team);
      const normalized=row.name.toLowerCase().replace(/[^a-z0-9]/g,"");
      const found=await client.query("SELECT id FROM players WHERE regexp_replace(lower(full_name),'[^a-z0-9]','','g')=$1 AND (metadata->>'roster_team'=$2 OR metadata->>'roster_team' IS NULL) ORDER BY CASE WHEN metadata->>'roster_team'=$2 THEN 0 ELSE 1 END LIMIT 1",[normalized,teamAbbr]);
      let playerId:number;
      if(found.rowCount)playerId=Number(found.rows[0].id);
      else{
        const inserted=await client.query("INSERT INTO players(provider,provider_player_id,full_name,first_name,last_name,active,metadata) VALUES('statsnext',$1,$2,$3,$4,true,$5::jsonb) ON CONFLICT(provider,provider_player_id) DO UPDATE SET full_name=EXCLUDED.full_name,updated_at=now() RETURNING id",
          [teamAbbr+":"+normalized,row.name,row.name.split(/\s+/)[0],row.name.split(/\s+/).slice(1).join(" "),JSON.stringify({roster_team:teamAbbr,stats_source:"statsnext"})]);
        playerId=Number(inserted.rows[0].id);
      }
      const pair=(v:string)=>{const m=v.match(/^(\d+)\s*\/\s*(\d+)$/);return m?{made:Number(m[1]),attempted:Number(m[2])}:{made:null,attempted:null};};
      const fg=pair(row.fg),three=pair(row.three),ft=pair(row.ft);
      await client.query("INSERT INTO player_game_stats (game_id,player_id,team_id,opponent_team_id,started,minutes,points,rebounds,assists,threes_made,steals,blocks,turnovers,field_goals_made,field_goals_attempted,free_throws_made,free_throws_attempted,source,raw_stats) VALUES($1,$2,$3,$4,false,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'statsnext',$17::jsonb) ON CONFLICT(game_id,player_id) DO UPDATE SET team_id=EXCLUDED.team_id,opponent_team_id=EXCLUDED.opponent_team_id,minutes=EXCLUDED.minutes,points=EXCLUDED.points,rebounds=EXCLUDED.rebounds,assists=EXCLUDED.assists,threes_made=EXCLUDED.threes_made,steals=EXCLUDED.steals,blocks=EXCLUDED.blocks,turnovers=EXCLUDED.turnovers,field_goals_made=EXCLUDED.field_goals_made,field_goals_attempted=EXCLUDED.field_goals_attempted,free_throws_made=EXCLUDED.free_throws_made,free_throws_attempted=EXCLUDED.free_throws_attempted,source='statsnext',raw_stats=EXCLUDED.raw_stats,updated_at=now()",
        [gameId,playerId,teamId,opponentId,row.minutes,row.points,row.rebounds,row.assists,three.made,row.steals,row.blocks,row.turnovers,fg.made,fg.attempted,ft.made,ft.attempted,JSON.stringify({...row.raw,source_url:"https://statsnext.com"+selectedUrl})]);
      written++;
    }
    if(written<10)throw new Error("StatsNext import mapped only "+written+" rows");
    await client.query("COMMIT");
  }catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}
  return written;
}

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const authorization = request.headers.get("authorization");
  if (!secret || authorization !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const startedAt = new Date();
  let gamesWritten = 0, boxscoresImported = 0, nbaBoxscoresImported = 0, espnFallbackBoxscoresImported = 0, statsNextBoxscoresImported = 0, playerRowsWritten = 0, rosterPlayers = 0;
  const failures: string[] = [];
  try {
    let teams: EspnTeam[] = [];
    try {
      const teamPayload = await espn("/teams");
      teams = (teamPayload.sports?.[0]?.leagues?.[0]?.teams ?? [])
        .map(asTeam).filter((t: EspnTeam) => CANON[t.abbreviation]);
      if (teams.length !== 30) throw new Error(`Expected 30 NBA teams; received ${teams.length}`);
    } catch (error) {
      // ESPN intermittently blocks the league teams endpoint. Reuse the canonical
      // ESPN team IDs already stored in our database so box-score recovery continues.
      console.warn("ESPN teams endpoint unavailable; using saved team directory", error);
      const saved = await pool.query(
        "SELECT abbreviation,provider_team_id,name FROM teams WHERE provider='espn' AND provider_team_id IS NOT NULL"
      );
      teams = saved.rows.map((row:any) => ({
        id:String(row.provider_team_id),
        abbreviation:Object.keys(CANON).find(key => CANON[key] === row.abbreviation) ?? row.abbreviation,
        displayName:String(row.name ?? row.abbreviation)
      }));
      if (teams.length !== 30) throw new Error(`ESPN teams unavailable and saved team directory has only ${teams.length} teams`);
    }

    const teamRows = await mapLimit(teams, 6, async team => {
      const canonical = CANON[team.abbreviation] ?? team.abbreviation;
      await pool.query(
        `UPDATE teams SET provider='espn',provider_team_id=$1,name=$2,updated_at=now() WHERE abbreviation=$3`,
        [team.id, team.displayName, canonical]
      );
      return { ...team, canonical };
    });
    const teamDbResult = await pool.query("SELECT id,abbreviation,provider_team_id FROM teams WHERE provider='espn'");
    const teamDb = new Map<string,number>(teamDbResult.rows.map((r:any) => [r.abbreviation, Number(r.id)]));
    const teamProviderDb = new Map<string,number>(teamDbResult.rows
      .filter((r:any) => r.provider_team_id)
      .map((r:any) => [String(r.provider_team_id), Number(r.id)]));
    if (teamProviderDb.size !== 30) throw new Error(`Expected 30 ESPN team ID mappings; found ${teamProviderDb.size}`);

    let events: EspnEvent[] = [];
    try {
      const scheduleBatches = await mapLimit(teamRows, 6, team =>
        espn(`/teams/${team.id}/schedule`, { season: String(SEASON), seasontype: "2" })
      );
      const eventMap = new Map<string,EspnEvent>();
      for (const payload of scheduleBatches) {
        for (const raw of (payload.events ?? [])) {
          const event = asEvent(raw);
          if (event) eventMap.set(event.id, event);
        }
      }
      events = [...eventMap.values()];
      if (!events.length) throw new Error("ESPN team schedules returned no games");
    } catch (error) {
      // Preserve nightly processing during ESPN outages using the already-synced
      // schedule. This still allows box-score imports and grading for recent finals.
      console.warn("ESPN schedules unavailable; using saved recent games", error);
      const saved = await pool.query(
        `SELECT g.provider_game_id,g.scheduled_start,g.status,g.home_score,g.away_score,
                ht.provider_team_id AS home_provider_id,ht.abbreviation AS home_abbr,
                at.provider_team_id AS away_provider_id,at.abbreviation AS away_abbr
         FROM games g JOIN teams ht ON ht.id=g.home_team_id JOIN teams at ON at.id=g.away_team_id
         WHERE g.provider='espn' AND g.season=$1
           AND g.game_date >= CURRENT_DATE - INTERVAL '5 days'
         ORDER BY g.scheduled_start`,
        [SEASON]
      );
      events = saved.rows.map((row:any) => ({
        id:String(row.provider_game_id),
        date:new Date(row.scheduled_start).toISOString(),
        competitors:[
          {homeAway:"home",team_id:String(row.home_provider_id),abbr:String(row.home_abbr),score:row.home_score == null ? undefined : String(row.home_score)},
          {homeAway:"away",team_id:String(row.away_provider_id),abbr:String(row.away_abbr),score:row.away_score == null ? undefined : String(row.away_score)}
        ],
        completed:row.status === "final",
        status_name:row.status === "final" ? "STATUS_FINAL" : "STATUS_SCHEDULED"
      }));
      if (!events.length) throw new Error("ESPN schedules unavailable and no saved recent games are available: " + (error instanceof Error ? error.message : String(error)));
    }
    const gameDb = new Map<string,number>();
    for (const event of events) {
      const home = event.competitors.find(x => x.homeAway === "home");
      const away = event.competitors.find(x => x.homeAway === "away");
      if (!home || !away) continue;
      const homeAbbr = CANON[home.abbr] ?? home.abbr;
      const awayAbbr = CANON[away.abbr] ?? away.abbr;
      const homeId = teamDb.get(homeAbbr), awayId = teamDb.get(awayAbbr);
      if (!homeId || !awayId) { failures.push(`Unknown teams for game ${event.id}`); continue; }
      const start = new Date(event.date);
      const status = event.completed ? "final"
        : event.status_name === "STATUS_SCHEDULED" ? "scheduled"
        : event.status_name?.includes("POSTPONED") ? "postponed"
        : event.status_name?.includes("CANCEL") ? "cancelled"
        : "in_progress";
      const homeScore = event.completed ? numeric(home.score) : null;
      const awayScore = event.completed ? numeric(away.score) : null;
      const metadata = {
        source:"ESPN", event_name:event.name, neutral_site:event.neutralSite ?? false,
        season_label:"2026-27", espn_status:event.status_name, status_detail:event.status_detail
      };
      const saved = await pool.query(
        `INSERT INTO games(provider,provider_game_id,season,season_type,game_date,scheduled_start,
          home_team_id,away_team_id,status,home_score,away_score,metadata)
         VALUES('espn',$1,$2,'regular',$3,$4,$5,$6,$7,$8,$9,$10::jsonb)
         ON CONFLICT(provider,provider_game_id) DO UPDATE SET
          season=EXCLUDED.season,season_type=EXCLUDED.season_type,game_date=EXCLUDED.game_date,
          scheduled_start=EXCLUDED.scheduled_start,home_team_id=EXCLUDED.home_team_id,
          away_team_id=EXCLUDED.away_team_id,status=EXCLUDED.status,home_score=EXCLUDED.home_score,
          away_score=EXCLUDED.away_score,metadata=EXCLUDED.metadata,updated_at=now()
         RETURNING id`,
        [event.id, SEASON, gameDate(event.date), start, homeId, awayId, status,
         homeScore, awayScore, JSON.stringify(metadata)]
      );
      gameDb.set(event.id, Number(saved.rows[0].id));
      gamesWritten++;
    }

    // Recheck recent finals that still lack a complete player log. NBA.com is primary
    // for player box scores; ESPN remains the schedule/identity source and fallback.
    const cutoff = new Date(Date.now() - 5*24*60*60*1000);
    const recentFinalEvents = events.filter(e => e.completed && new Date(e.date) >= cutoff);
    const existingLogs = await pool.query(
      `SELECT g.provider_game_id, COUNT(pgs.id) FILTER (WHERE pgs.points IS NOT NULL AND pgs.rebounds IS NOT NULL AND pgs.assists IS NOT NULL)::int AS stat_count
       FROM games g LEFT JOIN player_game_stats pgs ON pgs.game_id=g.id
       WHERE g.provider='espn' AND g.season=$1 AND g.status='final'
         AND g.game_date >= CURRENT_DATE - INTERVAL '5 days'
       GROUP BY g.provider_game_id`,
      [SEASON]
    );
    const statCounts = new Map<string,number>(
      existingLogs.rows.map((r:any) => [String(r.provider_game_id), Number(r.stat_count)])
    );
    const recentFinals = recentFinalEvents.filter(e => (statCounts.get(e.id) ?? 0) < 15);
    let nbaSchedule: NbaScheduleGame[] = [];
    try {
      nbaSchedule = await loadNbaSchedule(recentFinals);
      console.log("NBA official schedule loaded for box-score imports", {games:nbaSchedule.length});
    } catch (error) {
      console.warn("NBA official schedule unavailable; ESPN fallback will be used", error);
    }
    const boxResults = await mapLimit(recentFinals, 3, async event => {
      const gameId = gameDb.get(event.id);
      const hasUsableStats = async () => {
        if (!gameId) return 0;
        const result = await pool.query(
          `SELECT COUNT(*)::int AS usable FROM player_game_stats
           WHERE game_id=$1 AND points IS NOT NULL AND rebounds IS NOT NULL AND assists IS NOT NULL`,
          [gameId]
        );
        return Number(result.rows[0]?.usable ?? 0);
      };
      let nbaFailure = "";
      const nbaGame = findNbaGame(event, nbaSchedule);
      if (nbaGame) {
        try {
          const count = await importNbaBoxscore(event, nbaGame, teamDb, gameDb);
          const usable = await hasUsableStats();
          if (count < 10 || usable < 10) throw new Error(`NBA imported ${count} rows but only ${usable} had complete points/rebounds/assists`);
          return {ok:true,count,source:"nba" as const};
        } catch (error) {
          nbaFailure = error instanceof Error ? error.message : String(error);
          console.warn("NBA primary box-score import failed; trying ESPN", {eventId:event.id,nbaGameId:nbaGame.gameId,error:nbaFailure});
        }
      } else {
        nbaFailure = nbaSchedule.length ? "No matching NBA schedule game" : "NBA schedule unavailable";
      }
      let espnFailure = "";
      try {
        const count = await importBoxscore(event, teamDb, teamProviderDb, gameDb);
        const usable = await hasUsableStats();
        if (count < 10 || usable < 10) throw new Error(`ESPN imported ${count} rows but only ${usable} had complete points/rebounds/assists`);
        return {ok:true,count,source:"espn" as const};
      } catch (error) {
        espnFailure = error instanceof Error ? error.message : String(error);
        console.warn("ESPN box-score import incomplete; trying StatsNext", {eventId:event.id,error:espnFailure});
      }
      try {
        const count = await importStatsNextBoxscore(event, teamDb, gameDb);
        const usable = await hasUsableStats();
        if (count < 10 || usable < 10) throw new Error(`StatsNext imported ${count} rows but only ${usable} had complete points/rebounds/assists`);
        return {ok:true,count,source:"statsnext" as const};
      } catch (error) {
        const statsNextFailure = error instanceof Error ? error.message : String(error);
        failures.push(`Game ${event.id}: NBA failed (${nbaFailure}); ESPN failed (${espnFailure}); StatsNext failed (${statsNextFailure})`);
        return {ok:false,count:0,source:"none" as const};
      }
    });
    for (const result of boxResults) if (result.ok) {
      boxscoresImported++;
      if (result.source === "nba") nbaBoxscoresImported++;
      if (result.source === "espn") espnFallbackBoxscoresImported++;
      if (result.source === "statsnext") statsNextBoxscoresImported++;
      playerRowsWritten += result.count;
    }
    // Refresh active players only when every roster request succeeds. A provider
    // outage must not abort box-score imports or deactivate the saved player pool.
    let rosterData: Array<{team: typeof teamRows[number]; athletes:any[]}> = [];
    try {
      rosterData = await mapLimit(teamRows, 6, async team => {
        const payload = await espn(`/teams/${team.id}/roster`, { season: String(SEASON) });
        return { team, athletes: payload.athletes ?? [] };
      });
      if (rosterData.length !== 30 || rosterData.some(x => x.athletes.length === 0)) {
        throw new Error("Roster refresh incomplete; existing active flags were preserved");
      }
      const rosterIds: string[] = [];
      for (const {team, athletes} of rosterData) {
        for (const athlete of athletes) {
          const id = String(athlete.id ?? "");
          if (!id) continue;
          const name = athlete.fullName ?? athlete.displayName ?? "Unknown";
          const parts = String(name).trim().split(/\\s+/);
          const position = athlete.position?.abbreviation ?? athlete.position ?? null;
          await pool.query(
            `INSERT INTO players(provider,provider_player_id,full_name,first_name,last_name,position,
               jersey_number,active,metadata)
             VALUES('espn',$1,$2,$3,$4,$5,$6,true,$7::jsonb)
             ON CONFLICT(provider,provider_player_id) DO UPDATE SET
               full_name=EXCLUDED.full_name,first_name=EXCLUDED.first_name,last_name=EXCLUDED.last_name,
               position=EXCLUDED.position,jersey_number=EXCLUDED.jersey_number,active=true,
               metadata=players.metadata || EXCLUDED.metadata,updated_at=now()`,
            [id,name,athlete.firstName ?? parts[0] ?? null,athlete.lastName ?? parts.slice(1).join(" ") ?? null,
             position,athlete.jersey ?? null,
             JSON.stringify({espn_id:id,roster_season:SEASON,roster_team_id:team.id,roster_team:team.canonical})]
          );
          rosterIds.push(id);
          rosterPlayers++;
        }
      }
      await pool.query(
        "UPDATE players SET active=(provider_player_id = ANY($1::text[])) WHERE provider='espn'",
        [rosterIds]
      );
    } catch (error) {
      failures.push("Roster refresh skipped; existing player pool preserved: " + (error instanceof Error ? error.message : String(error)));
    }

    const availability = await syncAvailabilityAndDepth(teamRows,teamDb);
    failures.push(...availability.failures);

    // Settle saved forecasts against ESPN box scores so real model performance is tracked.
    await pool.query(`
      WITH actuals AS (
        SELECT pgs.game_id,pgs.player_id,pgs.source,v.market_key,v.actual_value
        FROM player_game_stats pgs
        JOIN games g ON g.id=pgs.game_id
        CROSS JOIN LATERAL (VALUES
          ('player_points',pgs.points),('player_rebounds',pgs.rebounds),('player_assists',pgs.assists),
          ('player_threes',pgs.threes_made),('player_steals',pgs.steals),('player_blocks',pgs.blocks),
          ('player_points_rebounds_assists',pgs.points+pgs.rebounds+pgs.assists),('player_points_rebounds',pgs.points+pgs.rebounds),
          ('player_points_assists',pgs.points+pgs.assists),('player_rebounds_assists',pgs.rebounds+pgs.assists)
        ) v(market_key,actual_value)
        WHERE g.status='final' AND g.game_date>=CURRENT_DATE-INTERVAL '30 days'
          AND v.actual_value IS NOT NULL
      )
      INSERT INTO prop_results(game_id,player_id,market_id,actual_value,source)
      SELECT a.game_id,a.player_id,m.id,a.actual_value,a.source
      FROM actuals a JOIN prop_markets m ON m.market_key=a.market_key AND m.active=true
      ON CONFLICT(game_id,player_id,market_id) DO UPDATE
      SET actual_value=EXCLUDED.actual_value,settled_at=now(),source=EXCLUDED.source
    `);
    await pool.query(`
      WITH latest_projections AS (
        SELECT DISTINCT ON(p.game_id,p.player_id,p.market_id) p.*
        FROM projections p
        JOIN games g ON g.id=p.game_id AND g.status='final'
        JOIN model_versions mv ON mv.id=p.model_version_id AND mv.model_key='courtside_player_performance'
        WHERE g.game_date>=CURRENT_DATE-INTERVAL '30 days'
        ORDER BY p.game_id,p.player_id,p.market_id,p.generated_at DESC
      )
      INSERT INTO prediction_grades(projection_id,prop_line_id,result,actual_value,absolute_error,squared_error,graded_at)
      SELECT p.id,NULL,'graded',r.actual_value,abs(p.projected_mean-r.actual_value),
        power(p.projected_mean-r.actual_value,2),now()
      FROM latest_projections p
      JOIN prop_results r ON r.game_id=p.game_id AND r.player_id=p.player_id AND r.market_id=p.market_id
      WHERE coalesce(p.feature_snapshot->>'injury_status','') <> 'OUT'
        AND (p.expected_minutes > 0 OR EXISTS (
          SELECT 1 FROM player_game_stats pgs
          WHERE pgs.game_id=p.game_id AND pgs.player_id=p.player_id
            AND pgs.points IS NOT NULL AND pgs.rebounds IS NOT NULL AND pgs.assists IS NOT NULL
        ))
        AND NOT EXISTS (
          SELECT 1 FROM injury_reports ir
          JOIN games ig ON ig.id=p.game_id
          WHERE ir.player_id=p.player_id AND ir.report_date=ig.game_date
            AND upper(ir.status)='OUT'
        )
        AND NOT EXISTS(SELECT 1 FROM prediction_grades pg WHERE pg.projection_id=p.id AND pg.prop_line_id IS NULL)
    `);

    const recordsReceived = events.length;
    const recordsWritten = gamesWritten + playerRowsWritten + rosterPlayers + availability.injuryRows + availability.depthRows;
    await pool.query(
      `INSERT INTO ingestion_runs(provider,dataset,started_at,completed_at,status,records_received,
         records_written,error_message,metadata)
       VALUES('espn','nba_2026_27_nightly_sync',$1,now(),$2,$3,$4,$5,$6::jsonb)`,
      [startedAt, failures.length ? "completed_with_errors" : "completed",
       recordsReceived, recordsWritten, failures.length ? failures.slice(0,20).join("\n") : null,
       JSON.stringify({season:SEASON,games:gamesWritten,boxscores_imported:boxscoresImported,
         nba_boxscores_imported:nbaBoxscoresImported,espn_fallback_boxscores_imported:espnFallbackBoxscoresImported,statsnext_boxscores_imported:statsNextBoxscoresImported,
         player_game_rows:playerRowsWritten,roster_players:rosterPlayers,injury_rows:availability.injuryRows,depth_chart_entries:availability.depthRows,failures:failures.length})]
    );

    return NextResponse.json({
      success: failures.length === 0, season:"2026-27", games:gamesWritten,
      completed_games_checked:recentFinals.length, boxscores_imported:boxscoresImported,
      nba_boxscores_imported:nbaBoxscoresImported, espn_fallback_boxscores_imported:espnFallbackBoxscoresImported,
      player_game_rows:playerRowsWritten, roster_players:rosterPlayers,
      failures:failures.slice(0,20), started_at:startedAt.toISOString()
    }, { status: failures.length ? 207 : 200 });
  } catch (error) {
    console.error("Nightly ESPN sync failed", error);
    try {
      await pool.query(
        `INSERT INTO ingestion_runs(provider,dataset,started_at,completed_at,status,error_message,metadata)
         VALUES('espn','nba_2026_27_nightly_sync',$1,now(),'failed',$2,$3::jsonb)`,
        [startedAt, error instanceof Error ? error.message : String(error),
         JSON.stringify({games:gamesWritten,boxscores_imported:boxscoresImported,
           nba_boxscores_imported:nbaBoxscoresImported,espn_fallback_boxscores_imported:espnFallbackBoxscoresImported,
           player_game_rows:playerRowsWritten,roster_players:rosterPlayers})]
      );
    } catch (logError) { console.error("Could not record failed sync", logError); }
    return NextResponse.json({ error:"Nightly sync failed" }, { status:500 });
  }
}


export async function POST(request: NextRequest) {
  // The app has no user sign-in. Limit manual refreshes server-side so the public
  // button cannot repeatedly trigger a full ESPN/roster sync.
  try {
    const recent = await pool.query(
      `SELECT started_at FROM ingestion_runs
       WHERE provider='espn' AND dataset='nba_2026_27_nightly_sync'
         AND started_at > now() - interval '10 minutes'
       ORDER BY started_at DESC LIMIT 1`
    );
    if (recent.rowCount) {
      return NextResponse.json({
        error: "A data sync ran recently. Please wait up to 10 minutes before trying again."
      }, { status:429 });
    }
    const secret = process.env.CRON_SECRET;
    if (!secret) return NextResponse.json({error:"Server sync authorization is not configured."},{status:503});
    const internalRequest = new NextRequest(request.url, {
      method:"GET",
      headers:{authorization:`Bearer ${secret}`}
    });
    return GET(internalRequest);
  } catch (error) {
    console.error("Manual game-results refresh failed",error);
    return NextResponse.json({error:"Could not start the game-results update."},{status:500});
  }
}
