import type { DigestConsumer } from "@tatara/notifications";
import { consumers } from "#modules/notifications/services/notifier";

/** Sends one user the emails held for their digest, as one. */
const digest: DigestConsumer = consumers[2];
export default digest;
