import { defineAuditActions } from "@tatara/audit";

export default defineAuditActions({
	"mcp.tool_called": {
		label: "AI tool used",
		description: "An AI product changed something for a person",
	},
	"mcp.disconnected": {
		label: "AI product disconnected",
		description: "Someone ended an AI product's access",
	},
});
