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
          AND p.model_version_id=(SELECT active_model_version_id FROM model_control WHERE model_key='courtside_player_performance')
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

    const featureWeights = await pool.query(`
      
            WITH history AS (
              SELECT pgs.game_id,pgs.player_id,pgs.team_id,pgs.opponent_team_id,pgs.started,
                pgs.minutes,pgs.points,pgs.rebounds,pgs.assists,pgs.threes_made,pgs.steals,pgs.blocks,
                pgs.field_goals_attempted,pgs.free_throws_attempted,pgs.turnovers,
                g.game_date,g.season,(pgs.team_id=g.home_team_id) is_home,
                g.home_team_id,g.away_team_id
              FROM player_game_stats pgs JOIN games g ON g.id=pgs.game_id
              WHERE g.status='final' AND g.season_type='regular' AND g.season>=2022 AND pgs.minutes>0
            ),
            player_roll AS (
              SELECT *,
                count(*) OVER w sample_size,
                avg(minutes) OVER w avg_minutes,
                avg(minutes) OVER w3 last3_minutes,
                avg(points) OVER w baseline_points,avg(rebounds) OVER w baseline_rebounds,
                avg(assists) OVER w baseline_assists,avg(threes_made) OVER w baseline_threes,
                avg(steals) OVER w baseline_steals,avg(blocks) OVER w baseline_blocks,
                avg(points/nullif(minutes,0)*36) OVER w points_rate,
                avg(rebounds/nullif(minutes,0)*36) OVER w rebounds_rate,
                avg(assists/nullif(minutes,0)*36) OVER w assists_rate,
                avg(threes_made/nullif(minutes,0)*36) OVER w threes_rate,
                avg(steals/nullif(minutes,0)*36) OVER w steals_rate,
                avg(blocks/nullif(minutes,0)*36) OVER w blocks_rate,
                avg(started::int) OVER w starter_rate,
                avg(points/nullif(minutes,0)*36) FILTER(WHERE is_home) OVER w home_points_rate,
                avg(points/nullif(minutes,0)*36) FILTER(WHERE NOT is_home) OVER w away_points_rate,
                avg(rebounds/nullif(minutes,0)*36) FILTER(WHERE is_home) OVER w home_rebounds_rate,
                avg(rebounds/nullif(minutes,0)*36) FILTER(WHERE NOT is_home) OVER w away_rebounds_rate,
                avg(assists/nullif(minutes,0)*36) FILTER(WHERE is_home) OVER w home_assists_rate,
                avg(assists/nullif(minutes,0)*36) FILTER(WHERE NOT is_home) OVER w away_assists_rate,
                avg(threes_made/nullif(minutes,0)*36) FILTER(WHERE is_home) OVER w home_threes_rate,
                avg(threes_made/nullif(minutes,0)*36) FILTER(WHERE NOT is_home) OVER w away_threes_rate,
                avg(steals/nullif(minutes,0)*36) FILTER(WHERE is_home) OVER w home_steals_rate,
                avg(steals/nullif(minutes,0)*36) FILTER(WHERE NOT is_home) OVER w away_steals_rate,
                avg(blocks/nullif(minutes,0)*36) FILTER(WHERE is_home) OVER w home_blocks_rate,
                avg(blocks/nullif(minutes,0)*36) FILTER(WHERE NOT is_home) OVER w away_blocks_rate,
                lag(game_date) OVER(PARTITION BY player_id ORDER BY game_date,game_id) previous_game_date
              FROM history
              WINDOW w AS(PARTITION BY player_id ORDER BY game_date,game_id ROWS BETWEEN 8 PRECEDING AND 1 PRECEDING),
                     w3 AS(PARTITION BY player_id ORDER BY game_date,game_id ROWS BETWEEN 3 PRECEDING AND 1 PRECEDING)
            ),
            team_game AS (
              SELECT g.id game_id,g.game_date,pgs.opponent_team_id defense_team_id,
                sum(pgs.points) points_allowed,sum(pgs.rebounds) rebounds_allowed,
                sum(pgs.assists) assists_allowed,sum(pgs.threes_made) threes_allowed,
                sum(pgs.steals) steals_allowed,sum(pgs.blocks) blocks_allowed
              FROM player_game_stats pgs JOIN games g ON g.id=pgs.game_id
              WHERE g.status='final' AND g.season_type='regular' AND g.season>=2022
              GROUP BY g.id,g.game_date,pgs.opponent_team_id
            ),
            defense_roll AS (
              SELECT *,avg(points_allowed) OVER w p_def_avg,avg(rebounds_allowed) OVER w r_def_avg,
                avg(assists_allowed) OVER w a_def_avg,avg(threes_allowed) OVER w t_def_avg,
                avg(steals_allowed) OVER w s_def_avg,avg(blocks_allowed) OVER w b_def_avg
              FROM team_game
              WINDOW w AS(PARTITION BY defense_team_id ORDER BY game_date,game_id ROWS BETWEEN 8 PRECEDING AND 1 PRECEDING)
            ),
            league_defense AS (
              SELECT avg(points_allowed) p,avg(rebounds_allowed) r,avg(assists_allowed) a,
                avg(threes_allowed) t,avg(steals_allowed) s,avg(blocks_allowed) b FROM team_game
            ),
            team_pace AS (
              SELECT g.id game_id,g.game_date,pgs.team_id,
                sum(coalesce(pgs.field_goals_attempted,0)+0.44*coalesce(pgs.free_throws_attempted,0)+coalesce(pgs.turnovers,0)) possessions
              FROM player_game_stats pgs JOIN games g ON g.id=pgs.game_id
              WHERE g.status='final' AND g.season_type='regular' AND g.season>=2022
              GROUP BY g.id,g.game_date,pgs.team_id
            ),
            pace_roll AS (
              SELECT *,avg(possessions) OVER(PARTITION BY team_id ORDER BY game_date,game_id ROWS BETWEEN 8 PRECEDING AND 1 PRECEDING) pace_avg
              FROM team_pace
            ),
            league_pace AS(SELECT avg(possessions) pace FROM team_pace),
            scored AS (
              SELECT h.*,
                greatest(6,least(40,avg_minutes+greatest(-3,least(3,(last3_minutes-avg_minutes)*0.25))
                  +CASE WHEN starter_rate>=0.60 THEN 0.5 ELSE 0 END
                  +CASE WHEN avg_minutes>=36 THEN -0.6 ELSE 0 END
                  +CASE WHEN h.game_date-h.previous_game_date<=1 THEN -1.2 ELSE 0 END)) expected_minutes,
                greatest(0.88,least(1.12,1+0.45*(coalesce(d.p_def_avg,ld.p)/nullif(ld.p,0)-1))) p_def,
                greatest(0.88,least(1.12,1+0.45*(coalesce(d.r_def_avg,ld.r)/nullif(ld.r,0)-1))) r_def,
                greatest(0.88,least(1.12,1+0.45*(coalesce(d.a_def_avg,ld.a)/nullif(ld.a,0)-1))) a_def,
                greatest(0.88,least(1.12,1+0.45*(coalesce(d.t_def_avg,ld.t)/nullif(ld.t,0)-1))) t_def,
                greatest(0.88,least(1.12,1+0.45*(coalesce(d.s_def_avg,ld.s)/nullif(ld.s,0)-1))) s_def,
                greatest(0.88,least(1.12,1+0.45*(coalesce(d.b_def_avg,ld.b)/nullif(ld.b,0)-1))) b_def,
                greatest(0.94,least(1.06,((coalesce(ph.pace_avg,lp.pace)+coalesce(pa.pace_avg,lp.pace))/2)/nullif(lp.pace,0))) pace_factor,
                CASE WHEN is_home AND home_points_rate IS NOT NULL AND points_rate>0 THEN greatest(0.90,least(1.10,0.5+0.5*home_points_rate/points_rate))
                     WHEN NOT is_home AND away_points_rate IS NOT NULL AND points_rate>0 THEN greatest(0.90,least(1.10,0.5+0.5*away_points_rate/points_rate)) ELSE 1 END p_venue,
                CASE WHEN is_home AND home_rebounds_rate IS NOT NULL AND rebounds_rate>0 THEN greatest(0.90,least(1.10,0.5+0.5*home_rebounds_rate/rebounds_rate))
                     WHEN NOT is_home AND away_rebounds_rate IS NOT NULL AND rebounds_rate>0 THEN greatest(0.90,least(1.10,0.5+0.5*away_rebounds_rate/rebounds_rate)) ELSE 1 END r_venue,
                CASE WHEN is_home AND home_assists_rate IS NOT NULL AND assists_rate>0 THEN greatest(0.90,least(1.10,0.5+0.5*home_assists_rate/assists_rate))
                     WHEN NOT is_home AND away_assists_rate IS NOT NULL AND assists_rate>0 THEN greatest(0.90,least(1.10,0.5+0.5*away_assists_rate/assists_rate)) ELSE 1 END a_venue,
                CASE WHEN is_home AND home_threes_rate IS NOT NULL AND threes_rate>0 THEN greatest(0.90,least(1.10,0.5+0.5*home_threes_rate/threes_rate))
                     WHEN NOT is_home AND away_threes_rate IS NOT NULL AND threes_rate>0 THEN greatest(0.90,least(1.10,0.5+0.5*away_threes_rate/threes_rate)) ELSE 1 END t_venue,
                CASE WHEN is_home AND home_steals_rate IS NOT NULL AND steals_rate>0 THEN greatest(0.90,least(1.10,0.5+0.5*home_steals_rate/steals_rate))
                     WHEN NOT is_home AND away_steals_rate IS NOT NULL AND steals_rate>0 THEN greatest(0.90,least(1.10,0.5+0.5*away_steals_rate/steals_rate)) ELSE 1 END s_venue,
                CASE WHEN is_home AND home_blocks_rate IS NOT NULL AND blocks_rate>0 THEN greatest(0.90,least(1.10,0.5+0.5*home_blocks_rate/blocks_rate))
                     WHEN NOT is_home AND away_blocks_rate IS NOT NULL AND blocks_rate>0 THEN greatest(0.90,least(1.10,0.5+0.5*away_blocks_rate/blocks_rate)) ELSE 1 END b_venue
              FROM player_roll h
              LEFT JOIN defense_roll d ON d.game_id=h.game_id AND d.defense_team_id=h.opponent_team_id
              LEFT JOIN pace_roll ph ON ph.game_id=h.game_id AND ph.team_id=h.team_id
              LEFT JOIN pace_roll pa ON pa.game_id=h.game_id AND pa.team_id=h.opponent_team_id
              CROSS JOIN league_defense ld CROSS JOIN league_pace lp
              WHERE h.sample_size>=3
            ),
            predictions AS (
              SELECT *,
                points_rate*expected_minutes/36*p_def*p_venue*pace_factor pred_points,
                rebounds_rate*expected_minutes/36*r_def*r_venue*pace_factor pred_rebounds,
                assists_rate*expected_minutes/36*a_def*a_venue*pace_factor pred_assists,
                threes_rate*expected_minutes/36*t_def*t_venue*pace_factor pred_threes,
                steals_rate*expected_minutes/36*s_def*s_venue*pace_factor pred_steals,
                blocks_rate*expected_minutes/36*b_def*b_venue*pace_factor pred_blocks
              FROM scored WHERE season>=2026
            ),
            all_stats AS (
              SELECT season,game_date,'points' stat,points actual,baseline_points baseline,pred_points prediction FROM predictions
              UNION ALL SELECT season,game_date,'rebounds',rebounds,baseline_rebounds,pred_rebounds FROM predictions
              UNION ALL SELECT season,game_date,'assists',assists,baseline_assists,pred_assists FROM predictions
              UNION ALL SELECT season,game_date,'threes_made',threes_made,baseline_threes,pred_threes FROM predictions
              UNION ALL SELECT season,game_date,'steals',steals,baseline_steals,pred_steals FROM predictions
              UNION ALL SELECT season,game_date,'blocks',blocks,baseline_blocks,pred_blocks FROM predictions
              UNION ALL SELECT season,game_date,'pra',points+rebounds+assists,baseline_points+baseline_rebounds+baseline_assists,pred_points+pred_rebounds+pred_assists FROM predictions
              UNION ALL SELECT season,game_date,'pr',points+rebounds,baseline_points+baseline_rebounds,pred_points+pred_rebounds FROM predictions
              UNION ALL SELECT season,game_date,'pa',points+assists,baseline_points+baseline_assists,pred_points+pred_assists FROM predictions
              UNION ALL SELECT season,game_date,'ra',rebounds+assists,baseline_rebounds+baseline_assists,pred_rebounds+pred_assists FROM predictions
            )
            ,weights AS (
              SELECT unnest(ARRAY[0.00,0.10,0.20,0.30,0.40,0.50,0.75,1.00]::numeric[]) weight
            ),
            candidate_rows AS (
              SELECT a.stat,a.season,a.game_date,a.actual,a.baseline,w.weight,
                ((1-w.weight)*a.baseline+w.weight*a.prediction) tested_prediction
              FROM all_stats a CROSS JOIN weights w
            ),
            metrics AS (
              SELECT stat,weight,
                count(*) FILTER(WHERE season=2026)::int calibration_count,
                count(DISTINCT game_date) FILTER(WHERE season=2026)::int calibration_dates,
                count(*) FILTER(WHERE season=2027)::int holdout_count,
                count(DISTINCT game_date) FILTER(WHERE season=2027)::int holdout_dates,
                round(avg(abs(actual-baseline)) FILTER(WHERE season=2026)::numeric,3) calibration_baseline_mae,
                round(avg(abs(actual-tested_prediction)) FILTER(WHERE season=2026)::numeric,3) calibration_mae,
                round(avg(abs(actual-baseline)) FILTER(WHERE season=2027)::numeric,3) holdout_baseline_mae,
                round(avg(abs(actual-tested_prediction)) FILTER(WHERE season=2027)::numeric,3) holdout_mae,
                round(avg(tested_prediction-actual) FILTER(WHERE season=2027)::numeric,3) holdout_bias,
                round((100*(avg(abs(actual-baseline)) FILTER(WHERE season=2027)-avg(abs(actual-tested_prediction)) FILTER(WHERE season=2027))/nullif(avg(abs(actual-baseline)) FILTER(WHERE season=2027),0))::numeric,2) holdout_improvement_pct
              FROM candidate_rows
              GROUP BY stat,weight
            ),
            ranked AS (
              SELECT m.*,
                CASE WHEN stat IN ('threes_made','steals') THEN 0.00 ELSE 0.20 END current_production_weight,
                row_number() OVER(PARTITION BY stat ORDER BY calibration_mae ASC,
                  abs(weight-CASE WHEN stat IN ('threes_made','steals') THEN 0.00 ELSE 0.20 END) ASC) calibration_rank
              FROM metrics m
            )
            SELECT stat,weight,current_production_weight,calibration_count,calibration_dates,
              holdout_count,holdout_dates,calibration_baseline_mae,calibration_mae,
              holdout_baseline_mae,holdout_mae,holdout_bias,holdout_improvement_pct,calibration_rank
            FROM ranked
            ORDER BY stat,calibration_rank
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
        AND p.model_version_id=(SELECT active_model_version_id FROM model_control WHERE model_key='courtside_player_performance')
        AND p.projected_mean IS NOT NULL AND pg.actual_value IS NOT NULL
    `);

    const automationResult = await pool.query(`
      SELECT c.active_model_version_id,active.version active_version,
        c.previous_model_version_id,previous.version previous_version,
        c.updated_at,c.updated_by,
        COALESCE((SELECT json_agg(x ORDER BY x.created_at DESC) FROM (
          SELECT id,status,created_at,evaluation,candidate_config
          FROM model_candidate_evaluations
          WHERE model_key='courtside_player_performance'
          ORDER BY created_at DESC LIMIT 12
        ) x),'[]'::json) history
      FROM model_control c
      JOIN model_versions active ON active.id=c.active_model_version_id
      LEFT JOIN model_versions previous ON previous.id=c.previous_model_version_id
      WHERE c.model_key='courtside_player_performance'
    `);
    const rows = result.rows;
    const bestByCategory = rows.filter(row => Number(row.candidate_rank)===1);

    // Select one shared recent-form blend using calibration data only, then
    // judge it on the untouched holdout. Do not promote from a single holdout.
    const weightRows = featureWeights.rows;
    const testedWeights = [...new Set(weightRows.map(row => Number(row.weight)))];
    // Only score categories whose contextual component is actually used by the
    // live projection SQL. Threes and steals intentionally remain at baseline.
    const activeRows = weightRows.filter(row => Number(row.current_production_weight) > 0);
    const statKeys = [...new Set(activeRows.map(row => String(row.stat)))];
    const currentWeightFor = (stat: string) =>
      Number(activeRows.find(row => String(row.stat) === stat)?.current_production_weight ?? 0);
    const metricFor = (weight: number, stat: string) =>
      weightRows.find(row => Number(row.weight) === weight && String(row.stat) === stat);
    const aggregateFor = (weight: number, field: "calibration_mae" | "holdout_mae", useLiveWeight = false) => {
      const selected = statKeys.map(stat => metricFor(useLiveWeight ? currentWeightFor(stat) : weight, stat)).filter(Boolean);
      const countField = field === "calibration_mae" ? "calibration_count" : "holdout_count";
      const total = selected.reduce((sum, row) => sum + Number(row[countField] || 0), 0);
      return total ? selected.reduce((sum, row) => sum + Number(row[field] || 0) * Number(row[countField] || 0), 0) / total : null;
    };
    const bestSharedWeight = testedWeights
      .map(weight => ({weight, calibrationMae:aggregateFor(weight,"calibration_mae")}))
      .filter(item => item.calibrationMae != null)
      .sort((a,b) => Number(a.calibrationMae)-Number(b.calibrationMae) || Math.abs(a.weight-0.20)-Math.abs(b.weight-0.20))[0];
    const baselineHoldoutMae = aggregateFor(0,"holdout_mae",true);
    const candidateHoldoutMae = bestSharedWeight ? aggregateFor(bestSharedWeight.weight,"holdout_mae") : null;
    const categoryChecks = bestSharedWeight ? statKeys.map(stat => {
      const base = metricFor(currentWeightFor(stat),stat);
      const candidate = metricFor(bestSharedWeight.weight,stat);
      const sampleOk = Number(candidate?.holdout_count || 0) >= 100 && Number(candidate?.holdout_dates || 0) >= 3;
      const noRegression = Number(candidate?.holdout_mae) <= Number(base?.holdout_mae) * 1.05;
      const biasOk = Math.abs(Number(candidate?.holdout_bias || 0)) <= 2;
      return {stat,currentWeight:currentWeightFor(stat),sampleOk,noRegression,biasOk,baselineMae:base?.holdout_mae,candidateMae:candidate?.holdout_mae,bias:candidate?.holdout_bias};
    }) : [];
    const holdoutImprovementPct = baselineHoldoutMae && candidateHoldoutMae != null
      ? (100 * (baselineHoldoutMae - candidateHoldoutMae) / baselineHoldoutMae) : null;
    const firstHoldoutPass = Boolean(bestSharedWeight)
      && categoryChecks.length === statKeys.length
      && categoryChecks.every(item => item.sampleOk && item.noRegression && item.biasOk)
      && Number(holdoutImprovementPct) >= 2
      && Math.abs(bestSharedWeight.weight-0.20) > 0.0001;
    const promotionAssessment = {
      status: firstHoldoutPass ? "awaiting_independent_confirmation" : "not_eligible",
      currentRecentFormWeight: 0.20,
      candidateRecentFormWeight: bestSharedWeight?.weight ?? null,
      calibrationMae: bestSharedWeight?.calibrationMae ?? null,
      holdoutMae: candidateHoldoutMae,
      baselineHoldoutMae,
      holdoutImprovementPct: holdoutImprovementPct == null ? null : Number(holdoutImprovementPct.toFixed(2)),
      categoryChecks,
      canPromote: false,
      reason: firstHoldoutPass
        ? "The candidate cleared the first holdout gate, but automatic promotion is blocked until it also passes a second independent, later-date confirmation window. This prevents promoting a setting based on one favorable split."
        : "No shared blend setting cleared every category's sample, bias, regression and 2% aggregate holdout-improvement requirements. The live model remains unchanged.",
      gates: {minimumHoldoutGradesPerCategory:100,minimumHoldoutDatesPerCategory:3,maximumAbsoluteCategoryBias:2,maximumCategoryRegressionPct:5,minimumAggregateImprovementPct:2,requiredIndependentHoldoutWindows:2}
    };
    const minimums = { calibrationDates:3, minimumDailyGrades:5, minimumTestDates:3, minimumTestGrades:100 };
    return NextResponse.json({
      baselineVersion:automationResult.rows[0]?.active_version ?? "2.0.0",
      method:"Expanding and rolling walk-forward bias calibration. Each test date uses only earlier completed dates to calculate its adjustment. Adjustments are capped at ±3 stat units. Historical component-weight tests reconstruct forecasts from pregame player, defense, pace, venue and rest history; 2025-26 is the calibration season and 2026-27 is the holdout season.",
      summary:summary.rows[0],
      minimums,
      candidates:rows,
      bestByCategory,
      bestFeatureWeights:featureWeights.rows.filter(row=>Number(row.calibration_rank)===1),
      promotionAssessment
    },{headers:{"Cache-Control":"s-maxage=900, stale-while-revalidate=3600"}});
  } catch(error) {
    console.error("Automatic model experiments failed",error);
    return NextResponse.json({error:"Automatic model experiments are temporarily unavailable."},{status:503});
  }
}
