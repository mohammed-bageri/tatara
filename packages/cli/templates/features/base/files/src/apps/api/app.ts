import { createHttpApp } from "#apps/http";

export const app = createHttpApp("api", { title: "__APP_NAME__ API" });

export default app;
