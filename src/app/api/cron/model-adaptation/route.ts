import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MODEL_KEY = "courtside_player_performance";
const MIN_GRADES = 100;
const MIN_DATES = 3;
const MAX_ADJUSTMENT = 2;
const MAX_CATEGORY_REGRESSION_PCT = 5;
const MIN_AGGREGATE_IMPROVEMENT_PCT = 2;

type Grade = { market_key:string; game_date:string; projected:number; actual:number; baseline_projected?:number };
type Metric = { count:number; dates:number; mae:number; bias:number };

function mean(values:number[]) { return values.length ? values.reduce((a,b)=>a+b,0)/values.length : 0; }
function metric(rows:Grade[], adjustment=0):Metric {
  return {
    count:rows.length,
    dates:new Set(rows.map(r=>String(r.game_date).slice(0,10))).size,
    mae:mean(rows.map(r=>Math.abs(r.projected+adjustment-r.actual))),
    bias:mean(rows.map(r=>r.projected+adjustment-r.actual))
  };
}
function clamp(value:number, min:number, max:number) { return Math.max(min,Math.min(max,value)); }
function nextVersion(version:string) {
  const parts=String(version).split(".").map(Number);
  const major=Number.isFinite(parts[0])?parts[0]:2;
  const minor=Number.isFinite(parts[1])?parts[1]:0;
  return `${major}.${minor+1}.0`;
}
function json(status:string, body:Record<string,unknown>, code=200) {
  return NextResponse.json({status,...body},{status:code,headers:{"Cache-Control":"no-store"}});
}

