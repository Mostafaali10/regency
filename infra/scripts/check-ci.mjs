// A skipped step can leave its job green. Require evidence from every job
// before allowing the aggregate check to pass.
const needs = JSON.parse(process.env.CI_NEEDS);
for (const job of ['node', 'dotnet', 'infra', 'e2e']) {
  const status = needs[job];
  const outcomes = JSON.parse(status?.outputs?.outcomes || '[]');
  if (status?.result !== 'success' || !Array.isArray(outcomes) || !outcomes.length ||
      outcomes.some(outcome => outcome !== 'success')) {
    console.error(`::error::${job} was incomplete or failed. Check its individual steps.`);
    process.exitCode = 1;
  }
}
