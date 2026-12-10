import { NextResponse } from "next/server";
import { pool } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const result = await pool.query(`
      WITH history AS (
        SELECT pgs.player_id,pgs.game_id,g.game_date,g.season,
          pgs.points,pgs.rebounds,pgs.assists,pgs.threes_made,pgs.steals,pgs.blocks
        FROM player_game_stats pgs JOIN games g ON g.id=pgs.game_id
        WHERE g.status='final' AND g.season_type='regular' AND g.season>=2022 AND pgs.minutes>0
      ),
      windows AS (
        SELECT h.*,
          avg(points) OVER w5 p5,avg(points) OVER w8 p8,avg(points) OVER w10 p10,avg(points) OVER w15 p15,
          avg(rebounds) OVER w5 r5,avg(rebounds) OVER w8 r8,avg(rebounds) OVER w10 r10,avg(rebounds) OVER w15 r15,
          avg(assists) OVER w5 a5,avg(assists) OVER w8 a8,avg(assists) OVER w10 a10,avg(assists) OVER w15 a15,
          avg(threes_made) OVER w5 t5,avg(threes_made) OVER w8 t8,avg(threes_made) OVER w10 t10,avg(threes_made) OVER w15 t15,
          avg(steals) OVER w5 s5,avg(steals) OVER w8 s8,avg(steals) OVER w10 s10,avg(steals) OVER w15 s15,
          avg(blocks) OVER w5 b5,avg(blocks) OVER w8 b8,avg(blocks) OVER w10 b10,avg(blocks) OVER w15 b15,
          count(*) OVER w15 prior_games
        FROM history h
        WINDOW
          w5 AS(PARTITION BY player_id ORDER BY game_date,game_id ROWS BETWEEN 5 PRECEDING AND 1 PRECEDING),
          w8 AS(PARTITION BY player_id ORDER BY game_date,game_id ROWS BETWEEN 8 PRECEDING AND 1 PRECEDING),
          w10 AS(PARTITION BY player_id ORDER BY game_date,game_id ROWS BETWEEN 10 PRECEDING AND 1 PRECEDING),
          w15 AS(PARTITION BY player_id ORDER BY game_date,game_id ROWS BETWEEN 15 PRECEDING AND 1 PRECEDING)
      ),
      stats AS (
        SELECT player_id,game_id,game_date,season,prior_games,'points' stat,points actual,p5,p8,p10,p15 FROM windows
        UNION ALL SELECT player_id,game_id,game_date,season,prior_games,'rebounds',rebounds,r5,r8,r10,r15 FROM windows
        UNION ALL SELECT player_id,game_id,game_date,season,prior_games,'assists',assists,a5,a8,a10,a15 FROM windows
        UNION ALL SELECT player_id,game_id,game_date,season,prior_games,'threes_made',threes_made,t5,t8,t10,t15 FROM windows
        UNION ALL SELECT player_id,game_id,game_date,season,prior_games,'steals',steals,s5,s8,s10,s15 FROM windows
        UNION ALL SELECT player_id,game_id,game_date,season,prior_games,'blocks',blocks,b5,b8,b10,b15 FROM windows
      ),
      eligible AS (
        SELECT * FROM stats WHERE prior_games>=3 AND season IN (2025,2026)
      ),
      candidates AS (
        SELECT e.*,v.window_games,v.prediction FROM eligible e
        CROSS JOIN LATERAL (VALUES (5,p5),(8,p8),(10,p10),(15,p15)) v(window_games,prediction)
        WHERE v.prediction IS NOT NULL
      ),
      metrics AS (
        SELECT stat,window_games,
          count(*) FILTER(WHERE season=2025)::int calibration_count,
          count(DISTINCT game_date) FILTER(WHERE season=2025)::int calibration_dates,
          count(*) FILTER(WHERE season=2026)::int holdout_count,
          count(DISTINCT game_date) FILTER(WHERE season=2026)::int holdout_dates,
          round(avg(abs(actual-prediction)) FILTER(WHERE season=2025)::numeric,3) calibration_mae,
          round(avg(prediction-actual) FILTER(WHERE season=2025)::numeric,3) calibration_bias,
          round(avg(abs(actual-prediction)) FILTER(WHERE season=2026)::numeric,3) holdout_mae,
          round(avg(prediction-actual) FILTER(WHERE season=2026)::numeric,3) holdout_bias
        FROM candidates GROUP BY stat,window_games
      ),
      ranked AS (
        SELECT m.*,row_number() OVER(PARTITION BY stat ORDER BY calibration_mae ASC) calibration_rank
        FROM metrics m
      )
      SELECT r.stat,r.window_games,r.calibration_count,r.calibration_dates,
        r.holdout_count,r.holdout_dates,r.calibration_mae,r.calibration_bias,
        r.holdout_mae,r.holdout_bias,r.calibration_rank,
        round((100*(b.holdout_mae-r.holdout_mae)/nullif(b.holdout_mae,0))::numeric,2) holdout_improvement_vs_8
      FROM ranked r JOIN ranked b ON b.stat=r.stat AND b.window_games=8
      ORDER BY r.stat,r.calibration_rank
    `);
    const summary = await pool.query(`
      SELECT g.season,count(*)::int player_rows,count(DISTINCT pgs.game_id)::int games,
        count(DISTINCT g.game_date)::int game_dates,min(g.game_date) first_date,max(g.game_date) last_date
      FROM player_game_stats pgs JOIN games g ON g.id=pgs.game_id
      WHERE g.status='final' AND g.season_type='regular' AND g.season IN (2025,2026)
        AND pgs.minutes>0 GROUP BY g.season ORDER BY g.season
    `);
    return NextResponse.json({
      method:"Isolated rolling-form test. Each player's average points, rebounds, assists, threes, steals and blocks is calculated from only games before the target game. 2025-26 selects the window; 2026-27 is the untouched holdout. This isolates raw recent-form averages before minutes, defense, pace, venue and other contextual adjustments.",
      windows:[5,8,10,15],
      summary:summary.rows,
      results:result.rows,
      bestByCategory:result.rows.filter(row=>Number(row.calibration_rank)===1)
    },{headers:{"Cache-Control":"s-maxage=900, stale-while-revalidate=3600"}});
  } catch(error) {
    console.error("Recent-form experiment failed",error);
    return NextResponse.json({error:"Recent-form experiments are temporarily unavailable."},{status:503});
  }
}
