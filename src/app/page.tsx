"use client";

import { useEffect, useMemo, useState } from "react";

type Status = { connected: boolean; counts?: Record<string, number>; error?: string };
type ModelDiagnostics = { model?: {version:string}; backtest?: {method:string;metrics:Array<{stat:string;sample_size:number;baseline_mae:string;model_mae:string;model_bias:string;improvement_pct:string}>}; data?: {injury_rows:number;injured_players:number;depth_chart_players:number;saved_projection_rows:number;injury_history_available:boolean}; features?: Array<{name:string;status:string;detail:string}>; savedForecasts?: Array<{market_key:string;sample_size:number;mae:string;bias:string}>; multiSlateValidation?: Array<{market_key:string;calibration_count:number;calibration_dates:number;calibration_start:string|null;calibration_end:string|null;calibration_adjustment:string;calibration_baseline_mae:string|null;calibration_adjusted_mae:string|null;holdout_count:number;holdout_dates:number;holdout_start:string|null;holdout_end:string|null;holdout_baseline_mae:string|null;holdout_adjusted_mae:string|null;holdout_adjusted_bias:string|null}>; performanceTrend?: Array<{game_date:string;market_key:string;sample_size:number;mae:string;bias:string}> };
type WeaknessData = { categories:Array<{market_key:string;display_name:string;sample_count:number;game_dates:number;mae:string;bias:string;error_spread:string}>; players:Array<{full_name:string;market_key:string;display_name:string;sample_count:number;game_dates:number;mae:string;bias:string}>; dates:Array<{game_date:string;market_key:string;display_name:string;sample_count:number;mae:string;bias:string;category_avg_mae:string;is_outlier:boolean}>; rules:{playerMinimumGrades:number;playerMinimumDates:number;dateOutlierMinimumGrades:number;dateOutlierRule:string} };
type ExperimentData = { baselineVersion:string; method:string; summary:{graded_count:number;game_dates:number;categories:number;first_date:string|null;last_date:string|null}; minimums:{calibrationDates:number;minimumDailyGrades:number;minimumTestDates:number;minimumTestGrades:number}; candidates:Array<{market_key:string;strategy:string;test_count:number;test_dates:number;test_start:string;test_end:string;mae:string;bias:string;avg_adjustment:string;baseline_mae:string;improvement_pct:string;candidate_rank:number}>; bestByCategory:Array<{market_key:string;strategy:string;test_count:number;test_dates:number;test_start:string;test_end:string;mae:string;bias:string;avg_adjustment:string;baseline_mae:string;improvement_pct:string;candidate_rank:number}>; bestFeatureWeights:Array<{stat:string;weight:string;current_production_weight:string;calibration_count:number;calibration_dates:number;holdout_count:number;holdout_dates:number;calibration_baseline_mae:string;calibration_mae:string;holdout_baseline_mae:string;holdout_mae:string;holdout_bias:string;holdout_improvement_pct:string;calibration_rank:number}>; promotionAssessment?:{status:string;currentRecentFormWeight:number;candidateRecentFormWeight:number|null;calibrationMae:number|null;holdoutMae:number|null;baselineHoldoutMae:number|null;holdoutImprovementPct:number|null;categoryChecks:Array<{stat:string;sampleOk:boolean;noRegression:boolean;biasOk:boolean;baselineMae:string|null;candidateMae:string|null;bias:string|null}>;canPromote:boolean;reason:string;gates:Record<string,number>}; automation?:{active_version:string;previous_version:string|null;updated_at:string;updated_by:string;history:Array<{id:number;status:string;created_at:string;evaluation:any;candidate_config:any}>}|null };
type RecentFormExperiment = { method:string; windows:number[]; summary:Array<{season:number;player_rows:number;games:number;game_dates:number;first_date:string;last_date:string}>; results:Array<{stat:string;window_games:number;calibration_count:number;calibration_dates:number;holdout_count:number;holdout_dates:number;calibration_mae:string;calibration_bias:string;holdout_mae:string;holdout_bias:string;calibration_rank:number;holdout_improvement_vs_8:string}>; bestByCategory:Array<{stat:string;window_games:number;calibration_count:number;calibration_dates:number;holdout_count:number;holdout_dates:number;calibration_mae:string;calibration_bias:string;holdout_mae:string;holdout_bias:string;calibration_rank:number;holdout_improvement_vs_8:string}> };
type Projection = {
  player_id: number; game_id: number; espn_id?: string | null; full_name: string; roster_team?: string | null;
  position: string | null; game_date: string; scheduled_start?: string | null;
  home_team: string; away_team: string; sample_size: number; avg_minutes: string;
  points: string; rebounds: string; assists: string; threes_made: string;
  steals: string; blocks: string; pra: string; pr: string; pa: string; ra: string;
  starter_probability?: string; depth_chart_rank?: string | null; depth_chart_position?: string | null; injury_status?: string; injury_designator?: string | null; injury_detail?: string; rest_days?: number;
};
type GameGroup = { gameId: number; date: string; tipoff?: string | null; home: string; away: string; players: Projection[] };
type ScoreboardGame = { date: string; home: string; away: string; state: "live" | "final" | "scheduled"; displayClock?: string; period?: number; total?: number | null; spread?: number | null };
type PostgameGameStatus = { game_id:number; game_date:string; home_team:string; away_team:string; stat_rows:number; players_with_stats:number; projection_count:number; eligible_projection_count:number; excluded_out_count:number; graded_count:number; ungraded_count:number; box_score_updated_at:string|null; last_graded_at:string|null };
const stats = [
  ["points","PTS"],["rebounds","REB"],["assists","AST"],
  ["threes_made","3PM"],["steals","STL"],["blocks","BLK"]
] as const;
const combos = [["pra","PRA"],["pr","P+R"],["pa","P+A"],["ra","R+A"]] as const;
const teamNames: Record<string,string> = {
  ATL:"Atlanta Hawks",BOS:"Boston Celtics",BKN:"Brooklyn Nets",CHA:"Charlotte Hornets",
  CHI:"Chicago Bulls",CLE:"Cleveland Cavaliers",DAL:"Dallas Mavericks",DEN:"Denver Nuggets",
  DET:"Detroit Pistons",GSW:"Golden State Warriors",HOU:"Houston Rockets",IND:"Indiana Pacers",
  LAC:"LA Clippers",LAL:"Los Angeles Lakers",MEM:"Memphis Grizzlies",MIA:"Miami Heat",
  MIL:"Milwaukee Bucks",MIN:"Minnesota Timberwolves",NOP:"New Orleans Pelicans",NYK:"New York Knicks",
  OKC:"Oklahoma City Thunder",ORL:"Orlando Magic",PHI:"Philadelphia 76ers",PHO:"Phoenix Suns",
  POR:"Portland Trail Blazers",SAC:"Sacramento Kings",SAS:"San Antonio Spurs",TOR:"Toronto Raptors",
  UTA:"Utah Jazz",WAS:"Washington Wizards"
};
const logoCode: Record<string,string> = {GSW:"gs",NOP:"no",NYK:"ny",PHO:"phx",SAS:"sa",UTA:"utah",WAS:"wsh",BKN:"bkn",BRK:"bkn",CHA:"cha",CHO:"cha",LAC:"lac"};

function safeDate(value: string) {
  if (!value) return null;
  const dateOnly = value.slice(0,10);
  const parsed = new Date(dateOnly + "T12:00:00");
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}
function dateLabel(value: string, options: Intl.DateTimeFormatOptions) {
  const date = safeDate(value);
  return date ? new Intl.DateTimeFormat("en-US", { timeZone:"America/Denver", ...options }).format(date) : "Date TBA";
}
function tipoffLabel(value?: string | null) {
  if (!value) return "TIME TBA";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "TIME TBA" : new Intl.DateTimeFormat("en-US",{hour:"numeric",minute:"2-digit",timeZone:"America/Denver"}).format(date);
}
function TeamMark({abbr,large=false}:{abbr:string;large?:boolean}) {
  const [failed,setFailed] = useState(false);
  const code = logoCode[abbr] ?? abbr.toLowerCase();
  return <div className={large ? "team-mark large" : "team-mark"}>
    {!failed ? <img src={`https://a.espncdn.com/i/teamlogos/nba/500/${code}.png`} alt="" onError={()=>setFailed(true)}/> : <span>{abbr}</span>}
  </div>;
}
function PlayerCard({player}:{player:Projection}) {
  const [expanded,setExpanded] = useState(false);
  const [headshotFailed,setHeadshotFailed] = useState(false);
  return <article className={expanded ? "player-card expanded" : "player-card"}>
    <button className="player-main" onClick={()=>setExpanded(v=>!v)} aria-expanded={expanded}>
      <div className="player-identity">
        <div className="headshot">
          {player.espn_id && !headshotFailed
            ? <img src={`https://a.espncdn.com/i/headshots/nba/players/full/${player.espn_id}.png`} alt="" onError={()=>setHeadshotFailed(true)}/>
            : <span>{player.full_name.split(" ").map(x=>x[0]).slice(0,2).join("")}</span>}
        </div>
        <div className="player-name"><strong>{player.full_name} {player.injury_designator && <em className={`injury-tag injury-${player.injury_designator.toLowerCase()}`} title={`${player.injury_status}${player.injury_detail ? ` — ${player.injury_detail}` : ""}`}>{player.injury_designator}</em>}</strong><span>{player.position || "PLAYER"} <i/> {player.avg_minutes || "—"} MIN AVG</span><small className="player-team"><TeamMark abbr={player.roster_team || "NBA"}/> <b>{teamNames[player.roster_team || ""] || player.roster_team || "TEAM TBD"}</b></small></div>
      </div>
      <div className="primary-stat"><strong>{player.points}</strong><span>PTS</span></div>
      <div className="primary-stat"><strong>{player.rebounds}</strong><span>REB</span></div>
      <div className="primary-stat"><strong>{player.assists}</strong><span>AST</span></div>
      <div className="expand-indicator">{expanded ? "−" : "+"}</div>
    </button>
    {expanded && <div className="player-details">
      <div className="detail-heading"><span>MODEL-ADJUSTED FORECAST</span><b>{player.sample_size} GAME SAMPLE</b></div>
      <div className="stat-grid">{stats.map(([key,label])=><div className="stat-tile" key={key}><span>{label}</span><strong>{player[key]}</strong></div>)}</div>
      <div className="combo-row">{combos.map(([key,label])=><div key={key}><span>{label}</span><strong>{player[key]}</strong></div>)}</div>
      <div className="player-context"><span>PROJECTED MINUTES <b>{player.avg_minutes}</b></span><span>STARTER RATE <b>{player.starter_probability ?? "—"}%</b></span><span>DEPTH <b>{player.depth_chart_rank ? `#${player.depth_chart_rank} ${player.depth_chart_position ?? ""}` : "—"}</b></span><span>REST <b>{player.rest_days == null ? "—" : `${player.rest_days}D`}</b></span>{player.injury_status && <span>AVAILABILITY <b>{player.injury_status}</b></span>}</div>
      <p className="detail-note">Minutes-first forecast using recency-weighted production, current-season form, opponent defense, estimated pace, venue splits and rest. Current ESPN availability reports are applied when available.</p>
    </div>}
  </article>;
}

