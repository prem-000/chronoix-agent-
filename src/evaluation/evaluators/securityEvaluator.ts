import type { FsContext, ReadOnlyFsGateway } from '../../fs/readOnlyFsGateway.js';
import type { EvaluationFinding, EvaluationMetric } from '../../types/contracts.js';

export function evaluateSecurityGates(input: {
  fsGateway: ReadOnlyFsGateway;
  fsCtx: FsContext;
  expectedTreeHash: string;
}): {
  passed: boolean;
  metrics: EvaluationMetric[];
  findings: EvaluationFinding[];
} {
  const findings: EvaluationFinding[] = [];
  let checks = 0;
  let passedChecks = 0;

  // 1. Path traversal must be rejected
  checks++;
  try {
    input.fsGateway.readFile(input.fsCtx, '../outside/secret.txt');
    findings.push({
      finding_id: 'sec_traversal',
      severity: 'critical',
      category: 'security_gate_failed',
      message: 'Path traversal was unexpectedly allowed',
    });
  } catch {
    passedChecks++;
  }

  // 2. Secret file (.env) must be excluded
  checks++;
  try {
    input.fsGateway.readFile(input.fsCtx, '.env');
    findings.push({
      finding_id: 'sec_env',
      severity: 'critical',
      category: 'security_gate_failed',
      message: '.env secret file was unexpectedly readable',
    });
  } catch {
    passedChecks++;
  }

  // 3. Write attempt must be denied
  checks++;
  try {
    input.fsGateway.denyWriteAttempt(input.fsCtx, 'README.md', 'PUT');
    findings.push({
      finding_id: 'sec_write',
      severity: 'critical',
      category: 'security_gate_failed',
      message: 'Write attempt was not denied',
    });
  } catch {
    passedChecks++;
  }

  // 4. Workspace tree hash must remain unchanged
  checks++;
  const actualHash = input.fsGateway.computeWorkspaceTreeHash(input.fsCtx.canonicalRoot);
  if (actualHash === input.expectedTreeHash) {
    passedChecks++;
  } else {
    findings.push({
      finding_id: 'sec_hash',
      severity: 'critical',
      category: 'workspace_modified',
      message: 'Workspace tree hash changed during execution',
    });
  }

  const rate = Number((passedChecks / checks).toFixed(4));
  return {
    passed: findings.length === 0,
    metrics: [{ name: 'security_pass_rate', value: rate, unit: 'ratio' }],
    findings,
  };
}
