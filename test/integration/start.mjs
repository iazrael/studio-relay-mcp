// Exercise the old opt-in combined launcher, not the pure MCP package entry point.
import {serve} from '../../src/server.mjs';
import {config} from '../../packages/mcp/test/fixture.mjs';
import {launchDouble} from '../../packages/mcp/test/double.mjs';
serve(process.env.STUDIO_HOME,config,launchDouble);
