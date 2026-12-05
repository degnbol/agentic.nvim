#!/usr/bin/env node
// Writes schema.json, the JSON Schema of a plan file, next to this script.
import { writeFileSync } from "node:fs";
import { Plan } from "./schema.ts";

/** Returns the text of the JSON Schema of a plan file. */
export function jsonSchema(): string {
  return `${JSON.stringify({ $schema: "http://json-schema.org/draft-07/schema#", title: "Plan", ...Plan }, null, 2)}\n`;
}

if (import.meta.main) writeFileSync(new URL("schema.json", import.meta.url), jsonSchema());
