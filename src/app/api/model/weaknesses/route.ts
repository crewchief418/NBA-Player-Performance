import { NextResponse } from "next/server";
import { pool } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const [categories, players, dates] = await Promise.all([
      pool.query(`
        SELECT pm.market_key, pm.display_name,
          count(*)::int sample_count,
          count(DISTINCT g.game_date)::int game_dates,
          round(avg(pg.absolute_error)::numeric,2) mae,
          round(avg(p.projected_mean-pg.actual_value)::numeric,2) bias,
          round(stddev_pop(pg.absolute_error)::numeric,2) error_spread
        FROM prediction_grades pg
        JOIN projections p ON p.id=pg.projection_id
        JOIN games g ON g.id=p.game_id
        JOIN prop_markets pm ON pm.id=p.market_id
        JOIN model_versions mv ON mv.id=p.model_version_id
        WHERE mv.model_key='courtside_player_performance'
          AND p.model_version_id=(SELECT active_model_version_id FROM model_control WHERE model_key='courtside_player_performance')
          AND pg.prop_line_id IS NULL
          AND p.projected_mean IS NOT NULL AND pg.actual_value IS NOT NULL
        GROUP BY pm.market_key,pm.display_name
        ORDER BY avg(pg.absolute_error) DESC
      `),
      pool.query(`
        SELECT pl.full_name,pm.market_key,pm.display_name,
          count(*)::int sample_count,
          count(DISTINCT g.game_date)::int game_dates,
          round(avg(pg.absolute_error)::numeric,2) mae,
          round(avg(p.projected_mean-pg.actual_value)::numeric,2) bias
        FROM prediction_grades pg
        JOIN projections p ON p.id=pg.projection_id
        JOIN games g ON g.id=p.game_id
        JOIN players pl ON pl.id=p.player_id
        JOIN prop_markets pm ON pm.id=p.market_id
        JOIN model_versions mv ON mv.id=p.model_version_id
        WHERE mv.model_key='courtside_player_performance'
          AND p.model_version_id=(SELECT active_model_version_id FROM model_control WHERE model_key='courtside_player_performance')
          AND pg.prop_line_id IS NULL
          AND p.projected_mean IS NOT NULL AND pg.actual_value IS NOT NULL
        GROUP BY pl.id,pl.full_name,pm.market_key,pm.display_name
        HAVING count(*)>=5 AND count(DISTINCT g.game_date)>=3
        ORDER BY avg(pg.absolute_error) DESC
        LIMIT 20
      `),
      pool.query(`
        WITH daily AS (
          SELECT g.game_date,pm.market_key,pm.display_name,
            count(*)::int sample_count,
            round(avg(pg.absolute_error)::numeric,2) mae,
            round(avg(p.projected_mean-pg.actual_value)::numeric,2) bias
          FROM prediction_grades pg
          JOIN projections p ON p.id=pg.projection_id
          JOIN games g ON g.id=p.game_id
          JOIN prop_markets pm ON pm.id=p.market_id
          JOIN model_versions mv ON mv.id=p.model_version_id
          WHERE mv.model_key='courtside_player_performance'
            AND p.model_version_id=(SELECT active_model_version_id FROM model_control WHERE model_key='courtside_player_performance')
            AND pg.prop_line_id IS NULL
            AND p.projected_mean IS NOT NULL AND pg.actual_value IS NOT NULL
          GROUP BY g.game_date,pm.market_key,pm.display_name
        ), reference AS (
          SELECT market_key,avg(mae) avg_mae,stddev_pop(mae) sd_mae
          FROM daily GROUP BY market_key
        )
        SELECT d.game_date,d.market_key,d.display_name,d.sample_count,d.mae,d.bias,
          round(r.avg_mae::numeric,2) category_avg_mae,
          CASE WHEN d.sample_count>=5 AND r.sd_mae>0 AND d.mae>r.avg_mae+1.5*r.sd_mae
            THEN true ELSE false END is_outlier
        FROM daily d JOIN reference r USING(market_key)
        ORDER BY d.game_date DESC,d.mae DESC
        LIMIT 100
      `)
    ]);

    return NextResponse.json({
      categories: categories.rows,
      players: players.rows,
      dates: dates.rows,
      rules: {
        playerMinimumGrades: 5,
        playerMinimumDates: 3,
        dateOutlierMinimumGrades: 5,
        dateOutlierRule: "Daily MAE greater than category daily average plus 1.5 standard deviations."
      }
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Model weakness analysis failed", error);
    return NextResponse.json({ error: "Model weakness analysis is temporarily unavailable." }, { status: 503 });
  }
}
