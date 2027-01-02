import {fileURLToPath} from 'node:url';
import {createWorkbench as realWorkbench} from '../backend/workbench.mjs';
import {offlineMcp} from './mcp-fixture.mjs';
// Unit, browser and acceptance tests never default to an actual local provider,
// even on a developer machine with a listening MCP service.
export const createWorkbench=(options={})=>realWorkbench({mcp:offlineMcp,singleRootFixture:true,previewCacheDir:null,legacyFixtureStatic:true,staticDir:fileURLToPath(new URL("../web",import.meta.url)),...options});
