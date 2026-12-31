/**
 * Control 6: checks the audit log. Reads only; never changes the file.
 *
 *   npm run audit:verify                       checks logs/audit.jsonl
 *   npm run audit:verify <file>                checks another file
 *   npm run audit:verify <file> <noted hash>   also proves that hash is still there
 */
import fs from 'fs';
import { AUDIT_LOG_FILE, verifyAuditLog } from './audit.ts';

const [file = AUDIT_LOG_FILE, notedHash] = process.argv.slice(2);

if (!fs.existsSync(file)) {
  console.error(`FAILED: no log found at ${file}`);
  process.exitCode = 1;
} else {
  const result = verifyAuditLog(fs.readFileSync(file, 'utf8'), notedHash);
  if (result.ok) {
    console.log(`OK: ${result.entries} entries, chain intact.`);
    console.log(`Latest hash: ${result.lastHash}`);
  } else {
    console.error(`FAILED at line ${result.line}: ${result.problem}.`);
    process.exitCode = 1;
  }
}
