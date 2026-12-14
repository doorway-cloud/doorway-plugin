// cli-plugin/plugin/lib/tools.mjs
// The plugin's MCP tools, as before: they are now a file each in tools/ (index.mjs builds them), and this file keeps
// the names the server, the CLI and the tests import from here.

import { BRAND } from './constants.mjs';
import { TOOLS } from './tools/index.mjs';
export { TOOLS };
export { costOf, doorwayTools, loginFailed } from './tools/index.mjs';

// Present the product name in the install dialog and tools/list. Keep protocol names,
// tool schemas, commands and dynamic tool replies untouched.
export const brandText = text => text.replace(/(?<![\w/\\-])Doorway\b(?![-/\\])/g, BRAND);
export const TOOL_METADATA = TOOLS.map(t => ({ ...t, title: brandText(t.title), description: brandText(t.description) }));
