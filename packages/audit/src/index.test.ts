import { expect, it } from "vitest";
import * as api from "./index.ts";

it("loads without side effects", () => {
	expect(api).toBeTypeOf("object");
});
