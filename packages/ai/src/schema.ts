/** Schema plumbing: validation and JSON Schema from zod 4 (or any Standard Schema), no zod import. */

interface StandardResult<T> {
	value?: T;
	issues?: readonly { message: string }[];
}

/** The parts of Standard Schema (and its JSON Schema extension) used here; zod 4 has both. */
export interface StandardSchemaLike<T = unknown> {
	readonly "~standard": {
		validate(value: unknown): StandardResult<T> | Promise<StandardResult<T>>;
		jsonSchema?: {
			output(options: { target: string }): Record<string, unknown>;
		};
	};
}

/** zod schemas fit; so does anything with `parse`, or a Standard Schema. */
export type AISchema<T> = { parse(value: unknown): T } | StandardSchemaLike<T>;

function hasStandard(schema: unknown): schema is StandardSchemaLike {
	return typeof schema === "object" && schema !== null && "~standard" in schema;
}

/** Validates with `parse` when there is one, else `~standard.validate`; throws on failure. */
export async function validate<T>(schema: AISchema<T>, value: unknown): Promise<T> {
	if ("parse" in schema && typeof schema.parse === "function") return schema.parse(value);
	const result = await (schema as StandardSchemaLike<T>)["~standard"].validate(value);
	if (result.issues) throw new Error(result.issues.map((i) => i.message).join("; "));
	return result.value as T;
}

/** The schema's JSON Schema, or undefined when it has none or cannot be represented. */
export function toJsonSchema(schema: unknown): Record<string, unknown> | undefined {
	if (!hasStandard(schema)) return undefined;
	try {
		const json = schema["~standard"].jsonSchema?.output({ target: "draft-07" });
		if (!json) return undefined;
		const { $schema: _, ...rest } = json;
		return rest;
	} catch {
		// transforms and the like have no JSON Schema
		return undefined;
	}
}

const isObject = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);

/** OpenAI strict mode: every object closed and every property required. */
export function isStrictCompatible(schema: unknown): boolean {
	if (Array.isArray(schema)) return schema.every(isStrictCompatible);
	if (!isObject(schema)) return true;
	if (schema.type === "object" || "properties" in schema) {
		const props = isObject(schema.properties) ? Object.keys(schema.properties) : [];
		const required = Array.isArray(schema.required) ? schema.required : [];
		if (schema.additionalProperties !== false) return false;
		if (props.some((p) => !required.includes(p))) return false;
	}
	return Object.values(schema).every(isStrictCompatible);
}

// the keywords Gemini's responseJsonSchema documents; it rejects the rest
const GEMINI_KEYS = new Set([
	"$id",
	"$defs",
	"$ref",
	"$anchor",
	"type",
	"format",
	"title",
	"description",
	"enum",
	"items",
	"prefixItems",
	"minItems",
	"maxItems",
	"minimum",
	"maximum",
	"anyOf",
	"oneOf",
	"properties",
	"additionalProperties",
	"required",
	"propertyOrdering",
]);
// maps of names to schemas, whose keys are names, not keywords
const SCHEMA_MAPS = new Set(["properties", "$defs"]);

/** The schema cut down to the keywords Gemini accepts. */
export function geminiSchema(schema: unknown): unknown {
	if (Array.isArray(schema)) return schema.map(geminiSchema);
	if (!isObject(schema)) return schema;
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(schema)) {
		if (!GEMINI_KEYS.has(key)) continue;
		if (SCHEMA_MAPS.has(key) && isObject(value)) {
			out[key] = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, geminiSchema(v)]));
		} else if (key === "enum" || key === "required" || key === "propertyOrdering") {
			out[key] = value;
		} else {
			out[key] = geminiSchema(value);
		}
	}
	return out;
}
