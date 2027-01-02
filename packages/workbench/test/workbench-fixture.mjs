import {fileURLToPath} from 'node:url';
import {createWorkbench as realWorkbench} from '../backend/workbench.mjs';
import {offlineMcp} from './mcp-fixture.mjs';
// Unit, browser and acceptance tests never default to an actual local provider,
// even on a developer machine with a listening MCP service.
// The legacy snapshot is for characterization only. New SPA tests must use
// realWorkbench (production dist), or explicitly set legacyFixtureStatic:false.
export const legacyWebDir=fileURLToPath(new URL("./fixtures/legacy-web",import.meta.url));
export const createWorkbench=(options={})=>realWorkbench({mcp:offlineMcp,singleRootFixture:true,previewCacheDir:null,legacyFixtureStatic:true,staticDir:legacyWebDir,...options});

export const createRegisteredWorkbench=(options={})=>createWorkbench({singleRootFixture:false,...options});
