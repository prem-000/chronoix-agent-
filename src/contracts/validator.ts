import fs from 'node:fs';
import path from 'node:path';
import type { ErrorObject, ValidateFunction } from 'ajv';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

interface AjvInstance {
  addSchema(schema: Record<string, unknown>): void;
  getSchema(keyRef: string): ValidateFunction | undefined;
}

export class ContractValidator {
  private readonly ajv: AjvInstance;

  constructor(contractsDir = path.resolve(process.cwd(), 'contracts')) {
    const AjvCtor = Ajv2020 as unknown as new (opts: Record<string, unknown>) => AjvInstance;
    const instance = new AjvCtor({
      strict: false,
      allErrors: true,
    });
    (addFormats as unknown as (ajv: AjvInstance) => void)(instance);
    this.ajv = instance;

    const files = fs
      .readdirSync(contractsDir)
      .filter((f) => f.endsWith('.schema.json'));
    for (const file of files) {
      const schema = JSON.parse(
        fs.readFileSync(path.join(contractsDir, file), 'utf8'),
      ) as Record<string, unknown>;
      this.ajv.addSchema(schema);
    }
  }

  validate(schemaFile: string, data: unknown): { valid: boolean; errors: string[] } {
    const schemaId = `https://chronix.local/contracts/${schemaFile}`;
    const fn = this.ajv.getSchema(schemaId);
    if (!fn) {
      return { valid: false, errors: [`Schema not found: ${schemaFile}`] };
    }
    const ok = fn(data);
    if (ok) {
      return { valid: true, errors: [] };
    }
    const errors = (fn.errors ?? []).map(
      (e: ErrorObject) => `${e.instancePath || '/'} ${e.message ?? 'invalid'}`,
    );
    return { valid: false, errors };
  }
}
