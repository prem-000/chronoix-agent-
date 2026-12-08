import fs from 'node:fs';
import path from 'node:path';
import { compileFromFile } from 'json-schema-to-typescript';

const contractsDir = path.resolve(process.cwd(), 'contracts');
const outFile = path.resolve(process.cwd(), 'src', 'types', 'contracts.ts');

const SCHEMAS_TO_GENERATE = [
  'audit-event.schema.json',
  'error.schema.json',
  'workspace-authorize-request.schema.json',
  'workspace.schema.json',
  'workspace-index.schema.json',
  'project-discovery-result.schema.json',
  'conversation.schema.json',
  'conversation-message.schema.json',
  'plan-step.schema.json',
  'plan.schema.json',
  'stream-event.schema.json',
  'chat-request.schema.json',
  'chat-response.schema.json',
  'diagram.schema.json',
  'run.schema.json',
  'llm-request.schema.json',
  'llm-response.schema.json',
  'model-config.schema.json',
  'github-repository.schema.json',
  'github-search-request.schema.json',
  'github-search-result.schema.json',
  'github-evidence.schema.json',
  'github-compatibility.schema.json',
  'github-comparison.schema.json',
  'github-research-report.schema.json',
  'evaluation-case.schema.json',
  'evaluation-dataset.schema.json',
  'evaluation-metric.schema.json',
  'evaluation-finding.schema.json',
  'evaluation-result.schema.json',
  'evaluation-run.schema.json',
  'evaluation-baseline.schema.json',
  'evaluation-report.schema.json',
];

async function main(): Promise<void> {
  const parts: string[] = [
    '/* eslint-disable */',
    '/**',
    ' * AUTO-GENERATED FROM contracts/*.schema.json.',
    ' * Do not edit manually. Run: npm run contracts:generate',
    ' */',
    '',
  ];

  for (const file of SCHEMAS_TO_GENERATE) {
    const schemaPath = path.join(contractsDir, file);
    const ts = await compileFromFile(schemaPath, {
      cwd: contractsDir,
      bannerComment: '',
      additionalProperties: false,
      strictIndexSignatures: true,
    });
    parts.push(`// --- Source: contracts/${file} ---`);
    parts.push(ts.trim());
    parts.push('');
  }

  parts.push('// --- Derived convenience type aliases ---');
  parts.push("export type AuditAction = AuditEvent['action'];");
  parts.push("export type AuditOutcome = AuditEvent['outcome'];");
  parts.push("export type AuditActor = AuditEvent['actor'];");
  parts.push("export type AuditActorType = AuditEvent['actor']['type'];");
  parts.push("export type ErrorCode = ApiErrorEnvelope['error']['code'];");
  parts.push("export type WorkspaceStatus = WorkspaceRecord['status'];");
  parts.push("export type ProjectDiscoveryStatus = ProjectDiscoveryResult['status'];");
  parts.push('');

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, parts.join('\n'), 'utf8');
  console.log(`Generated ${path.relative(process.cwd(), outFile)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
