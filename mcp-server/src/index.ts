#!/usr/bin/env node
import { config as loadEnv } from "dotenv";
import { fileURLToPath } from "node:url";
import nodePath from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerStatsTools } from "./tools/stats.js";
import { registerWorkoutTools } from "./tools/workouts.js";
import { registerIncidentTools } from "./tools/incidents.js";
import { registerHealthLogTools } from "./tools/health-logs.js";
import { registerExerciseTools } from "./tools/exercises.js";
import { registerWorkoutProgramTools } from "./tools/workout-programs.js";
import { registerLabTools } from "./tools/labs.js";
import { registerFitnessGoalTools } from "./tools/fitness-goals.js";
import { loadConfig } from "./config.js";
import { configureApiClient } from "./apiClient.js";

// Load mcp-server/.env regardless of the process's cwd (Claude Code spawns
// this from the repo root via .mcp.json). `quiet`: dotenv 17 otherwise logs to
// stdout, which carries the MCP protocol. Diagnostics go to stderr only.
const __dirname = nodePath.dirname(fileURLToPath(import.meta.url));
loadEnv({ path: nodePath.resolve(__dirname, "../.env"), quiet: true });

const config = loadConfig();
configureApiClient(config);
if (!config.apiKey) {
  console.error(
    `health-dashboard MCP: CLANG_AUTH_API_KEY is not set; tool calls will fail until it is. ` +
      `Create a key at ${config.authBaseUrl}/keys?app=health.`
  );
}

const server = new McpServer({
  name: "health-dashboard",
  version: "0.1.0",
});

registerStatsTools(server);
registerWorkoutTools(server);
registerIncidentTools(server);
registerHealthLogTools(server);
registerExerciseTools(server);
registerWorkoutProgramTools(server);
registerLabTools(server);
registerFitnessGoalTools(server);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error) => {
  console.error("Fatal error starting health-dashboard MCP server:", error);
  process.exit(1);
});
