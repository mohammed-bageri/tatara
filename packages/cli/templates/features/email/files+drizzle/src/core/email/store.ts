import { drizzleEmailQueueStore, drizzleSuppressionStore } from "@tatara/email/drizzle";
import { db } from "#core/db/client";
import * as tables from "#core/email/db/email.schema";

export const emailStore = drizzleEmailQueueStore(db, tables);
export const suppressionStore = drizzleSuppressionStore(db, tables);
