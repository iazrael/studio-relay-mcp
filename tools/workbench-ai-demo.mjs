// Compatibility CLI.
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {main} from '../packages/workbench/server/workbench-ai-demo.mjs';
export * from '../packages/workbench/server/workbench-ai-demo.mjs';
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) await main();
