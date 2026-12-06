import { NextResponse } from "next/server";
import { pool } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const result = await pool.query(`
      WITH box_scores AS (
        SELECT pgs.game_id,count(*)::int stat_rows,
          count(DISTINCT pgs.player_id)::int players_with_stats,
          max(pgs.updated_at) box_score_updated_at
        FROM player_game_stats pgs GROUP BY pgs.game_id
      ),
      forecasts AS (
        SELECT p.game_id,count(DISTINCT p.id)::int projection_count,
          count(DISTINCT p.id) FILTER (WHERE coalesce(p.feature_snapshot->>'injury_status','') <> 'OUT'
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
            ))::int eligible_projection_count
        FROM projections p JOIN model_versions mv ON mv.id=p.model_version_id
        WHERE mv.model_key='courtside_player_performance' GROUP BY p.game_id
      ),
      grades AS (
        SELECT p.game_id,count(DISTINCT pg.projection_id)::int graded_count,
          max(pg.graded_at) last_graded_at
        FROM prediction_grades pg JOIN projections p ON p.id=pg.projection_id
        JOIN model_versions mv ON mv.id=p.model_version_id
        WHERE mv.model_key='courtside_player_performance' AND pg.prop_line_id IS NULL
          AND coalesce(p.feature_snapshot->>'injury_status','') <> 'OUT'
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
        GROUP BY p.game_id
      )
      SELECT g.id game_id,g.game_date,ht.abbreviation home_team,at.abbreviation away_team,
        coalesce(bs.stat_rows,0)::int stat_rows,coalesce(bs.players_with_stats,0)::int players_with_stats,
        coalesce(f.projection_count,0)::int projection_count,
        coalesce(f.eligible_projection_count,0)::int eligible_projection_count,
        greatest(0,coalesce(f.projection_count,0)-coalesce(f.eligible_projection_count,0))::int excluded_out_count,
        coalesce(gr.graded_count,0)::int graded_count,
        greatest(0,coalesce(f.eligible_projection_count,0)-coalesce(gr.graded_count,0))::int ungraded_count,
        bs.box_score_updated_at,gr.last_graded_at
      FROM games g JOIN teams ht ON ht.id=g.home_team_id JOIN teams at ON at.id=g.away_team_id
      LEFT JOIN box_scores bs ON bs.game_id=g.id LEFT JOIN forecasts f ON f.game_id=g.id
      LEFT JOIN grades gr ON gr.game_id=g.id
      WHERE g.status='final' AND g.game_date >= CURRENT_DATE - INTERVAL '30 days'
        AND (coalesce(bs.stat_rows,0)>0 OR coalesce(f.projection_count,0)>0)
      ORDER BY g.game_date DESC,g.id DESC LIMIT 12
    `);
    return NextResponse.json({games:result.rows},{headers:{"Cache-Control":"no-store"}});
  } catch (error) {
    console.error("Postgame status query failed",error);
    return NextResponse.json({games:[],error:"Postgame status is temporarily unavailable."},{status:503});
  }
}
