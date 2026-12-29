import { defineMcpTool } from "@tatara/mcp";
import { greet } from "#modules/example/services/greeting.service";
import {
	greetingQuerySchema,
	greetingSchema,
} from "#modules/example/validators/greeting.validators";

export const tool = defineMcpTool({
	name: "say_hello",
	title: "Say hello",
	description: "Greets someone by name. Use it to check that the connection works.",
	input: greetingQuerySchema,
	output: greetingSchema,
	permission: null,
	effect: "read",
	execute: ({ input }) => greet(input.name),
});
