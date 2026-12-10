// Plain shared values only; plugin.ts runs in the Worker and never imports index.ts.
export const PLUGIN_ID = "email-inbox";
export const PLUGIN_VERSION = "0.1.1";
export const ADMIN_PAGES = [{ path: "/inbox", label: "Email inbox", icon: "mail" }] as const;
export const LIST_ROUTE = "list";
export const GET_ROUTE = "get";
export const MARK_ROUTE = "mark";
export const STATS_ROUTE = "stats";
export const ATTACHMENT_ROUTE = "attachment";
export const DELETE_ROUTE = "delete";
export const MCP_LIST_TOOL_NAME = "list";
export const MCP_GET_TOOL_NAME = "get";
export const MCP_MARK_TOOL_NAME = "mark";
export const MCP_STATS_TOOL_NAME = "stats";
export const MCP_ATTACHMENT_TOOL_NAME = "attachment";
export const MCP_DELETE_TOOL_NAME = "delete";