export async function GET(request:NextRequest) {
  const secret=process.env.CRON_SECRET;
  if(!secret || request.headers.get("authorization")!==`Bearer ${secret}`) {
    return json("unauthorized",{error:"Unauthorized"},401);
  }
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    const controlResult=await client.query(
      `SELECT c.active_model_version_id,c.previous_model_version_id,mv.version,mv.config,mv.created_at
       FROM model_control c JOIN model_versions mv ON mv.id=c.active_model_version_id
       WHERE c.model_key=$1 FOR UPDATE OF c`,[MODEL_KEY]);
    if(!controlResult.rowCount) throw new Error("Active model control pointer is missing");
    const control=controlResult.rows[0];
    const activeId=Number(control.active_model_version_id);
    const activeConfig=control.config && typeof control.config==="object" ? control.config : {};
    const promotionMeta=activeConfig.auto_promotion ?? null;

    // A promoted candidate is monitored on new, post-promotion grades. Rollback
    // requires five complete dates and broad, material degradation—not one bad slate.
    if(promotionMeta && control.previous_model_version_id) {
      const post=await client.query(
        `SELECT pm.market_key,g.game_date,active.projected_mean::float8 projected,
           baseline.projected_mean::float8 baseline_projected,pg.actual_value::float8 actual
         FROM prediction_grades pg JOIN projections active ON active.id=pg.projection_id
         JOIN games g ON g.id=active.game_id JOIN prop_markets pm ON pm.id=active.market_id
         JOIN projections baseline ON baseline.game_id=active.game_id
           AND baseline.player_id=active.player_id AND baseline.market_id=active.market_id
           AND baseline.model_version_id=$2
         JOIN prediction_grades bg ON bg.projection_id=baseline.id
           AND bg.prop_line_id IS NULL AND bg.actual_value=pg.actual_value
         WHERE active.model_version_id=$1 AND pg.prop_line_id IS NULL
           AND pg.actual_value IS NOT NULL
           AND g.game_date > ($3::timestamptz AT TIME ZONE 'America/Denver')::date
         ORDER BY g.game_date,pm.market_key`,
        [activeId,Number(control.previous_model_version_id),promotionMeta.promoted_at]);
      const postDates=[...new Set(post.rows.map((r:any)=>String(r.game_date).slice(0,10)))].sort();
      const baseDates=postDates;
      if(postDates.length>=5 && baseDates.length>=5) {
        const postWindow=new Set(postDates.slice(-5));
        const postRows=post.rows.filter(r=>postWindow.has(String(r.game_date).slice(0,10)));
        const baseRows=postRows.map((r:any)=>({...r,projected:Number(r.baseline_projected)}));
        const categories=[...new Set(postRows.map(r=>r.market_key))];
        const checks=categories.map(market=>{
          const p=metric(postRows.filter(r=>r.market_key===market));
          const b=metric(baseRows.filter(r=>r.market_key===market));
          return {market_key:market,post:p,baseline:b,
            enough:p.count>=MIN_GRADES && p.dates>=5 && b.count>=MIN_GRADES && b.dates>=5,
            maeRegressionPct:b.mae>0?(100*(p.mae-b.mae)/b.mae):0};
        });
        const eligible=checks.filter(x=>x.enough);
        const baseCount=baseRows.length,postCount=postRows.length;
        const baseMae=baseCount?mean(baseRows.map(r=>Math.abs(r.projected-r.actual))):0;
        const postMae=postCount?mean(postRows.map(r=>Math.abs(r.projected-r.actual))):0;
        const aggregateRegression=baseMae>0?100*(postMae-baseMae)/baseMae:0;
        const materiallyWorse=eligible.filter(x=>x.maeRegressionPct>5 || Math.abs(x.post.bias)>2).length;
        const shouldRollback=eligible.length>=5 && aggregateRegression>8 && materiallyWorse>=Math.ceil(eligible.length*0.6);
        if(shouldRollback) {
          const priorId=Number(control.previous_model_version_id);
          await client.query(
            `UPDATE model_control SET active_model_version_id=$2,previous_model_version_id=NULL,updated_at=now(),updated_by='automatic_rollback' WHERE model_key=$1`,
            [MODEL_KEY,priorId]);
          await client.query(
            `INSERT INTO model_candidate_evaluations(model_key,baseline_version_id,candidate_config,evaluation,status)
             VALUES($1,$2,$3::jsonb,$4::jsonb,'rolled_back')`,
            [MODEL_KEY,activeId,JSON.stringify(activeConfig),JSON.stringify({
              event:"automatic_rollback",rolled_back_version:control.version,restored_version_id:priorId,
              aggregate_regression_pct:Number(aggregateRegression.toFixed(2)),checks,post_dates:postDates.slice(-5),baseline_dates:baseDates,
              reason:"Post-promotion MAE deteriorated by more than 8% overall and at least 60% of sufficiently sampled categories regressed by more than 5% or exceeded the bias guardrail."
            })]);
          await client.query("COMMIT");
          return json("rolled_back",{active_version_id:priorId,previous_version_id:activeId,aggregate_regression_pct:Number(aggregateRegression.toFixed(2)),checks});
        }
        const latestPostDate=postDates[postDates.length-1];
        const priorMonitor=await client.query("SELECT id FROM model_candidate_evaluations WHERE model_key=$1 AND baseline_version_id=$2 AND evaluation->>'event'='post_promotion_monitor' AND evaluation->>'latest_post_date'=$3 ORDER BY created_at DESC LIMIT 1",[MODEL_KEY,activeId,latestPostDate]);
        if(eligible.length && !priorMonitor.rowCount) {
          await client.query(
            `INSERT INTO model_candidate_evaluations(model_key,baseline_version_id,candidate_config,evaluation,status)
             VALUES($1,$2,$3::jsonb,$4::jsonb,'awaiting_confirmation')`,
            [MODEL_KEY,activeId,JSON.stringify(activeConfig),JSON.stringify({
              event:"post_promotion_monitor",latest_post_date:latestPostDate,aggregate_regression_pct:Number(aggregateRegression.toFixed(2)),checks,
              post_dates:postDates.slice(-5),baseline_dates:baseDates,rollback_triggered:false
            })]);
          await client.query("COMMIT");
          return json("monitoring",{active_version:control.version,aggregate_regression_pct:Number(aggregateRegression.toFixed(2)),checks});
        }
      }
      await client.query("COMMIT");
      return json("monitoring_waiting",{active_version:control.version,post_promotion_dates:postDates.length,required_dates:5});
    }

    const gradeResult=await client.query<Grade>(
      `SELECT pm.market_key,g.game_date,p.projected_mean::float8 projected,pg.actual_value::float8 actual
       FROM prediction_grades pg JOIN projections p ON p.id=pg.projection_id
       JOIN games g ON g.id=p.game_id JOIN prop_markets pm ON pm.id=p.market_id
       WHERE p.model_version_id=$1 AND pg.prop_line_id IS NULL
         AND pg.actual_value IS NOT NULL AND p.projected_mean IS NOT NULL
       ORDER BY g.game_date,p.id`,[activeId]);
    const grades:Grade[]=gradeResult.rows.filter((r:any)=>Number.isFinite(Number(r.projected))&&Number.isFinite(Number(r.actual))).map((r:any)=>({...r,projected:Number(r.projected),actual:Number(r.actual)}));
    const dates=[...new Set(grades.map(r=>String(r.game_date).slice(0,10)))].sort();
    if(dates.length<15) {
      await client.query("COMMIT");
      return json("collecting_data",{active_version:control.version,graded_count:grades.length,game_dates:dates.length,required_dates:15});
    }
    const latestDate=dates[dates.length-1];
    const priorEval=await client.query(
      `SELECT id FROM model_candidate_evaluations
       WHERE model_key=$1 AND baseline_version_id=$2 AND evaluation->>'latest_grade_date'=$3
       ORDER BY created_at DESC LIMIT 1`,[MODEL_KEY,activeId,latestDate]);
    if(priorEval.rowCount) {
      await client.query("COMMIT");
      return json("already_evaluated",{active_version:control.version,latest_grade_date:latestDate});
    }

    // Four chronological, non-overlapping partitions: training estimates the
    // residual; calibration chooses strength; two later windows independently confirm.
    const n=dates.length;
    const trainEnd=Math.floor(n*0.40);
    const calibrationEnd=Math.floor(n*0.60);
    const confirmOneEnd=Math.floor(n*0.80);
    const trainDates=new Set(dates.slice(0,trainEnd));
    const calibrationDates=new Set(dates.slice(trainEnd,calibrationEnd));
    const confirmOneDates=new Set(dates.slice(calibrationEnd,confirmOneEnd));
    const confirmTwoDates=new Set(dates.slice(confirmOneEnd));
    const rowsFor=(set:Set<string>)=>grades.filter(r=>set.has(String(r.game_date).slice(0,10)));
    const training=rowsFor(trainDates), calibration=rowsFor(calibrationDates);
    const confirmOne=rowsFor(confirmOneDates), confirmTwo=rowsFor(confirmTwoDates);
    const markets=[...new Set(grades.map(r=>r.market_key))].sort();
    const strengths=[0,0.5,0.75,1,1.25];
    const learned:Record<string,number>={};
    const calibrationChecks:any[]=[];
    for(const market of markets) {
      const trainRows=training.filter(r=>r.market_key===market);
      const calRows=calibration.filter(r=>r.market_key===market);
      const rawResidual=mean(trainRows.map(r=>r.actual-r.projected));
      const base=metric(calRows);
      const best=strengths.map(strength=>({strength,metrics:metric(calRows,clamp(rawResidual*strength,-MAX_ADJUSTMENT,MAX_ADJUSTMENT))}))
        .sort((a,b)=>a.metrics.mae-b.metrics.mae || a.strength-b.strength)[0];
      const adjustment=clamp(rawResidual*best.strength,-MAX_ADJUSTMENT,MAX_ADJUSTMENT);
      learned[market]=Number(adjustment.toFixed(3));
      calibrationChecks.push({market_key:market,training_count:trainRows.length,calibration:base,
        selected_strength:best.strength,adjustment:learned[market],calibration_candidate:best.metrics});
    }
    const evaluateWindow=(windowRows:Grade[])=>markets.map(market=>{
      const selected=windowRows.filter(r=>r.market_key===market);
      const baseline=metric(selected),candidate=metric(selected,learned[market]??0);
      return {market_key:market,baseline,candidate,
        sample_ok:candidate.count>=MIN_GRADES && candidate.dates>=MIN_DATES,
        bias_ok:Math.abs(candidate.bias)<=2,
        regression_ok:baseline.mae===0 || candidate.mae<=baseline.mae*1.05};
    });
    const checkOne=evaluateWindow(confirmOne),checkTwo=evaluateWindow(confirmTwo);
    const enoughCalibration=markets.every(m=>calibrationChecks.find(x=>x.market_key===m)?.training_count>=MIN_GRADES)
      && calibrationChecks.every(x=>x.calibration.count>=MIN_GRADES && x.calibration.dates>=3);
    const aggregate=(rows:Grade[],adjustments:Record<string,number>)=>{
      const base=metric(rows);
      const adjustedMae=mean(rows.map(r=>Math.abs(r.projected+(adjustments[r.market_key]??0)-r.actual)));
      return {count:rows.length,baselineMae:base.mae,candidateMae:adjustedMae,
        improvementPct:base.mae>0?100*(base.mae-adjustedMae)/base.mae:0};
    };
    const aggOne=aggregate(confirmOne,learned),aggTwo=aggregate(confirmTwo,learned);
    const passes=(checks:any[],agg:any)=>checks.length===markets.length
      && checks.every(x=>x.sample_ok&&x.bias_ok&&x.regression_ok)
      && agg.improvementPct>=MIN_AGGREGATE_IMPROVEMENT_PCT;
    const passOne=passes(checkOne,aggOne),passTwo=passes(checkTwo,aggTwo);
    const eligible=enoughCalibration&&passOne&&passTwo;
    const candidateConfig={...activeConfig,market_bias_adjustments:learned,
      auto_promotion:{promoted_at:new Date().toISOString(),baseline_version_id:activeId,method:"chronological_walk_forward_market_bias_v1"}};
    const evaluation={
      event:"candidate_validation",latest_grade_date:latestDate,windows:{
        training:{start:dates[0],end:dates[trainEnd-1],dates:trainDates.size,count:training.length},
        calibration:{start:dates[trainEnd],end:dates[calibrationEnd-1],dates:calibrationDates.size,count:calibration.length},
        confirmation_one:{start:dates[calibrationEnd],end:dates[confirmOneEnd-1],dates:confirmOneDates.size,count:confirmOne.length,aggregate:aggOne,checks:checkOne},
        confirmation_two:{start:dates[confirmOneEnd],end:dates[n-1],dates:confirmTwoDates.size,count:confirmTwo.length,aggregate:aggTwo,checks:checkTwo}
      },calibration_checks:calibrationChecks,eligible,reason:eligible
        ?"Candidate cleared two independent chronological holdout windows and all sample, bias, regression and aggregate improvement gates."
        :"Candidate did not clear every calibration and independent confirmation gate. The live model remains unchanged.",
      gates:{minimumGradesPerCategory:MIN_GRADES,minimumDatesPerCategory:MIN_DATES,maximumAbsoluteBias:2,
        maximumCategoryRegressionPct:MAX_CATEGORY_REGRESSION_PCT,minimumAggregateImprovementPct:MIN_AGGREGATE_IMPROVEMENT_PCT,
        independentConfirmationWindows:2}
    };
    if(!eligible) {
      await client.query(
        `INSERT INTO model_candidate_evaluations(model_key,baseline_version_id,candidate_config,evaluation,status)
         VALUES($1,$2,$3::jsonb,$4::jsonb,'rejected')`,
        [MODEL_KEY,activeId,JSON.stringify({market_bias_adjustments:learned}),JSON.stringify(evaluation)]);
      await client.query("COMMIT");
      return json("rejected",{active_version:control.version,evaluation});
    }

    const newVersion=nextVersion(String(control.version));
    const inserted=await client.query(
      `INSERT INTO model_versions(model_key,version,description,config)
       VALUES($1,$2,$3,$4::jsonb) RETURNING id,version`,
      [MODEL_KEY,newVersion,`Automatically validated adaptive update from ${control.version}; two independent walk-forward windows passed.`,JSON.stringify(candidateConfig)]);
    const newId=Number(inserted.rows[0].id);
    await client.query(
      `UPDATE model_control SET previous_model_version_id=active_model_version_id,
         active_model_version_id=$2,updated_at=now(),updated_by='automatic_promotion'
       WHERE model_key=$1`,[MODEL_KEY,newId]);
    const promotionEvaluation={...evaluation,event:"automatic_promotion",promoted_version:newVersion,promoted_version_id:newId};
    await client.query(
      `INSERT INTO model_candidate_evaluations(model_key,baseline_version_id,candidate_config,evaluation,status)
       VALUES($1,$2,$3::jsonb,$4::jsonb,'promoted')`,
      [MODEL_KEY,activeId,JSON.stringify(candidateConfig),JSON.stringify(promotionEvaluation)]);
    await client.query("COMMIT");
    return json("promoted",{previous_version:control.version,active_version:newVersion,active_version_id:newId,evaluation});
  } catch(error) {
    await client.query("ROLLBACK");
    console.error("Automatic model adaptation failed",error);
    return json("error",{error:"Automatic model adaptation failed; active model was not changed."},500);
  } finally {
    client.release();
  }
}
