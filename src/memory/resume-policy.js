const GENERATION_RISK_STAGES = new Set([
  'comfy',
  'critic',
  'redispatch',
  'asset_collection',
  'manual_generation',
  'generation',
  'complete'
]);

function evaluateResumePolicy({
  status,
  runType,
  lastCheckpoint = null
} = {}) {
  if (status !== 'interrupted') {
    return {
      canAutoResume: false,
      resumable: false,
      resumeMode: 'not_applicable',
      resumeReason: 'run_not_interrupted'
    };
  }
  if (runType !== 'analysis') {
    return {
      canAutoResume: false,
      resumable: false,
      resumeMode: 'manual_restart_required',
      resumeReason: 'non_analysis_run'
    };
  }
  const stage = String(lastCheckpoint?.stage || '').trim().toLowerCase();
  if (GENERATION_RISK_STAGES.has(stage)) {
    return {
      canAutoResume: false,
      resumable: false,
      resumeMode: 'generation_review_required',
      resumeReason: `generation_risk_stage:${stage}`
    };
  }
  return {
    canAutoResume: true,
    resumable: true,
    resumeMode: 'restart_safe_phase',
    resumeReason: stage ? `analysis_stage:${stage}` : 'analysis_stage_unknown_but_no_generation_evidence'
  };
}

module.exports = { GENERATION_RISK_STAGES, evaluateResumePolicy };
