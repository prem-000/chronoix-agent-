import fs from 'node:fs';
import path from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

const contractsDir = path.resolve(process.cwd(), 'contracts');
const examplesDir = path.join(contractsDir, 'examples');
const invalidExamplesDir = path.join(examplesDir, 'invalid');

function loadJson(filePath: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
}

function resolveSchemaIdForExample(filename: string): string {
  const base = filename.split('.')[0];
  return `https://chronix.local/contracts/${base}.schema.json`;
}

function main(): void {
  const ajv = new (Ajv2020 as unknown as new (opts: Record<string, unknown>) => Ajv2020)({
    strict: false,
    allErrors: true,
  });
  (addFormats as unknown as (instance: Ajv2020) => void)(ajv);

  const schemaFiles = fs
    .readdirSync(contractsDir)
    .filter((f) => f.endsWith('.schema.json'))
    .sort();

  if (schemaFiles.length === 0) {
    throw new Error('No schema files found in contracts/');
  }

  for (const file of schemaFiles) {
    const schema = loadJson(path.join(contractsDir, file));
    ajv.addSchema(schema);
  }

  let failures = 0;

  // 1. Compile all non-defs schemas
  for (const file of schemaFiles) {
    if (file === 'common.defs.schema.json') {
      continue;
    }
    const schemaId = `https://chronix.local/contracts/${file}`;
    const validate = ajv.getSchema(schemaId);
    if (!validate) {
      console.error(`FAIL: Could not compile schema ${file} (${schemaId})`);
      failures++;
    } else {
      console.log(`OK schema compiled: ${file}`);
    }
  }

  // 2. Validate valid examples (must pass)
  if (fs.existsSync(examplesDir)) {
    const validFiles = fs
      .readdirSync(examplesDir)
      .filter((f) => f.endsWith('.json'))
      .sort();

    for (const file of validFiles) {
      const schemaId = resolveSchemaIdForExample(file);
      const validate = ajv.getSchema(schemaId);
      if (!validate) {
        console.error(`FAIL: No schema found for valid example ${file} (${schemaId})`);
        failures++;
        continue;
      }
      const data = loadJson(path.join(examplesDir, file));
      const ok = validate(data);
      if (!ok) {
        console.error(`FAIL: Valid example ${file} rejected:`, validate.errors);
        failures++;
      } else {
        console.log(`OK valid example: ${file}`);
      }
    }
  }

  // 3. Validate invalid examples (must be rejected)
  if (fs.existsSync(invalidExamplesDir)) {
    const invalidFiles = fs
      .readdirSync(invalidExamplesDir)
      .filter((f) => f.endsWith('.json'))
      .sort();

    for (const file of invalidFiles) {
      const schemaId = resolveSchemaIdForExample(file);
      const validate = ajv.getSchema(schemaId);
      if (!validate) {
        console.error(`FAIL: No schema found for invalid example ${file} (${schemaId})`);
        failures++;
        continue;
      }
      const data = loadJson(path.join(invalidExamplesDir, file));
      const ok = validate(data);
      if (ok) {
        console.error(`FAIL: Invalid example ${file} unexpectedly passed validation`);
        failures++;
      } else {
        console.log(`OK invalid example rejected: ${file}`);
      }
    }
  }

  if (failures > 0) {
    console.error(`\nContract validation failed with ${failures} error(s).`);
    process.exit(1);
  }

  console.log('\nAll schemas compiled and all contract examples validated.');
}

main();
