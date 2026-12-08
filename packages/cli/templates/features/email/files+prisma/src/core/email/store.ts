import { prismaEmailQueueStore, prismaSuppressionStore } from "@tatara/email/prisma";
import { db } from "#core/db/client";

export const emailStore = prismaEmailQueueStore(db);
export const suppressionStore = prismaSuppressionStore(db);
