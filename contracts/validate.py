#!/usr/bin/env python3
"""Validate all JSON Schema (2020-12) contracts and examples in /contracts."""

from __future__ import annotations

import json
import sys
from pathlib import Path

from jsonschema import Draft202012Validator
from jsonschema.exceptions import ValidationError
from referencing import Registry, Resource


def load_json(path: Path) -> dict:
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def resolve_schema_id(filename: str) -> str:
    base = filename.split(".")[0]
    return f"https://chronix.local/contracts/{base}.schema.json"


def main() -> int:
    contracts_dir = Path(__file__).resolve().parent
    examples_dir = contracts_dir / "examples"
    invalid_dir = examples_dir / "invalid"

    schema_files = sorted(contracts_dir.glob("*.schema.json"))
    if not schema_files:
        print("FAIL: No *.schema.json files found in contracts/", file=sys.stderr)
        return 1

    registry = Registry()
    schemas: dict[str, dict] = {}
    for sf in schema_files:
        doc = load_json(sf)
        schema_id = doc.get("$id") or f"https://chronix.local/contracts/{sf.name}"
        schemas[schema_id] = doc
        resource = Resource.from_contents(doc)
        registry = registry.with_resource(schema_id, resource)
        registry = registry.with_resource(sf.name, resource)

    failures = 0

    for sf in schema_files:
        if sf.name == "common.defs.schema.json":
            continue
        schema_id = f"https://chronix.local/contracts/{sf.name}"
        try:
            Draft202012Validator.check_schema(schemas[schema_id])
            print(f"OK schema compiled: {sf.name}")
        except Exception as exc:  # noqa: BLE001
            print(f"FAIL schema invalid {sf.name}: {exc}", file=sys.stderr)
            failures += 1

    if examples_dir.exists():
        for ex in sorted(examples_dir.glob("*.json")):
            schema_id = resolve_schema_id(ex.name)
            schema = schemas.get(schema_id)
            if not schema:
                print(f"FAIL no schema for valid example {ex.name} ({schema_id})", file=sys.stderr)
                failures += 1
                continue
            validator = Draft202012Validator(
                schema,
                registry=registry,
                format_checker=Draft202012Validator.FORMAT_CHECKER,
            )
            try:
                validator.validate(load_json(ex))
                print(f"OK valid example: {ex.name}")
            except ValidationError as exc:
                print(f"FAIL valid example rejected {ex.name}: {exc.message}", file=sys.stderr)
                failures += 1

    if invalid_dir.exists():
        for ex in sorted(invalid_dir.glob("*.json")):
            schema_id = resolve_schema_id(ex.name)
            schema = schemas.get(schema_id)
            if not schema:
                print(f"FAIL no schema for invalid example {ex.name} ({schema_id})", file=sys.stderr)
                failures += 1
                continue
            validator = Draft202012Validator(
                schema,
                registry=registry,
                format_checker=Draft202012Validator.FORMAT_CHECKER,
            )
            errors = list(validator.iter_errors(load_json(ex)))
            if not errors:
                print(f"FAIL invalid example unexpectedly passed: {ex.name}", file=sys.stderr)
                failures += 1
            else:
                print(f"OK invalid example rejected: {ex.name}")

    if failures > 0:
        print(f"\nContract validation failed with {failures} error(s).", file=sys.stderr)
        return 1

    print("\nAll schemas compiled and all contract examples validated.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
