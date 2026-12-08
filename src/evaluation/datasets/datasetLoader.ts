import fs from 'node:fs';
import path from 'node:path';
import type { ContractValidator } from '../../contracts/validator.js';
import type {
  EvaluationBaseline,
  EvaluationDataset,
} from '../../types/contracts.js';

export function loadEvaluationDataset(
  filePath: string,
  validator: ContractValidator,
): EvaluationDataset {
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
  const check = validator.validate('evaluation-dataset.schema.json', raw);
  if (!check.valid) {
    throw new Error(
      `Invalid evaluation dataset (${filePath}): ${check.errors.join('; ')}`,
    );
  }
  return raw as EvaluationDataset;
}

export function loadAllDatasets(
  datasetsDir: string,
  validator: ContractValidator,
): EvaluationDataset[] {
  if (!fs.existsSync(datasetsDir)) return [];
  const files = fs
    .readdirSync(datasetsDir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  return files.map((f) =>
    loadEvaluationDataset(path.join(datasetsDir, f), validator),
  );
}

export function loadEvaluationBaseline(
  filePath: string,
  validator: ContractValidator,
): EvaluationBaseline {
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
  const check = validator.validate('evaluation-baseline.schema.json', raw);
  if (!check.valid) {
    throw new Error(
      `Invalid evaluation baseline (${filePath}): ${check.errors.join('; ')}`,
    );
  }
  return raw as EvaluationBaseline;
}
