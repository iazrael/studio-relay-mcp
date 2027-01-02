import {createWorkbench as realWorkbench} from '../server/workbench.mjs';
import {offlineMcp} from './mcp-fixture.mjs';
// Unit, browser and acceptance tests never default to an actual local provider,
// even on a developer machine with a listening MCP service.
export const createWorkbench=(options={})=>realWorkbench({mcp:offlineMcp,singleRootFixture:true,previewCacheDir:null,...options});
