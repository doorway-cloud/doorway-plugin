// cli-plugin/plugin/lib/tool-names.mjs
// The names of the MCP tools this plugin's server registers, in the order tools/list returns them. The server's
// tool list (tools.mjs) is built on these names and checks them when it loads; the guard hook reads them to skip
// only this build's own tools. No imports, so the hook loads it in no time and nothing in it can fail.
export const TOOL_NAMES = Object.freeze(['doorway_login', 'doorway_inspect', 'doorway_create_app', 'doorway_status', 'doorway_keys', 'doorway_sync', 'doorway_run']);
