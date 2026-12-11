// cli-plugin/plugin/lib/tools.mjs
// The plugin's MCP tools, as before: they are now a file each in tools/ (index.mjs builds them), and this file keeps
// the names the server, the CLI and the tests import from here.

export { TOOLS, costOf, doorwayTools, loginFailed } from './tools/index.mjs';
