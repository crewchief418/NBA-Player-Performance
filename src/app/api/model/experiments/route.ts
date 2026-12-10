import { NextResponse } from "next/server";
import { pool } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const result = await pool.query(`
      WITH grades AS (
        SELECT pm.market_key, g.game_date,
          p.projected_mean::numeric projected,
          pg.actual_value::numeric actual
        FROM prediction_grades pg
        JOIN projections p ON p.id=pg.projection_id
        JOIN games g ON g.id=p.game_id
        JOIN prop_markets pm ON pm.id=p.market_id
        JOIN model_versions mv ON mv.id=p.model_version_id
        WHERE mv.model_key='courtside_player_performance'
          AND pg.prop_line_id IS NULL
          AND p.projected_mean IS NOT NULL
          AND pg.actual_value IS NOT NULL
      ),
      daily AS (
        SELECT market_key, game_date, count(*)::int sample_count,
          sum(actual-projected) residual_sum
        FROM grades
        GROUP BY market_key, game_date
      ),
      features AS (
        SELECT *,
          count(*) OVER prior_dates prior_date_count,
          sum(residual_sum) OVER prior_dates
            / nullif(sum(sample_count) OVER prior_dates,0) long_correction,
          sum(residual_sum) OVER recent_three
            / nullif(sum(sample_count) OVER recent_three,0) recent3_correction,
          sum(residual_sum) OVER recent_five
            / nullif(sum(sample_count) OVER recent_five,0) recent5_correction
        FROM daily
        WINDOW
          prior_dates AS (
            PARTITION BY market_key ORDER BY game_date
            ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
          ),
          recent_three AS (
            PARTITION BY market_key ORDER BY game_date
            ROWS BETWEEN 3 PRECEDING AND 1 PRECEDING
          ),
          recent_five AS (
            PARTITION BY market_key ORDER BY game_date
            ROWS BETWEEN 5 PRECEDING AND 1 PRECEDING
          )
      ),
      test_rows AS (
        SELECT g.*, f.prior_date_count,
          greatest(-3,least(3,coalesce(f.long_correction,0))) long_correction,
          greatest(-3,least(3,coalesce(f.recent3_correction,0))) recent3_correction,
          greatest(-3,least(3,coalesce(f.recent5_correction,0))) recent5_correction
        FROM grades g
        JOIN features f USING(market_key,game_date)
        WHERE f.prior_date_count>=3
          AND f.sample_count>=5
      ),
      candidates AS (
        SELECT * FROM (VALUES
          ('Baseline','none',0.00),
          ('Long-term · 50%','long',0.50),
          ('Long-term · 100%','long',1.00),
          ('Recent 3 dates · 50%','recent3',0.50),
          ('Recent 3 dates · 100%','recent3',1.00),
          ('Recent 5 dates · 50%','recent5',0.50),
          ('Recent 5 dates · 100%','recent5',1.00)
        ) v(strategy, correction_window, strength)
      ),
      evaluated AS (
        SELECT t.market_key,t.game_date,t.projected,t.actual,c.strategy,
          CASE c.correction_window
            WHEN 'long' THEN t.long_correction*c.strength
            WHEN 'recent3' THEN t.recent3_correction*c.strength
            WHEN 'recent5' THEN t.recent5_correction*c.strength
            ELSE 0
          END applied_adjustment
        FROM test_rows t CROSS JOIN candidates c
      ),
      metrics AS (
        SELECT market_key,strategy,
          count(*)::int test_count,
          count(DISTINCT game_date)::int test_dates,
          min(game_date) test_start,max(game_date) test_end,
          round(avg(abs(projected+applied_adjustment-actual))::numeric,3) mae,
          round(avg(projected+applied_adjustment-actual)::numeric,3) bias,
          round(avg(applied_adjustment)::numeric,3) avg_adjustment
        FROM evaluated
        GROUP BY market_key,strategy
      ),
      ranked AS (
        SELECT m.*,
          b.mae baseline_mae,
          round((100*(b.mae-m.mae)/nullif(b.mae,0))::numeric,2) improvement_pct,
          row_number() OVER(PARTITION BY m.market_key ORDER BY m.mae ASC,
            CASE WHEN m.strategy='Baseline' THEN 0 ELSE 1 END) candidate_rank
        FROM metrics m
        JOIN metrics b ON b.market_key=m.market_key AND b.strategy='Baseline'
      )
      SELECT market_key,strategy,test_count,test_dates,test_start,test_end,
        mae,bias,avg_adjustment,baseline_mae,improvement_pct,candidate_rank
      FROM ranked
      ORDER BY market_key,candidate_rank,strategy
    `);

    const summary = await pool.query(`
      SELECT count(*)::int graded_count,
        count(DISTINCT g.game_date)::int game_dates,
        count(DISTINCT pm.market_key)::int categories,
        min(g.game_date) first_date,max(g.game_date) last_date
      FROM prediction_grades pg
      JOIN projections p ON p.id=pg.projection_id
      JOIN games g ON g.id=p.game_id
      JOIN prop_markets pm ON pm.id=p.market_id
      JOIN model_versions mv ON mv.id=p.model_version_id
      WHERE mv.model_key='courtside_player_performance'
        AND pg.prop_line_id IS NULL
        AND p.projected_mean IS NOT NULL AND pg.actual_value IS NOT NULL
    `);

    const rows = result.rows;
    const bestByCategory = rows.filter(row => Number(row.candidate_rank)===1);
    const minimums = { calibrationDates:3, minimumDailyGrades:5, minimumTestDates:3, minimumTestGrades:100 };
    return NextResponse.json({
      baselineVersion:"2.0.0",
      method:"Expanding and rolling walk-forward bias calibration. Each test date uses only earlier completed dates to calculate its adjustment. Adjustments are capped at ±3 stat units.",
      summary:summary.rows[0],
      minimums,
      candidates:rows,
      bestByCategory
    },{headers:{"Cache-Control":"no-store"}});
  } catch(error) {
    console.error("Automatic model experiments failed",error);
    return NextResponse.json({error:"Automatic model experiments are temporarily unavailable."},{status:503});
  }
}