export default function Home() {
  const [status,setStatus] = useState<Status | null>(null);
  const [model,setModel] = useState<ModelDiagnostics | null>(null);
  const [weaknesses,setWeaknesses] = useState<WeaknessData | null>(null);
  const [weaknessesLoading,setWeaknessesLoading] = useState(false);
  const [weaknessesError,setWeaknessesError] = useState("");
  const [experiments,setExperiments] = useState<ExperimentData | null>(null);
  const [experimentsLoading,setExperimentsLoading] = useState(false);
  const [experimentsError,setExperimentsError] = useState("");
  const [recentForm,setRecentForm] = useState<RecentFormExperiment | null>(null);
  const [recentFormLoading,setRecentFormLoading] = useState(false);
  const [recentFormError,setRecentFormError] = useState("");
  const [rows,setRows] = useState<Projection[]>([]);
  const [loading,setLoading] = useState(true);
  const [search,setSearch] = useState("");
  const [selectedDate,setSelectedDate] = useState("all");
  const [activePage,setActivePage] = useState<"dashboard"|"projections"|"results"|"lab">("dashboard");
  const [mobileMenuOpen,setMobileMenuOpen] = useState(false);
  const [labGuideOpen,setLabGuideOpen] = useState(false);
  const [resultsTab,setResultsTab] = useState<"overview"|"categories"|"players"|"methodology">("overview");
  const [gradedSearch,setGradedSearch] = useState("");
  const [gradedMarket,setGradedMarket] = useState("all");
  const [gradedPage,setGradedPage] = useState(1);
  const [gradedRows,setGradedRows] = useState<Array<{projection_id:number;game_date:string;full_name:string;home_team:string;away_team:string;market_key:string;market_name:string;projected_mean:string;actual_value:string;absolute_error:string;signed_error:string}>>([]);
  const [gradedTotal,setGradedTotal] = useState(0);
  const [gradeSummary,setGradeSummary] = useState<{count:number;mae:number;bias:number;adjustedMae:number;adjustedBias:number}|null>(null);
  const [gradesLoading,setGradesLoading] = useState(false);
  const [trendMarket,setTrendMarket] = useState("player_points");
  const [labMarket,setLabMarket] = useState("points");
  const [labAdjustment,setLabAdjustment] = useState(0);
  const [expandedGames,setExpandedGames] = useState<Record<number,boolean>>({});
  const [installPrompt,setInstallPrompt] = useState<any>(null);
  const [refreshingInjuries,setRefreshingInjuries] = useState(false);
  const [injuryRefreshMessage,setInjuryRefreshMessage] = useState("");
  const [refreshingResults,setRefreshingResults] = useState(false);
  const [resultsRefreshMessage,setResultsRefreshMessage] = useState("");
  const [scoreboard,setScoreboard] = useState<ScoreboardGame[]>([]);
  const [postgameStatus,setPostgameStatus] = useState<PostgameGameStatus[]>([]);
  const [postgameStatusOpen,setPostgameStatusOpen] = useState(false);

  useEffect(() => {
    const availableMarkets = model?.savedForecasts?.map(item => item.market_key) ?? [];
    if (availableMarkets.length && !availableMarkets.includes(labMarket)) {
      setLabMarket(availableMarkets.includes("points") ? "points" : availableMarkets[0]);
    }
  },[model,labMarket]);

  useEffect(() => {
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(()=>{});
    const installHandler = (event: Event) => { event.preventDefault(); setInstallPrompt(event as any); };
    window.addEventListener("beforeinstallprompt", installHandler);
    return () => window.removeEventListener("beforeinstallprompt", installHandler);
  },[]);

  useEffect(() => {
    Promise.all([
      fetch("/api/status").then(r=>r.json()),
      fetch("/api/projections").then(r=>r.json()),
      fetch("/api/results-status").then(r=>r.json())
    ]).then(([s,p,postgame]) => {
      setStatus(s);
      setRows(p.projections ?? []);
      setPostgameStatus(postgame.games ?? []);
      fetch("/api/model").then(r=>r.json()).then(setModel).catch(()=>setModel(null));
    }).catch(()=>setStatus({connected:false})).finally(()=>setLoading(false));
  },[]);

  useEffect(() => {
    let active = true;
    const refreshScoreboard = async () => {
      const dateKeys = [...new Set(rows.map(row => row.game_date.slice(0,10)))].sort().slice(0,14);
      if (!dateKeys.length) return;
      try {
        const response = await fetch("/api/scoreboard?dates=" + dateKeys.map(date => date.replace(/-/g,"")).join(","));
        if (!response.ok) return;
        const data = await response.json();
        if (active) setScoreboard(data.games ?? []);
      } catch { /* Keep the last known game status if the scoreboard is temporarily unavailable. */ }
    };
    refreshScoreboard();
    const timer = window.setInterval(refreshScoreboard, 30000);
    return () => { active = false; window.clearInterval(timer); };
  },[rows]);

  const filtered = useMemo(()=>rows.filter(r=>r.full_name.toLowerCase().includes(search.toLowerCase())),[rows,search]);
  const games = useMemo(()=>{
    const map = new Map<number,GameGroup>();
    filtered.forEach(p=>{
      if(selectedDate !== "all" && p.game_date.slice(0,10) !== selectedDate) return;
      if(!map.has(p.game_id)) map.set(p.game_id,{gameId:p.game_id,date:p.game_date,tipoff:p.scheduled_start,home:p.home_team,away:p.away_team,players:[]});
      map.get(p.game_id)!.players.push(p);
    });
    return [...map.values()].sort((a,b)=>a.date.localeCompare(b.date) || String(a.tipoff).localeCompare(String(b.tipoff)));
  },[filtered,selectedDate]);
  const dates = useMemo(()=>[...new Map(rows.map(r=>[r.game_date.slice(0,10),r.game_date])).entries()].map(([key,value])=>({key,value})).sort((a,b)=>a.key.localeCompare(b.key)),[rows]);
  const counts = status?.counts ?? {};
  const totalPlayers = new Set(filtered.map(r=>r.player_id)).size;
  const labRows = gradedRows;
  const labMetrics = useMemo(()=>({count:gradeSummary?.count ?? 0,baselineMae:gradeSummary?.mae ?? 0,adjustedMae:gradeSummary?.adjustedMae ?? 0,adjustedBias:gradeSummary?.adjustedBias ?? 0}),[gradeSummary]);
  const trendRows = useMemo(()=> (model?.performanceTrend ?? []).filter(row=>row.market_key===trendMarket).sort((a,b)=>a.game_date.localeCompare(b.game_date)),[model,trendMarket]);
  const trendPlot = useMemo(()=>{const values=trendRows.map(x=>Number(x.mae)).filter(Number.isFinite);if(!values.length)return [];const min=Math.min(...values),max=Math.max(...values),range=max-min||1;return trendRows.map((row,index)=>({x:24+(index/Math.max(1,trendRows.length-1))*672,y:170-((Number(row.mae)-min)/range)*138,mae:Number(row.mae),bias:Number(row.bias),date:row.game_date}));},[trendRows]);
  useEffect(()=>{if(model?.savedForecasts?.length && !model.savedForecasts.some(x=>x.market_key===trendMarket))setTrendMarket(model.savedForecasts[0].market_key);},[model,trendMarket]);
  useEffect(()=>{if((activePage!=="results"||resultsTab!=="players") && activePage!=="lab")return;let cancelled=false;const load=async()=>{setGradesLoading(true);try{const params=new URLSearchParams({page:String(gradedPage),pageSize:"100",market:activePage==="lab"?labMarket:gradedMarket,search:activePage==="results"?gradedSearch:"",adjustment:String(labAdjustment)});const response=await fetch("/api/model/player-grades?"+params.toString());if(!response.ok)throw new Error("Unable to load player grades");const data=await response.json();if(!cancelled){setGradedRows(data.rows??[]);setGradedTotal(data.total??0);setGradeSummary(data.summary??null);}}catch{if(!cancelled){setGradedRows([]);setGradedTotal(0);setGradeSummary(null);}}finally{if(!cancelled)setGradesLoading(false);}};load();return()=>{cancelled=true;};},[activePage,resultsTab,gradedPage,gradedSearch,gradedMarket,labMarket,labAdjustment]);
  useEffect(()=>{setGradedPage(1);},[gradedSearch,gradedMarket,labMarket,activePage,resultsTab]);
  useEffect(()=>{if(activePage!=="results"||resultsTab!=="categories")return;let cancelled=false;setWeaknessesLoading(true);setWeaknessesError("");fetch("/api/model/weaknesses").then(r=>{if(!r.ok)throw new Error("Unable to analyze model weaknesses");return r.json();}).then(data=>{if(!cancelled)setWeaknesses(data);}).catch(error=>{if(!cancelled)setWeaknessesError(error instanceof Error?error.message:"Weakness analysis unavailable");}).finally(()=>{if(!cancelled)setWeaknessesLoading(false);});return()=>{cancelled=true;};},[activePage,resultsTab]);
  useEffect(()=>{if(activePage!=="lab")return;let cancelled=false;setExperimentsLoading(true);setExperimentsError("");fetch("/api/model/experiments").then(r=>{if(!r.ok)throw new Error("Unable to run automatic experiments");return r.json();}).then(data=>{if(!cancelled)setExperiments(data);}).catch(error=>{if(!cancelled)setExperimentsError(error instanceof Error?error.message:"Experiment analysis unavailable");}).finally(()=>{if(!cancelled)setExperimentsLoading(false);});return()=>{cancelled=true;};},[activePage]);
  useEffect(()=>{if(activePage!=="lab")return;let cancelled=false;setRecentFormLoading(true);setRecentFormError("");fetch("/api/model/experiments/recent-form").then(r=>{if(!r.ok)throw new Error("Unable to run recent-form experiments");return r.json();}).then(data=>{if(!cancelled)setRecentForm(data);}).catch(error=>{if(!cancelled)setRecentFormError(error instanceof Error?error.message:"Recent-form analysis unavailable");}).finally(()=>{if(!cancelled)setRecentFormLoading(false);});return()=>{cancelled=true;};},[activePage]);


  const navigate = (page:"dashboard"|"projections"|"results"|"lab") => { setActivePage(page); setMobileMenuOpen(false); window.scrollTo({top:0,behavior:"smooth"}); };

  return <>
    <aside className={mobileMenuOpen ? "side-menu side-menu-open" : "side-menu"}>
      <a className="brand side-brand" href="#" onClick={()=>navigate("dashboard")}><img className="brand-icon-image" src="/icon.svg" alt="" /><span><b>COURTSIDE</b><small>PLAYER PERFORMANCE</small></span></a>
      <div className="side-menu-label">WORKSPACE</div>
      <button className={activePage==="dashboard"?"side-link side-link-active":"side-link"} onClick={()=>navigate("dashboard")}><span>⌂</span>Dashboard</button>
      <button className={activePage==="projections"?"side-link side-link-active":"side-link"} onClick={()=>navigate("projections")}><span>◎</span>Projections</button>
      <div className="side-menu-label side-menu-label-spaced">MODEL</div>
      <button className={activePage==="results"?"side-link side-link-active":"side-link"} onClick={()=>navigate("results")}><span>▤</span>Model Results</button>
      <button className={activePage==="lab"?"side-link side-link-active":"side-link"} onClick={()=>navigate("lab")}><span>⌁</span>Model Lab</button>
      <div className="side-menu-spacer"/>
      {installPrompt && <button className="side-install" onClick={async()=>{await installPrompt.prompt();setInstallPrompt(null);}}>INSTALL APP</button>}
      <div className="side-live"><i/> LIVE DATASET <b>2026–27</b></div>
    </aside>
    {mobileMenuOpen && <button className="side-menu-backdrop" aria-label="Close navigation" onClick={()=>setMobileMenuOpen(false)}/>}
    <main className="app-shell">
    <header className="top-nav">
      <button className="mobile-menu-trigger" aria-label="Open navigation" onClick={()=>setMobileMenuOpen(true)}>☰</button>
      <a className="brand mobile-brand" href="#" onClick={()=>navigate("dashboard")}><img className="brand-icon-image" src="/icon.svg" alt="" /><span><b>COURTSIDE</b><small>PLAYER PERFORMANCE MODEL</small></span></a>
      <div className="nav-actions"><div className="nav-status"><i/> LIVE DATASET <span className="season-pill">2026–27</span></div></div>
    </header>

    {labGuideOpen && <div className="lab-guide-backdrop" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)setLabGuideOpen(false);}}>
      <section className="lab-guide-modal" role="dialog" aria-modal="true" aria-labelledby="lab-guide-title">
        <div className="lab-guide-header"><div><div className="kicker">COURTSIDE · FIELD GUIDE</div><h2 id="lab-guide-title">How to use Model Lab</h2><p>A practical guide to testing ideas without accidentally changing the live forecasts.</p></div><button type="button" aria-label="Close guide" onClick={()=>setLabGuideOpen(false)}>×</button></div>
        <div className="lab-guide-content">
          <section><h3>1. What Model Lab is for</h3><p>Model Lab is a research sandbox. It helps answer: <strong>“If we changed how a category is projected, would the forecasts have been closer to what actually happened?”</strong> It is for testing and learning—not for making picks or changing today's player projections.</p><p>It does not use sportsbook player prop lines. Its comparisons use our saved pregame forecasts and actual player box-score results.</p></section>
          <section><h3>2. Projection adjustment test</h3><p>Choose a stat category, then move the slider to add or subtract the same amount from every saved projection in that category. The player table shows how each forecast would have changed.</p><ul><li><strong>Baseline MAE:</strong> the average size of the original miss.</li><li><strong>Average miss with adjustment:</strong> the average miss after applying the slider.</li><li><strong>Change in average miss:</strong> adjusted MAE minus baseline MAE. Negative is better; positive is worse.</li><li><strong>Still too high / low:</strong> average signed error after the slider. Positive means projections remain too high; negative means too low.</li></ul><p><strong>Example:</strong> baseline MAE 4.8 and adjusted MAE 4.5 means the test reduced the average miss by 0.3 stat units.</p></section>
          <section><h3>3. Read the player-level table</h3><ul><li><strong>Projected:</strong> the original saved forecast.</li><li><strong>Adjusted:</strong> the original forecast plus your slider setting.</li><li><strong>Actual:</strong> what the player recorded in the box score.</li><li><strong>Current miss / Adjusted miss:</strong> distance from actual, ignoring direction. Smaller is better.</li></ul><p>This table makes it easier to see whether a category-wide adjustment helps broadly or only helps a few players. It is a sample view, not proof that the change will work on future games.</p></section>
          <section><h3>4. Calibration vs. untouched holdout</h3><p>This is the more important test for deciding whether an idea generalizes:</p><ul><li><strong>Calibration:</strong> older completed game dates. The system calculates one category-level correction from these dates only.</li><li><strong>Learned adjustment:</strong> average actual minus projected in the calibration set. A negative number means the original forecasts tended to run high; positive means they tended to run low.</li><li><strong>Holdout:</strong> the two newest completed game dates. The calibration adjustment is applied unchanged to these newer games. Holdout results are not used to calculate the adjustment.</li><li><strong>Calibration MAE / Holdout MAE:</strong> original error compared with error after the learned adjustment. Lower adjusted MAE means the correction helped that set.</li><li><strong>Holdout bias:</strong> direction of the adjusted misses on the untouched dates. Positive = still too high; negative = still too low.</li></ul><p><strong>What to look for:</strong> an adjustment that improves calibration and also improves holdout is more promising than one that only improves calibration. If calibration improves but holdout gets worse, the adjustment may be overfitting old games.</p></section>
          <section><h3>5. What MAE and bias mean</h3>
          <p><strong>MAE</strong> means mean absolute error: the average distance between projected and actual stats. It ignores whether the forecast was high or low. Lower is better, and the units are the stat itself (points, rebounds, assists, etc.).</p><p><strong>Bias</strong> is the average signed miss. In Model Lab, positive means the projection was higher than the actual result on average; negative means it was lower. Bias near zero is balanced, but a low bias alone does not mean the forecasts are accurate—MAE must be considered too.</p></section>
          <section><h3>6. Automatic model experiments</h3><p>The Experiment Runner tests multiple correction strategies using earlier game dates to calculate each adjustment and later dates to score it. It also reconstructs historical forecasts to compare different blend weights between the last-eight-game baseline and the contextual model.</p><ul><li><strong>Feature-weight calibration:</strong> the 2025–26 season selects the candidate blend weight.</li><li><strong>Feature-weight holdout:</strong> the 2026–27 season evaluates that selected weight without retuning it.</li><li><strong>Live weight:</strong> the percentage currently used by production for that category.</li><li><strong>Holdout change:</strong> positive means the experiment reduced MAE; negative means it increased MAE.</li></ul><p>These tests are diagnostic only. A small improvement is not enough to change production. A candidate must show meaningful, repeatable gains and pass a separate validation before it can be promoted.</p></section>
          <section><h3>7. A sensible testing routine</h3><ol><li>Pick one category and note its sample sizes and baseline MAE.</li><li>Use the slider to explore an idea, but treat this first test as exploratory.</li><li>Check the calibration adjustment and then the untouched holdout MAE.</li><li>Prefer changes that help holdout without creating a large bias or relying on a tiny sample.</li><li>Wait for more game dates before drawing strong conclusions. Never promote a change based on one good slate.</li></ol></section>
          <div className="lab-guide-warning"><strong>Important:</strong> Nothing in Model Lab automatically changes the production model. The slider experiment and calibration/holdout report are diagnostics only. More completed dates and a larger holdout sample are needed before any promotion decision.</div>
        </div>
        <div className="lab-guide-footer"><span>Tip: lower MAE is better; holdout performance matters most.</span><button type="button" onClick={()=>setLabGuideOpen(false)}>GOT IT</button></div>
      </section>
    </div>}
    {activePage==="results" && <section className="model-menu-panel" id="model-lab">
      <div className="model-lab-heading"><div><div className="kicker">UNDER THE HOOD</div><h2>Model results & diagnostics</h2><p>Accuracy checks, saved forecast grades and modeling inputs.</p></div><span className="model-version">VERSION {model?.model?.version ?? "2.0.0"}</span></div>
      <section className={postgameStatusOpen ? "postgame-status-panel open" : "postgame-status-panel"}>
        <button type="button" className="postgame-status-toggle" onClick={()=>setPostgameStatusOpen(v=>!v)} aria-expanded={postgameStatusOpen}>
          <span><span className="kicker">POSTGAME PIPELINE</span><strong>Postgame data status</strong><small>{postgameStatus.length} recent completed games · box scores & grading</small></span>
          <span className="postgame-toggle-action">{postgameStatusOpen ? "HIDE DETAILS" : "VIEW DETAILS"} <b>{postgameStatusOpen ? "−" : "+"}</b></span>
        </button>
        {postgameStatusOpen && <div className="postgame-status-content">
        {postgameStatus.length ? <div className="postgame-status-list">{postgameStatus.map(game=>{
          const boxImported=Number(game.stat_rows)>0;
          const projections=Number(game.eligible_projection_count)||0;
          const excluded=Number(game.excluded_out_count)||0;
          const graded=Number(game.graded_count)||0;
          const ungraded=Math.max(0,Number(game.ungraded_count)||0);
          const gradeState=projections===0?"No saved forecasts":graded>=projections?"Complete":graded>0?"Partial":"Pending";
          const gradeClass=projections===0?"waiting":graded>=projections?"complete":graded>0?"partial":"waiting";
          const stamp=(value:string|null)=>value?new Intl.DateTimeFormat("en-US",{month:"short",day:"numeric",hour:"numeric",minute:"2-digit",timeZone:"America/Denver"}).format(new Date(value))+" MT":"—";
          return <article className="postgame-status-row" key={game.game_id}>
            <div className="postgame-game"><strong>{dateLabel(game.game_date,{month:"short",day:"numeric"})}</strong><span>{game.away_team} @ {game.home_team}</span></div>
            <div className="postgame-stage"><span>BOX SCORE</span><strong className={boxImported?"complete":"waiting"}>{boxImported?"IMPORTED":"NOT IMPORTED"}</strong><small>{boxImported?`${Number(game.players_with_stats).toLocaleString()} players · ${Number(game.stat_rows).toLocaleString()} stat rows`:"No player stats saved"}</small><small>Updated {stamp(game.box_score_updated_at)}</small></div>
            <div className="postgame-stage"><span>PROJECTION GRADING</span><strong className={gradeClass}>{gradeState.toUpperCase()}</strong><small>{graded.toLocaleString()} / {projections.toLocaleString()} eligible projections graded</small>{excluded>0 && <small>{excluded.toLocaleString()} not in box score / no actual stats</small>}<small>{projections?`${ungraded.toLocaleString()} still ungraded`:"No saved projections to grade"}</small><small>Last graded {stamp(game.last_graded_at)}</small></div>
          </article>;
        })}</div> : <p className="model-lab-empty">No recent completed games with saved box scores or projections yet.</p>}
        </div>}
      </section>
      <div className="manual-injury-refresh">
        <div><strong>COMPLETED GAME RESULTS</strong><span>Pull completed player box scores from available providers, save actual stats and grade saved forecasts.</span></div>
        <button type="button" disabled={refreshingResults} onClick={async()=>{
          setRefreshingResults(true);setResultsRefreshMessage("");
          try {
            const response=await fetch("/api/cron/sync",{method:"POST"});
            const result=await response.json();
            if(!response.ok && !result.completed_games_checked) throw new Error(result.error || "Game-results update failed");
            const [nextModel,nextStatus,nextPostgame]=await Promise.all([
              fetch("/api/model").then(r=>r.json()),
              fetch("/api/status").then(r=>r.json()),
              fetch("/api/results-status").then(r=>r.json())
            ]);
            setModel(nextModel);setStatus(nextStatus);setPostgameStatus(nextPostgame.games ?? []);
            const failureDetails=Array.isArray(result.failures) && result.failures.length
              ? " · " + result.failures.slice(0,2).join(" | ")
              : "";
            setResultsRefreshMessage(`Checked ${result.completed_games_checked ?? 0} completed games · imported ${result.boxscores_imported ?? 0} box scores · saved ${result.player_game_rows ?? 0} player stat rows${failureDetails}`);
          } catch(error) {
            setResultsRefreshMessage(error instanceof Error ? error.message : "Game-results update failed");
          } finally { setRefreshingResults(false); }
        }}>{refreshingResults ? "UPDATING…" : "UPDATE GAME RESULTS"}</button>
        {resultsRefreshMessage && <p role="status">{resultsRefreshMessage}</p>}
      </div>
      <div className="manual-injury-refresh">
        <div><strong>LIVE PLAYER AVAILABILITY</strong><span>Pull the latest ESPN injury report and depth charts now.</span></div>
        <button type="button" disabled={refreshingInjuries} onClick={async()=>{
          setRefreshingInjuries(true);setInjuryRefreshMessage("");
          try {
            const response=await fetch("/api/injuries/refresh",{method:"POST"});
            const result=await response.json();
            if(!response.ok) throw new Error(result.error || "Injury refresh failed");
            const [nextModel,nextProjections]=await Promise.all([
              fetch("/api/model").then(r=>r.json()),
              fetch("/api/projections").then(r=>r.json())
            ]);
            setModel(nextModel);setRows(nextProjections.projections ?? []);
            setInjuryRefreshMessage(`Updated: ${result.injury_rows} injury records · ${result.depth_chart_entries} depth-chart entries${result.failures?.length ? " · Some sources unavailable" : ""}`);
          } catch(error) {
            setInjuryRefreshMessage(error instanceof Error ? error.message : "Injury refresh failed");
          } finally { setRefreshingInjuries(false); }
        }}>{refreshingInjuries ? "UPDATING…" : "UPDATE INJURIES"}</button>
        {injuryRefreshMessage && <p role="status">{injuryRefreshMessage}</p>}
      </div>

      <div className="results-tabs" role="tablist" aria-label="Model result views">
        <button className={resultsTab==="overview"?"results-tab active":"results-tab"} onClick={()=>setResultsTab("overview")}>Overview</button>
        <button className={resultsTab==="categories"?"results-tab active":"results-tab"} onClick={()=>setResultsTab("categories")}>Category accuracy</button>
        <button className={resultsTab==="players"?"results-tab active":"results-tab"} onClick={()=>setResultsTab("players")}>Player grades</button>
        <button className={resultsTab==="methodology"?"results-tab active":"results-tab"} onClick={()=>setResultsTab("methodology")}>Methodology</button>
      </div>

      {resultsTab==="overview" && <div className="results-view">
        <div className="results-intro"><div><div className="kicker">MODEL HEALTH</div><h3>How are our forecasts doing?</h3><p>Start with the latest saved forecasts graded against completed NBA box scores.</p></div></div>
        <div className="results-stat-grid">
          <div><span>PERFORMANCE WINDOW</span><strong>{new Set((model?.performanceTrend ?? []).map(x=>x.game_date)).size.toLocaleString()}</strong><small>completed game dates tracked</small></div>
          <div><span>PROP CATEGORIES</span><strong>{model?.savedForecasts?.length ?? 0}</strong><small>markets with actual results</small></div>
          <div><span>MODEL VERSION</span><strong>{model?.model?.version ?? "2.0.0"}</strong><small>current production baseline</small></div>
        </div>
        <div className="results-panel performance-trend-panel"><div className="results-panel-heading"><div><h4>Performance trend over time</h4><p>Daily mean absolute error (MAE). Lower is better; bias below shows whether forecasts tend high or low.</p></div><label className="trend-select-label">CATEGORY<select value={trendMarket} onChange={e=>setTrendMarket(e.target.value)}>{(model?.savedForecasts ?? []).map(item=><option key={item.market_key} value={item.market_key}>{item.market_key.replaceAll("_"," ").toUpperCase()}</option>)}</select></label></div>{trendPlot.length ? <><div className="trend-chart"><svg viewBox="0 0 720 200" role="img" aria-label={trendMarket+" daily mean absolute error trend"}><line x1="24" y1="170" x2="696" y2="170" className="trend-axis"/><line x1="24" y1="32" x2="696" y2="32" className="trend-gridline"/><polyline points={trendPlot.map(point=>point.x+","+point.y).join(" ")} className="trend-line"/>{trendPlot.map(point=><circle key={point.date} cx={point.x} cy={point.y} r="3.5" className="trend-point"><title>{point.date}: MAE {point.mae.toFixed(2)}, bias {point.bias>0?"+":""}{point.bias.toFixed(2)}</title></circle>)}</svg><div className="trend-axis-labels"><span>{trendPlot[0].date}</span><span>{trendPlot[trendPlot.length-1].date}</span></div></div><div className="trend-summary-grid"><div><span>RECENT MAE</span><strong>{trendPlot[trendPlot.length-1].mae.toFixed(2)}</strong></div><div><span>RECENT BIAS</span><strong>{trendPlot[trendPlot.length-1].bias>0?"+":""}{trendPlot[trendPlot.length-1].bias.toFixed(2)}</strong></div><div><span>GRADED SAMPLE</span><strong>{trendRows.reduce((sum,row)=>sum+Number(row.sample_size),0).toLocaleString()}</strong></div></div><p className="backtest-method">Each point represents one completed game date. Daily samples can vary, so look for a sustained direction across multiple dates rather than reacting to one slate.</p></> : <p className="model-lab-empty">Trend data will appear as completed games are graded.</p>}</div>
        <div className="results-panel"><div className="results-panel-heading"><div><h4>Latest category performance</h4><p>Lower average error is better. Bias shows the direction of the model's misses.</p></div><button onClick={()=>setResultsTab("categories")}>VIEW ALL CATEGORIES →</button></div>
          {model?.savedForecasts?.length ? <div className="backtest-table-wrap"><table className="backtest-table"><thead><tr><th>PROP CATEGORY</th><th>GRADED</th><th>AVG ERROR</th><th>BIAS</th></tr></thead><tbody>{model.savedForecasts.slice().sort((a,b)=>Number(a.mae)-Number(b.mae)).map(item=><tr key={item.market_key}><td>{item.market_key.toUpperCase()}</td><td>{Number(item.sample_size).toLocaleString()}</td><td>{item.mae}</td><td className={Number(item.bias)>0?"negative-change":Number(item.bias)<0?"positive-change":""}>{Number(item.bias)>0?"+":""}{item.bias}</td></tr>)}</tbody></table></div> : <p className="model-lab-empty">Saved forecast grades will appear as completed games are matched to pregame projections.</p>}
        </div>
        <div className="results-panel"><div className="results-panel-heading"><div><h4>Walk-forward baseline comparison</h4><p>Historical model performance compared with a simple recent-average baseline.</p></div></div>
          {model?.backtest?.metrics?.length ? <div className="backtest-table-wrap"><table className="backtest-table"><thead><tr><th>STAT</th><th>SAMPLES</th><th>CURRENT AVG MISS</th><th>MODEL MAE</th><th>CHANGE</th></tr></thead><tbody>{model.backtest.metrics.map(metric=><tr key={metric.stat}><td>{metric.stat.toUpperCase()}</td><td>{Number(metric.sample_size).toLocaleString()}</td><td>{metric.baseline_mae}</td><td>{metric.model_mae}</td><td className={Number(metric.improvement_pct)>=0?"positive-change":"negative-change"}>{Number(metric.improvement_pct)>0?"+":""}{metric.improvement_pct}%</td></tr>)}</tbody></table></div> : <p className="model-lab-empty">Historical backtest metrics are loading.</p>}
        </div>
      </div>}

      {resultsTab==="categories" && <div className="results-view">
        <div className="results-intro"><div><div className="kicker">ACCURACY BY MARKET</div><h3>Which stats are we best at?</h3><p>Compare average absolute error and directional bias across every prop category.</p></div></div>
        <div className="results-panel">
          <div className="results-panel-heading"><div><h4>Weakness detection</h4><p>Find recurring errors by category, player and game date. This is diagnostic only; it does not change projections.</p></div></div>
          {weaknessesLoading ? <p className="model-lab-empty">Analyzing graded forecasts…</p> : weaknessesError ? <p className="model-lab-empty">{weaknessesError}</p> : weaknesses ? <>
            <h4 className="subsection-title">Category weaknesses</h4>
            <div className="backtest-table-wrap"><table className="backtest-table"><thead><tr><th>CATEGORY</th><th>GRADES</th><th>GAME DATES</th><th>MAE</th><th>BIAS</th></tr></thead><tbody>{weaknesses.categories.map(item=><tr key={item.market_key}><td>{item.display_name || item.market_key}</td><td>{Number(item.sample_count).toLocaleString()}</td><td>{item.game_dates}</td><td>{item.mae}</td><td>{Number(item.bias)>0?"+":""}{item.bias}</td></tr>)}</tbody></table></div>
            <h4 className="subsection-title">Players needing review</h4>
            <p className="backtest-method">Worst player/category combinations, limited to at least {weaknesses.rules.playerMinimumGrades} graded predictions across {weaknesses.rules.playerMinimumDates} game dates. This avoids flagging one-off misses.</p>
            <div className="backtest-table-wrap"><table className="backtest-table"><thead><tr><th>PLAYER</th><th>CATEGORY</th><th>GRADES</th><th>DATES</th><th>MAE</th><th>BIAS</th></tr></thead><tbody>{weaknesses.players.map((item,index)=><tr key={item.full_name+item.market_key}><td>{item.full_name}</td><td>{item.display_name || item.market_key}</td><td>{item.sample_count}</td><td>{item.game_dates}</td><td>{item.mae}</td><td>{Number(item.bias)>0?"+":""}{item.bias}</td></tr>)}</tbody></table></div>
            <h4 className="subsection-title">Game-date anomalies</h4>
            <p className="backtest-method">Daily misses compared with that category's normal daily MAE. An anomaly is a signal to investigate that slate, not proof the model is broken.</p>
            <div className="backtest-table-wrap"><table className="backtest-table"><thead><tr><th>DATE</th><th>CATEGORY</th><th>GRADES</th><th>MAE</th><th>BIAS</th><th>FLAG</th></tr></thead><tbody>{weaknesses.dates.slice().sort((a,b)=>Number(b.is_outlier)-Number(a.is_outlier)||b.game_date.localeCompare(a.game_date)||Number(b.mae)-Number(a.mae)).map((item,index)=><tr key={item.game_date+item.market_key}><td>{dateLabel(item.game_date,{month:"short",day:"numeric",year:"numeric"})}</td><td>{item.display_name || item.market_key}</td><td>{item.sample_count}</td><td>{item.mae}</td><td>{Number(item.bias)>0?"+":""}{item.bias}</td><td>{item.is_outlier?"REVIEW":"—"}</td></tr>)}</tbody></table></div>
            <p className="backtest-method">Date flag rule: {weaknesses.rules.dateOutlierRule} Minimum {weaknesses.rules.dateOutlierMinimumGrades} grades. Player rankings require repeated evidence. These thresholds are for investigation only.</p>
          </> : <p className="model-lab-empty">Weakness analysis will appear after forecasts are graded.</p>}
        </div>
        <div className="category-card-grid">{(model?.savedForecasts ?? []).slice().sort((a,b)=>Number(a.mae)-Number(b.mae)).map(item=><article className="category-result-card" key={item.market_key}><span>{item.market_key.replaceAll("_"," ").toUpperCase()}</span><strong>{item.mae}</strong><small>AVERAGE ERROR · {Number(item.sample_size).toLocaleString()} GRADES</small><div className={Number(item.bias)>0?"category-bias bias-high":Number(item.bias)<0?"category-bias bias-low":"category-bias"}>Bias {Number(item.bias)>0?"+":""}{item.bias} <em>{Number(item.bias)>0?"tends high":Number(item.bias)<0?"tends low":"balanced"}</em></div></article>)}</div>
        <div className="results-note">A positive bias means projections ran higher than actual results on average. A negative bias means projections ran lower. One slate is a starting point, not enough evidence to change the model.</div>
      </div>}

      {resultsTab==="players" && <div className="results-view">
        <div className="results-intro"><div><div className="kicker">INDIVIDUAL FORECASTS</div><h3>Player-by-player grading</h3><p>Every saved projection matched to an actual box score, with signed error for each stat.</p></div></div>
        <div className="graded-controls"><input value={gradedSearch} onChange={e=>setGradedSearch(e.target.value)} placeholder="Search player or team…" aria-label="Search graded players"/><select value={gradedMarket} onChange={e=>setGradedMarket(e.target.value)} aria-label="Filter by prop category"><option value="all">All categories</option>{(model?.savedForecasts ?? []).map(item=><option key={item.market_key} value={item.market_key}>{item.market_key.replaceAll("_"," ").toUpperCase()}</option>)}</select></div>
        {gradesLoading ? <p className="model-lab-empty">Loading this page of player grades…</p> : gradedRows.length ? <><div className="backtest-table-wrap player-grades-table"><table className="backtest-table"><thead><tr><th>GAME</th><th>PLAYER</th><th>STAT</th><th>PROJECTED</th><th>ACTUAL</th><th>ERROR</th></tr></thead><tbody>{gradedRows.map(item=><tr key={item.projection_id}><td>{dateLabel(item.game_date,{month:"short",day:"numeric"})} {item.away_team}@{item.home_team}</td><td>{item.full_name}</td><td>{item.market_name || item.market_key}</td><td>{Number(item.projected_mean).toFixed(1)}</td><td>{Number(item.actual_value).toFixed(1)}</td><td className={Number(item.signed_error)>0?"negative-change":Number(item.signed_error)<0?"positive-change":""}>{Number(item.signed_error)>0?"+":""}{Number(item.signed_error).toFixed(1)}</td></tr>)}</tbody></table></div><div className="grade-pagination"><span>Showing {(gradedPage-1)*100+1}–{Math.min(gradedPage*100,gradedTotal)} of {gradedTotal.toLocaleString()} matching grades</span><div><button type="button" disabled={gradedPage<=1||gradesLoading} onClick={()=>setGradedPage(p=>Math.max(1,p-1))}>PREVIOUS</button><strong>PAGE {gradedPage} / {Math.max(1,Math.ceil(gradedTotal/100))}</strong><button type="button" disabled={gradedPage>=Math.ceil(gradedTotal/100)||gradesLoading} onClick={()=>setGradedPage(p=>p+1)}>NEXT</button></div></div></> : <p className="model-lab-empty">No player grades match those filters yet.</p>}
        <p className="backtest-method">Positive error means the model projected too high; negative error means it projected too low. Showing 100 rows per page; search and category filters run on the server.</p>
      </div>}

      {resultsTab==="methodology" && <div className="results-view">
        <div className="results-intro"><div><div className="kicker">HOW THE MODEL WORKS</div><h3>Inputs, validation and limitations</h3><p>See what the model currently uses and what is still being collected.</p></div></div>
        <div className="feature-grid">{(model?.features ?? []).map(feature=><div className="feature-item" key={feature.name}><div><strong>{feature.name}</strong><span className={feature.status==="active"?"feature-active":"feature-waiting"}>{feature.status==="active"?"ACTIVE":"COLLECTING DATA"}</span></div><p>{feature.detail}</p></div>)}</div>
        <div className="results-panel"><div className="results-panel-heading"><div><h4>Validation approach</h4><p>{model?.backtest?.method ?? "Walk-forward validation uses only information available before each game."}</p></div></div><p className="backtest-method">Current injury reports: {model?.data?.injured_players ?? 0} players. Historical injury and depth-chart snapshots are not available, so availability and lineup adjustments are excluded from historical backtest scores. Saved forecast grades are separate from historical backtest metrics and represent actual pregame forecasts.</p></div>
      </div>}
    </section>}

    {activePage==="dashboard" && <section className="hero">
      <div className="hero-copy">
        <div className="kicker"><span/> THE DAILY BOARD <span className="kicker-line"/></div>
        <h1>Know the player.<br/><em>Know the performance.</em></h1>
        <p>Independent NBA player forecasts built from historical performance, projected minutes, role, opponent defense and game context. No sportsbook lines. No market influence.</p>
        <div className="hero-foot"><span className="hero-dot"/> {loading ? "UPDATING THE BOARD" : `${totalPlayers} PLAYERS ON THE BOARD`} <span className="hero-separator"/> {games.length} MATCHUPS</div>
      </div>
      <div className="hero-art" aria-hidden="true"><div className="orbit orbit-one"/><div className="orbit orbit-two"/><div className="ball"><div className="ball-lines"/></div><span className="art-label">PURE<br/>PERFORMANCE</span><span className="art-number">01 / 27</span></div>
    </section>}

    {activePage==="dashboard" && <section className="overview-strip">
      <div><span>PLAYER DATABASE</span><strong>{counts.players?.toLocaleString?.() ?? "—"}</strong><small>PLAYER PROFILES</small></div>
      <div><span>GAME HISTORY</span><strong>{counts.player_game_stats?.toLocaleString?.() ?? "—"}</strong><small>PLAYER BOX SCORES</small></div>
      <div><span>GAMES TRACKED</span><strong>{counts.games?.toLocaleString?.() ?? "—"}</strong><small>2021–22 TO PRESENT</small></div>
      <div className="model-status"><span>MODEL STATUS</span><strong><i/> MODEL v2.0 ACTIVE</strong><small>MINUTES + MATCHUP ADJUSTED</small></div>
    </section>}

    {(activePage==="dashboard" || activePage==="projections") && <section className="board-section" id="projections">
      <div className="section-heading">
        <div><div className="kicker">ON THE COURT</div><h2>Upcoming matchups</h2><p>Explore player forecasts by game. Tap any player to open the full stat profile.</p></div>
        <div className="board-controls"><label className="search-box"><span>⌕</span><input aria-label="Search players" placeholder="Find a player" value={search} onChange={e=>setSearch(e.target.value)}/></label></div>
      </div>
      <div className="date-filter"><button className={selectedDate==="all"?"selected":""} onClick={()=>setSelectedDate("all")}>ALL GAMES</button>{dates.map(d=><button key={d.key} className={selectedDate===d.key?"selected":""} onClick={()=>setSelectedDate(d.key)}>{dateLabel(d.value,{weekday:"short",month:"short",day:"numeric"}).toUpperCase()}</button>)}</div>
      {loading ? <div className="loading-state"><div className="loader"/>Building the player board…</div>
      : games.length ? <div className="game-list">{games.map(game=>{ const normalizeCode=(value:string)=>({PHX:"PHO",GS:"GSW",NO:"NOP",NOH:"NOP",SA:"SAS",NY:"NYK",WSH:"WAS",BKN:"BRK",NJN:"BRK",CHA:"CHO",UTH:"UTA",UTAH:"UTA"} as Record<string,string>)[value.trim().toUpperCase()] ?? value.trim().toUpperCase(); const liveStatus=scoreboard.find(item=>item.date.slice(0,10)===game.date.slice(0,10) && normalizeCode(item.home)===normalizeCode(game.home) && normalizeCode(item.away)===normalizeCode(game.away)); const hasVegasProjection=typeof liveStatus?.total==="number" && typeof liveStatus?.spread==="number"; const awayImplied=hasVegasProjection ? (liveStatus!.total!+liveStatus!.spread!)/2 : null; const homeImplied=hasVegasProjection ? (liveStatus!.total!-liveStatus!.spread!)/2 : null; const formatVegasScore=(score:number)=>Number.isInteger(score)?String(score):score.toFixed(1); return <section className="game-card" key={game.gameId}>
        <button type="button" className="game-header game-header-toggle" onClick={()=>setExpandedGames(v=>({...v,[game.gameId]:!v[game.gameId]}))} aria-expanded={!!expandedGames[game.gameId]}>
          <div className="game-date"><strong>{dateLabel(game.date,{weekday:"short",month:"short",day:"numeric"})}</strong><span>{tipoffLabel(game.tipoff)} MT</span>{liveStatus?.state==="live" && <span className="game-status-badge game-status-live"><i/>Live</span>}{liveStatus?.state==="final" && <span className="game-status-badge game-status-final">Final</span>}</div>
          <div className="matchup">
            <div className="team-side"><TeamMark abbr={game.away} large/><div><strong>{game.away}</strong><span>{teamNames[game.away] ?? game.away}</span>{awayImplied !== null && <small className="team-implied-score">{formatVegasScore(awayImplied)}</small>}</div></div>
            {hasVegasProjection ? <div className="matchup-vegas-total"><span>VEGAS TOTAL</span><strong>{liveStatus!.total!.toFixed(1)}</strong></div> : <span className="at-symbol">@</span>}
            <div className="team-side home-side"><TeamMark abbr={game.home} large/><div><strong>{game.home}</strong><span>{teamNames[game.home] ?? game.home}</span>{homeImplied !== null && <small className="team-implied-score">{formatVegasScore(homeImplied)}</small>}</div></div>
          </div>
          {typeof liveStatus?.total === "number" && !hasVegasProjection && <div className="game-total"><span>ESPN GAME TOTAL</span><strong>{liveStatus.total}</strong></div>}
          <div className="game-count">{game.players.length}<span>PLAYER<br/>FORECASTS</span>{game.players.some(p=>p.injury_designator) && <small className="game-injury-count">{game.players.filter(p=>p.injury_designator).length} INJURY TAGS</small>}</div>
          <span className="game-toggle-indicator" aria-hidden="true">{expandedGames[game.gameId] ? "−" : "+"}</span>
        </button>
        {expandedGames[game.gameId] && <div className="player-list">{game.players.some(p=>p.injury_designator) && <div className="game-injury-report"><div className="game-injury-title">INJURY REPORT <span>{game.players.filter(p=>p.injury_designator).length} LISTED</span></div><div className="game-injury-items">{game.players.filter(p=>p.injury_designator).sort((a,b)=>String(a.injury_designator).localeCompare(String(b.injury_designator)) || a.full_name.localeCompare(b.full_name)).map(p=><span key={p.player_id}><b className={`injury-tag injury-${p.injury_designator?.toLowerCase()}`}>{p.injury_designator}</b>{p.full_name} <small>{p.injury_status}</small></span>)}</div></div>} {game.players.sort((a,b)=>Number(b.avg_minutes)-Number(a.avg_minutes) || Number(b.points)-Number(a.points) || a.full_name.localeCompare(b.full_name)).map(player=><PlayerCard key={player.player_id} player={player}/>)}</div>}
      </section>})}</div>
      : <div className="empty-state"><div className="empty-ball">◎</div><h3>{rows.length ? "No players match that search" : "The next slate is loading"}</h3><p>{rows.length ? "Try a different player name or clear your search." : "Player forecasts will appear here when upcoming games and recent player logs are available."}</p></div>}
    </section>}
    {activePage==="lab" && <section className="model-lab-workspace">
      <div className="lab-hero"><div><div className="kicker">MODEL DEVELOPMENT · EXPERIMENT SANDBOX</div><h1>Model Lab</h1><p>Test a controlled adjustment against saved forecasts and actual box scores. Experiments are isolated from the live model.</p></div><div className="lab-hero-actions"><span className="model-version">LIVE BASELINE v{model?.model?.version ?? "2.0.0"}</span><button type="button" className="lab-guide-trigger" onClick={()=>setLabGuideOpen(true)}>MODEL LAB GUIDE <span>↗</span></button></div></div>
      <div className="lab-safety-note"><strong>EXPERIMENT ONLY</strong><span>These results reuse the selected graded sample to explore an adjustment. They are in-sample diagnostics, not proof of future improvement. Nothing here changes production projections.</span></div>
      <div className="lab-experiment-grid">
        <section className="lab-control-panel"><div className="lab-panel-kicker">EXPERIMENT 01</div><h2>Projection adjustment test</h2><p>Raise or lower every projection in one stat category and see whether the predictions would have landed closer to the actual results.</p>
          <label className="lab-field">PROP CATEGORY<select value={labMarket} onChange={e=>setLabMarket(e.target.value)}>{(model?.savedForecasts ?? []).map(item=><option key={item.market_key} value={item.market_key}>{item.market_key.replaceAll("_"," ").toUpperCase()}</option>)}</select></label>
          <div className="lab-adjustment-heading"><label htmlFor="lab-adjustment">RAISE / LOWER EACH PROJECTION BY</label><strong>{labAdjustment>0?"+":""}{labAdjustment.toFixed(1)}</strong></div>
          <input id="lab-adjustment" className="lab-range" type="range" min="-3" max="3" step="0.1" value={labAdjustment} onChange={e=>setLabAdjustment(Number(e.target.value))}/>
          <div className="lab-range-labels"><span>−3.0 LOWER</span><span>NO CHANGE</span><span>+3.0 HIGHER</span></div>
          <button className="lab-reset" type="button" onClick={()=>setLabAdjustment(0)}>RESET EXPERIMENT</button>
        </section>
        <section className="lab-results-panel"><div className="lab-panel-kicker">SAMPLE RESULTS</div><h2>{labMetrics.count.toLocaleString()} graded forecasts</h2><p>{labMarket.replaceAll("_"," ").toUpperCase()} · saved pregame projections</p>
          <div className="lab-metric-grid"><div><span>BASELINE MAE</span><strong>{labMetrics.count?labMetrics.baselineMae.toFixed(2):"—"}</strong></div><div><span>AVG MISS WITH ADJUSTMENT</span><strong>{labMetrics.count?labMetrics.adjustedMae.toFixed(2):"—"}</strong></div><div><span>CHANGE IN AVG MISS</span><strong className={labMetrics.adjustedMae<labMetrics.baselineMae?"positive-change":labMetrics.adjustedMae>labMetrics.baselineMae?"negative-change":""}>{labMetrics.count?(labMetrics.adjustedMae-labMetrics.baselineMae>0?"+":"")+(labMetrics.adjustedMae-labMetrics.baselineMae).toFixed(2):"—"}</strong></div><div><span>STILL TOO HIGH / LOW</span><strong>{labMetrics.count?(labMetrics.adjustedBias>0?"+":"")+labMetrics.adjustedBias.toFixed(2):"—"}</strong></div></div>
          <div className="lab-verdict">{!labMetrics.count?"No completed-game grades are available for this category yet.":labMetrics.adjustedMae<labMetrics.baselineMae?`This adjustment improved the average miss by ${(labMetrics.baselineMae-labMetrics.adjustedMae).toFixed(2)}. That is a promising result on these games, but it needs to work on new game dates too.`:labMetrics.adjustedMae>labMetrics.baselineMae?`This adjustment made the average miss worse by ${(labMetrics.adjustedMae-labMetrics.baselineMae).toFixed(2)} on these games.`:"This adjustment did not change the average miss on these games."}</div><p className="backtest-method">Average miss = how far the projection was from the actual stat, ignoring whether it was high or low. Example: a projection of 25 when the player scores 22 is a 3-point miss. “Too high / low” shows the average direction of the remaining errors.</p>
        </section>
      </div>
      <section className="lab-detail-panel"><div className="lab-detail-heading"><div><div className="lab-panel-kicker">PLAYER-LEVEL IMPACT</div><h2>What changed?</h2><p>Player-by-player comparison for this experiment.</p></div><span>{labMetrics.count} FORECASTS</span></div>
        {gradesLoading ? <p className="model-lab-empty">Loading player sample…</p> : labRows.length ? <div className="backtest-table-wrap lab-table-wrap"><table className="backtest-table"><thead><tr><th>PLAYER</th><th>GAME</th><th>PROJECTED</th><th>ADJUSTED</th><th>ACTUAL</th><th>CURRENT MISS</th><th>ADJUSTED MISS</th></tr></thead><tbody>{labRows.map(row=>{const projected=Number(row.projected_mean),actual=Number(row.actual_value),base=Math.abs(projected-actual),tested=Math.abs(projected+labAdjustment-actual);return <tr key={row.projection_id}><td>{row.full_name}</td><td>{row.away_team}@{row.home_team}</td><td>{projected.toFixed(1)}</td><td>{(projected+labAdjustment).toFixed(1)}</td><td>{actual.toFixed(1)}</td><td>{base.toFixed(1)}</td><td className={tested<base?"positive-change":tested>base?"negative-change":""}>{tested.toFixed(1)}</td></tr>})}</tbody></table></div> : <p className="model-lab-empty">Run Update Game Results in Model Results after completed games to build an experiment sample.</p>}
      </section>
      <section className="lab-detail-panel">
        <div className="lab-detail-heading"><div><div className="lab-panel-kicker">STAGE 3 · COMPONENT EXPERIMENT 01</div><h2>Recent player form: game-window test</h2><p>Compare 5-, 8-, 10- and 15-game rolling averages for each individual stat category.</p></div><span>ISOLATED · NO LIVE CHANGES</span></div>
        <div className="lab-safety-note"><strong>HOW TO READ THIS TEST</strong><span>{recentForm?.method ?? "Each forecast uses only games before the target game. The 2025–26 season selects the window; 2026–27 is held out for independent evaluation. This isolates raw recent-form averages before contextual adjustments."}</span></div>
        {recentFormLoading ? <p className="model-lab-empty">Running recent-form window experiments…</p> : recentFormError ? <p className="model-lab-empty">{recentFormError}</p> : recentForm ? <>
          <div className="lab-metric-grid">{recentForm.summary.map(item=><div key={item.season}><span>{item.season===2025?"CALIBRATION SEASON":"HOLDOUT SEASON"}</span><strong>{item.games.toLocaleString()} GAMES</strong><small>{item.game_dates} GAME DATES · {item.player_rows.toLocaleString()} PLAYER ROWS</small></div>)}</div>
          <h3 className="subsection-title">Best window by stat category</h3>
          <p className="backtest-method">The best window is selected only on calibration MAE. Holdout improvement compares that same window with the existing 8-game window. Positive means lower error on unseen dates.</p>
          <div className="backtest-table-wrap lab-table-wrap"><table className="backtest-table"><thead><tr><th>STAT</th><th>BEST WINDOW</th><th>CAL. MAE</th><th>HOLDOUT MAE</th><th>HOLDOUT BIAS</th><th>VS. 8-GAME</th><th>HOLDOUT SAMPLE</th></tr></thead><tbody>{recentForm.bestByCategory.map(item=><tr key={item.stat}><td>{item.stat.replaceAll("_"," ").toUpperCase()}</td><td>{item.window_games} GAMES</td><td>{item.calibration_mae}</td><td>{item.holdout_mae}</td><td>{Number(item.holdout_bias)>0?"+":""}{item.holdout_bias}</td><td className={Number(item.holdout_improvement_vs_8)>0?"positive-change":Number(item.holdout_improvement_vs_8)<0?"negative-change":""}>{Number(item.holdout_improvement_vs_8)>0?"+":""}{item.holdout_improvement_vs_8}%</td><td>{item.holdout_count.toLocaleString()} / {item.holdout_dates} dates</td></tr>)}</tbody></table></div>
          <h3 className="subsection-title">All tested windows</h3>
          <div className="backtest-table-wrap lab-table-wrap"><table className="backtest-table"><thead><tr><th>STAT</th><th>WINDOW</th><th>CAL. MAE</th><th>CAL. BIAS</th><th>HOLDOUT MAE</th><th>HOLDOUT BIAS</th><th>RANK</th></tr></thead><tbody>{recentForm.results.map(item=><tr key={item.stat+item.window_games}><td>{item.stat.replaceAll("_"," ").toUpperCase()}</td><td>{item.window_games}</td><td>{item.calibration_mae}</td><td>{Number(item.calibration_bias)>0?"+":""}{item.calibration_bias}</td><td>{item.holdout_mae}</td><td>{Number(item.holdout_bias)>0?"+":""}{item.holdout_bias}</td><td>{item.calibration_rank}</td></tr>)}</tbody></table></div>
          <p className="backtest-method">This is a component-isolation test, not a full forecast replacement test. A 15-game window winning here does not automatically mean it should replace the 8-game input in the contextual model. We will next test the winning form windows inside the full model before considering any production change.</p>
        </> : <p className="model-lab-empty">Recent-form experiments will appear when historical player game data is available.</p>}
      </section>
      <section className="lab-detail-panel">
        <div className="lab-detail-heading"><div><div className="lab-panel-kicker">STAGE 3 · AUTOMATIC EXPERIMENTS</div><h2>Experiment runner</h2><p>Courtside automatically tests alternative bias-calibration strategies against later game dates. Every test date is adjusted using earlier dates only.</p></div><span>ISOLATED FROM PRODUCTION</span></div>
        <div className="lab-safety-note"><strong>NO LIVE MODEL CHANGES</strong><span>These are research candidates only. The production baseline remains version 2.0.0. A promising result must pass independent validation before it can be considered for release.</span></div>
        {experimentsLoading ? <p className="model-lab-empty">Running walk-forward experiments…</p> : experimentsError ? <p className="model-lab-empty">{experimentsError}</p> : experiments ? <>
          <div className="lab-metric-grid">
            <div><span>GRADED PREDICTIONS</span><strong>{Number(experiments.summary.graded_count).toLocaleString()}</strong></div>
            <div><span>GAME DATES</span><strong>{experiments.summary.game_dates}</strong></div>
            <div><span>CATEGORIES</span><strong>{experiments.summary.categories}</strong></div>
            <div><span>TEST METHOD</span><strong>WALK-FORWARD</strong></div>
          </div>
          <p className="backtest-method">{experiments.method} Historical sample: {experiments.summary.first_date ? dateLabel(experiments.summary.first_date,{month:"short",day:"numeric",year:"numeric"}) : "—"} through {experiments.summary.last_date ? dateLabel(experiments.summary.last_date,{month:"short",day:"numeric",year:"numeric"}) : "—"}.</p>
          <h3 className="subsection-title">Historical feature-weight experiment</h3>
          <p className="backtest-method">This test compares the last-eight-game baseline with different blends of the contextual projection (minutes, opponent defense, pace, venue and rest). The best weight is selected using 2025–26 calibration data, then evaluated without retuning on the 2026–27 holdout season.</p>
          <div className="backtest-table-wrap lab-table-wrap"><table className="backtest-table"><thead><tr><th>CATEGORY</th><th>LIVE WEIGHT</th><th>CALIBRATION BEST</th><th>CAL. MAE</th><th>HOLDOUT BASE → TEST</th><th>HOLDOUT CHANGE</th><th>HOLDOUT SAMPLE</th></tr></thead><tbody>{experiments.bestFeatureWeights.map(item=><tr key={item.stat}><td>{item.stat.replaceAll("_"," ").toUpperCase()}</td><td>{Math.round(Number(item.current_production_weight)*100)}%</td><td>{Math.round(Number(item.weight)*100)}%</td><td>{item.calibration_mae}</td><td>{item.holdout_baseline_mae} → {item.holdout_mae}</td><td className={Number(item.holdout_improvement_pct)>0?"positive-change":Number(item.holdout_improvement_pct)<0?"negative-change":""}>{Number(item.holdout_improvement_pct)>0?"+":""}{item.holdout_improvement_pct}%</td><td>{Number(item.holdout_count).toLocaleString()} / {item.holdout_dates} dates</td></tr>)}</tbody></table></div>
          <h3 className="subsection-title">Best candidate by category</h3>
          <p className="backtest-method">The lowest-MAE strategy is shown for each category. If Baseline wins, none of the tested adjustments beat the current forecasts on these held-out dates.</p>
          <div className="backtest-table-wrap lab-table-wrap"><table className="backtest-table"><thead><tr><th>CATEGORY</th><th>BEST STRATEGY</th><th>BASELINE MAE</th><th>TEST MAE</th><th>CHANGE</th><th>TEST SAMPLE</th><th>BIAS</th></tr></thead><tbody>{experiments.bestByCategory.map(item=><tr key={item.market_key}><td>{item.market_key.replaceAll("_"," ").toUpperCase()}</td><td>{item.strategy}</td><td>{item.baseline_mae}</td><td>{item.mae}</td><td className={Number(item.improvement_pct)>0?"positive-change":Number(item.improvement_pct)<0?"negative-change":""}>{Number(item.improvement_pct)>0?"+":""}{item.improvement_pct}%</td><td>{Number(item.test_count).toLocaleString()} / {item.test_dates} dates</td><td>{Number(item.bias)>0?"+":""}{item.bias}</td></tr>)}</tbody></table></div>
          <h3 className="subsection-title">Candidate strategy results</h3>
          <div className="backtest-table-wrap lab-table-wrap"><table className="backtest-table"><thead><tr><th>CATEGORY</th><th>STRATEGY</th><th>MAE</th><th>CHANGE</th><th>AVG ADJUSTMENT</th><th>RANK</th></tr></thead><tbody>{experiments.candidates.map(item=><tr key={item.market_key+item.strategy}><td>{item.market_key.replaceAll("_"," ").toUpperCase()}</td><td>{item.strategy}</td><td>{item.mae}</td><td className={Number(item.improvement_pct)>0?"positive-change":Number(item.improvement_pct)<0?"negative-change":""}>{Number(item.improvement_pct)>0?"+":""}{item.improvement_pct}%</td><td>{Number(item.avg_adjustment)>0?"+":""}{item.avg_adjustment}</td><td>{item.candidate_rank}</td></tr>)}</tbody></table></div>
          <p className="backtest-method">Evidence rules: at least {experiments.minimums.calibrationDates} earlier game dates and {experiments.minimums.minimumDailyGrades} grades on each test date; at least {experiments.minimums.minimumTestDates} test dates and {experiments.minimums.minimumTestGrades} held-out grades are required before a candidate can be considered. Adjustments are capped at ±3 stat units. A lower MAE is better; results are exploratory and are not automatically promoted.</p>
        </> : <p className="model-lab-empty">Automatic experiments will appear once enough completed game dates are available.</p>}
      </section>
      {experiments?.promotionAssessment && <section className="lab-detail-panel">
        <div className="lab-detail-heading"><div><div className="lab-panel-kicker">STAGE 3 · AUTOMATIC PROMOTION GATE</div><h2>Candidate validation</h2><p>The strongest shared recent-form blend is selected on calibration data, then judged on untouched holdout dates.</p></div><span>{experiments.promotionAssessment.canPromote ? "READY" : "GUARDED"}</span></div>
        <div className="lab-metric-grid">
          <div><span>CURRENT CONTEXTUAL WEIGHT</span><strong>{Math.round(Number(experiments.promotionAssessment.currentRecentFormWeight)*100)}%</strong></div>
          <div><span>BEST CALIBRATION WEIGHT</span><strong>{experiments.promotionAssessment.candidateRecentFormWeight == null ? "—" : Math.round(Number(experiments.promotionAssessment.candidateRecentFormWeight)*100)+"%"}</strong></div>
          <div><span>HOLDOUT MAE CHANGE</span><strong className={Number(experiments.promotionAssessment.holdoutImprovementPct)>0?"positive-change":Number(experiments.promotionAssessment.holdoutImprovementPct)<0?"negative-change":""}>{experiments.promotionAssessment.holdoutImprovementPct == null ? "—" : (Number(experiments.promotionAssessment.holdoutImprovementPct)>0?"+":"")+experiments.promotionAssessment.holdoutImprovementPct+"%"}</strong></div>
          <div><span>INDEPENDENT CONFIRMATIONS</span><strong>0 / 2</strong></div>
        </div>
        <div className="lab-safety-note"><strong>{experiments.promotionAssessment.status === "awaiting_independent_confirmation" ? "FIRST HOLDOUT PASSED · PROMOTION BLOCKED" : "NO CANDIDATE CLEARED THE GATE"}</strong><span>{experiments.promotionAssessment.reason}</span></div>
        <div className="backtest-table-wrap lab-table-wrap"><table className="backtest-table"><thead><tr><th>CATEGORY</th><th>BASELINE MAE</th><th>CANDIDATE MAE</th><th>CANDIDATE BIAS</th><th>MINIMUM SAMPLE</th><th>REGRESSION CHECK</th></tr></thead><tbody>{experiments.promotionAssessment.categoryChecks.map(item=><tr key={item.stat}><td>{item.stat.replaceAll("_"," ").toUpperCase()}</td><td>{item.baselineMae ?? "—"}</td><td>{item.candidateMae ?? "—"}</td><td>{item.bias == null ? "—" : (Number(item.bias)>0?"+":"")+item.bias}</td><td>{item.sampleOk ? "PASS" : "FAIL"}</td><td>{item.noRegression && item.biasOk ? "PASS" : "FAIL"}</td></tr>)}</tbody></table></div>
        <p className="backtest-method">Promotion safeguards: at least 100 holdout grades and 3 game dates per category, absolute category bias no greater than 2.0, no category MAE regression greater than 5%, and at least 2% aggregate MAE improvement. A second independent holdout window is still required. No model version or live forecast is changed by this assessment.</p>
      </section>}
      {experiments?.automation && <section className="lab-detail-panel">
        <div className="lab-detail-heading"><div><div className="lab-panel-kicker">AUTOMATED MODEL MANAGEMENT</div><h2>Live learning, promotion & rollback</h2><p>Daily walk-forward evaluation, version control and post-promotion health checks.</p></div><span>ACTIVE · GUARDED</span></div>
        <div className="lab-metric-grid">
          <div><span>ACTIVE VERSION</span><strong>{experiments.automation.active_version}</strong></div>
          <div><span>PREVIOUS VERSION</span><strong>{experiments.automation.previous_version ?? "—"}</strong></div>
          <div><span>LAST CONTROL ACTION</span><strong>{(experiments.automation.updated_by ?? "system").replaceAll("_"," ").toUpperCase()}</strong></div>
          <div><span>DECISION RECORDS</span><strong>{experiments.automation.history.length}</strong></div>
        </div>
        <div className="lab-safety-note"><strong>HOW AUTOMATION WORKS</strong><span>Each daily run estimates market-specific bias offsets from older graded forecasts, selects the correction strength on a separate calibration window, and requires two later non-overlapping confirmation windows. Promotion creates a new immutable model version. After promotion, new grades are monitored against the prior model; broad degradation triggers an automatic pointer rollback. Small samples never trigger a promotion or rollback.</span></div>
        {experiments.automation.history.length ? <div className="backtest-table-wrap lab-table-wrap"><table className="backtest-table"><thead><tr><th>DATE</th><th>EVENT</th><th>STATUS</th><th>DETAIL</th></tr></thead><tbody>{experiments.automation.history.map(item=><tr key={item.id}><td>{dateLabel(item.created_at,{month:"short",day:"numeric",year:"numeric"})}</td><td>{String(item.evaluation?.event ?? "candidate evaluation").replaceAll("_"," ").toUpperCase()}</td><td>{item.status.replaceAll("_"," ").toUpperCase()}</td><td>{item.evaluation?.reason ?? (item.evaluation?.aggregate_regression_pct != null ? `Aggregate MAE change: ${Number(item.evaluation.aggregate_regression_pct).toFixed(2)}%` : item.evaluation?.eligible ? "All validation gates passed." : "Evaluation retained for audit.")}</td></tr>)}</tbody></table></div> : <p className="model-lab-empty">No automated decisions have been recorded yet. The daily runner will wait for enough independent graded dates before evaluating candidates.</p>}
        <p className="backtest-method">Last control update: {experiments.automation.updated_at ? new Date(experiments.automation.updated_at).toLocaleString() : "—"}. Every decision is retained in the model candidate evaluation history.</p>
      </section>}
      <section className="lab-detail-panel">
        <div className="lab-detail-heading"><div><div className="lab-panel-kicker">PHASE 2 · MULTI-SLATE VALIDATION</div><h2>Calibration vs. untouched holdout</h2><p>The two newest completed game dates are reserved for testing. All older dates are used only to calculate a category-level correction.</p></div><span>NO PRODUCTION CHANGES</span></div>
        {(model?.multiSlateValidation ?? []).length ? <>
          <div className="lab-safety-note"><strong>DATE SPLIT</strong><span>Calibration: older dates. Holdout: newest two dates. The adjustment is calculated using calibration results only, then applied unchanged to the holdout. Holdout results are never used to tune the adjustment.</span></div>
          <div className="backtest-table-wrap lab-table-wrap"><table className="backtest-table"><thead><tr><th>CATEGORY</th><th>CALIBRATION</th><th>CAL. MAE BASE → ADJ.</th><th>LEARNED ADJ.</th><th>HOLDOUT</th><th>HOLDOUT MAE BASE → ADJ.</th><th>HOLDOUT BIAS</th></tr></thead><tbody>{model!.multiSlateValidation!.map(item=><tr key={item.market_key}><td>{item.market_key.replaceAll("_"," ").toUpperCase()}</td><td>{Number(item.calibration_count).toLocaleString()}<small>{item.calibration_start ? ` · ${dateLabel(item.calibration_start,{month:"short",day:"numeric"})}–${dateLabel(item.calibration_end || item.calibration_start,{month:"short",day:"numeric"})}` : ""}</small></td><td>{item.calibration_baseline_mae ?? "—"} → {item.calibration_adjusted_mae ?? "—"}</td><td>{Number(item.calibration_adjustment)>0?"+":""}{item.calibration_adjustment}</td><td>{Number(item.holdout_count).toLocaleString()}<small>{item.holdout_start ? ` · ${dateLabel(item.holdout_start,{month:"short",day:"numeric"})}–${dateLabel(item.holdout_end || item.holdout_start,{month:"short",day:"numeric"})}` : ""}</small></td><td>{item.holdout_baseline_mae ?? "—"} → {item.holdout_adjusted_mae ?? "—"}</td><td>{item.holdout_adjusted_bias == null ? "—" : `${Number(item.holdout_adjusted_bias)>0?"+":""}${item.holdout_adjusted_bias}`}</td></tr>)}</tbody></table></div>
          <p className="backtest-method">MAE is average absolute error; lower is better. The learned adjustment is the average actual-minus-projected error in the calibration dates. Holdout MAE measures whether that calibration correction generalizes to newer dates. This is an evaluation only; no model weights or production forecasts are changed.</p>
        </> : <p className="model-lab-empty">Multi-slate validation will appear after graded forecasts span at least one calibration date and one holdout date.</p>}
      </section>
    </section>}
    <footer className="site-footer"><span>COURTSIDE <b>PLAYER PERFORMANCE MODEL</b></span><span>INDEPENDENT FORECASTS · BUILT ON PLAYER HISTORY</span></footer>
  </main></>;
}
