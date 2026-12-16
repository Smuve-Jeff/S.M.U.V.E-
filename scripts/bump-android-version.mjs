#!/usr/bin/env node
/**
 * Bump the Android versionCode and optionally set versionName.
 *
 * Usage:
 *   node scripts/bump-android-version.mjs [--dry-run] [newVersionName]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const newName = args.find((arg) => !arg.startsWith("--"));
const file = resolve(process.cwd(), "android/version.properties");

let source;
try {
  source = readFileSync(file, "utf8");
} catch {
  console.error(`Missing ${file}`);
  process.exit(1);
}

const codeMatch = source.match(/^VERSION_CODE=(\d+)\s*$/m);
if (!codeMatch) {
  console.error("VERSION_CODE is missing from android/version.properties");
  process.exit(1);
}
const nameMatch = source.match(/^VERSION_NAME=(.+?)\s*$/m);
const currentCode = Number(codeMatch[1]);
const currentName = nameMatch ? nameMatch[1].trim() : "1.0";
const nextCode = currentCode + 1;
const nextName = newName ?? currentName;

if (newName !== undefined && !/^\d+(\.\d+){0,3}$/.test(newName)) {
  console.error(`Invalid version name "${newName}". Use digits and dots, e.g. 1.2.0`);
  process.exit(1);
}

const next = source
  .replace(/^VERSION_CODE=\d+\s*$/m, `VERSION_CODE=${nextCode}`)
  .replace(/^VERSION_NAME=.*$/m, `VERSION_NAME=${nextName}`);

if (dryRun) {
  console.log(`Dry run: versionCode ${currentCode} -> ${nextCode}, versionName ${currentName} -> ${nextName}`);
  process.exit(0);
}

writeFileSync(file, next, "utf8");
console.log(`Android version bumped: versionCode ${currentCode} -> ${nextCode}, versionName ${currentName} -> ${nextName}`);
