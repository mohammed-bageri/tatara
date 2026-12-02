import { defineAuditActions } from "@tatara/audit";

/** The example module's audit actions; `tatara sync` merges every module's into the catalog. */
export default defineAuditActions({
	"example.greeting_sent": { label: "Greeting sent", description: "Someone sent a greeting" },
});
