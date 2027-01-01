// Compatibility CLI.
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {main} from '../packages/mcp/tools/production.mjs';
export * from '../packages/mcp/tools/production.mjs';
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) await main();
