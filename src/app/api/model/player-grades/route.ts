import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const params=request.nextUrl.searchParams;
    const page=Math.max(1,Math.min(100000,Number(params.get("page")||1)||1));
    const pageSize=Math.max(1,Math.min(100,Number(params.get("pageSize")||100)||100));
    const offset=(page-1)*pageSize;
    const market=(params.get("market")||"all").trim();
    const search=(params.get("search")||"").trim().slice(0,100);
    const adjustment=Math.max(-3,Math.min(3,Number(params.get("adjustment")||0)||0));
    const marketParam=market==="all"?null:market;
    const searchParam=search?`%${search.replace(/[\\%_]/g,"\\$&")}%`:null;
    const [countResult,rowsResult,summaryResult]=await Promise.all([
      pool.query(`SELECT count(*)::int total
        FROM prediction_grades pg JOIN projections p ON p.id=pg.projection_id
        JOIN games g ON g.id=p.game_id JOIN players pl ON pl.id=p.player_id
        JOIN teams ht ON ht.id=g.home_team_id JOIN teams at ON at.id=g.away_team_id
        JOIN prop_markets pm ON pm.id=p.market_id JOIN model_versions mv ON mv.id=p.model_version_id
        WHERE mv.model_key='courtside_player_performance' AND p.model_version_id=(SELECT active_model_version_id FROM model_control WHERE model_key='courtside_player_performance') AND pg.prop_line_id IS NULL
          AND ($1::text IS NULL OR pm.market_key=$1)
          AND ($2::text IS NULL OR pl.full_name ILIKE $2 OR ht.abbreviation ILIKE $2 OR at.abbreviation ILIKE $2)
        `,[marketParam,searchParam]),
      pool.query(`SELECT p.id projection_id,g.game_date,pl.full_name,ht.abbreviation home_team,at.abbreviation away_team,
          pm.market_key,pm.display_name market_name,p.projected_mean,pg.actual_value,pg.absolute_error,
          round((p.projected_mean-pg.actual_value)::numeric,1) signed_error
        FROM prediction_grades pg JOIN projections p ON p.id=pg.projection_id
        JOIN games g ON g.id=p.game_id JOIN players pl ON pl.id=p.player_id
        JOIN teams ht ON ht.id=g.home_team_id JOIN teams at ON at.id=g.away_team_id
        JOIN prop_markets pm ON pm.id=p.market_id JOIN model_versions mv ON mv.id=p.model_version_id
        WHERE mv.model_key='courtside_player_performance' AND p.model_version_id=(SELECT active_model_version_id FROM model_control WHERE model_key='courtside_player_performance') AND pg.prop_line_id IS NULL
          AND ($1::text IS NULL OR pm.market_key=$1)
          AND ($2::text IS NULL OR pl.full_name ILIKE $2 OR ht.abbreviation ILIKE $2 OR at.abbreviation ILIKE $2)
        ORDER BY g.game_date DESC,pl.full_name,pm.market_key LIMIT $3 OFFSET $4
      `,[marketParam,searchParam,pageSize,offset]),
      pool.query(`SELECT count(*)::int sample_count,
          coalesce(round(avg(pg.absolute_error)::numeric,2),0) mae,
          coalesce(round(avg(p.projected_mean-pg.actual_value)::numeric,2),0) bias,
          coalesce(round(avg(abs(p.projected_mean+$2-pg.actual_value))::numeric,2),0) adjusted_mae,
          coalesce(round(avg(p.projected_mean+$2-pg.actual_value)::numeric,2),0) adjusted_bias
        FROM prediction_grades pg JOIN projections p ON p.id=pg.projection_id
        JOIN prop_markets pm ON pm.id=p.market_id JOIN model_versions mv ON mv.id=p.model_version_id
        WHERE mv.model_key='courtside_player_performance' AND p.model_version_id=(SELECT active_model_version_id FROM model_control WHERE model_key='courtside_player_performance') AND pg.prop_line_id IS NULL
          AND ($1::text IS NULL OR pm.market_key=$1)
      `,[marketParam,adjustment])
    ]);
    const s=summaryResult.rows[0]??{};
    return NextResponse.json({page,pageSize,total:Number(countResult.rows[0]?.total??0),rows:rowsResult.rows,
      summary:{count:Number(s.sample_count??0),mae:Number(s.mae??0),bias:Number(s.bias??0),adjustedMae:Number(s.adjusted_mae??0),adjustedBias:Number(s.adjusted_bias??0)}},
      {headers:{"Cache-Control":"no-store"}});
  } catch(error) {
    console.error("Player grade history failed",error);
    return NextResponse.json({error:"Player grade history is temporarily unavailable."},{status:503});
  }
}
