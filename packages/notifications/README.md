# @tatara/notifications

Part of [tatara](https://github.com/mohammed-bageri/tatara).

`notify({ orgId, to, notification, data })` stores an in-app notification and sends it by email,
SMS and push, through two jobs (`notifications.fanout`, then one `notifications.deliver` per user).
Recipients are a user, a list, or everyone in the org with a role or permission. Each channel goes
out once per recipient however often a job retries.

## Text or keys

`inApp` returns rendered text (`{ title, body }`, in the recipient's language at delivery) or keys
(`{ titleKey, bodyKey, params }`) stored as they are and translated when the inbox is read, in the
reader's language: `localizeNotification(row, language, translate)`. With `@tatara/i18n`,
`translate` is `(language, key, params, fallback) => t(language, key, fallback, params)`. Give
both and the text is the fallback for a missing translation. Keys need the `title_key`,
`body_key` and `params` columns; tables without them keep taking text notifications.

## Delivery modes

Per channel, in `createNotifier({ delivery: { email: "at-least-once" } })`:

- `at-most-once` (the default): the channel is taken before it's sent. Two deliveries of a job
  never both send it, but a crash between taking and sending loses that send.
- `at-least-once`: the channel is recorded pending, sent, then marked sent. A crash in between
  leaves it pending and the job's next delivery sends it again (a jobs driver that redelivers a
  job whose worker died, e.g. Postgres after `visibilityMs`; the inline driver can't). A slow worker and a redelivery can both send, so every sender gets
  `{ idempotencyKey }` (`<notification id>:<channel>:<user id>`, the same on every retry) to hand to
  a provider that dedupes on it. Needs the `delivered_*` columns (`claimPending`/`markSent` in the
  store).

## Senders

`twilioSms`, `fcmPush` (FCM HTTP v1 with a service account; `PushContent` takes `title`, `body`,
`data`, `imageUrl` and a web-push `link`; unregistered tokens come back to forget) and console
fallbacks. For email, a `@tatara/email` mailer is the `email` sender: `email: mailer`.

## Categories and preferences

`defineNotificationCategory({ name, description, channels, urgency?, required?, digest? })` groups
notifications users switch on and off per channel; a notification names it with `category` (the
notifications registry makes it known) and may set `urgency` (or a function of its data).
`createNotificationPreferences({ notifications, store, defaults? })`, passed to `createNotifier`
as `preferences`, decides after `allow` for each user and channel: off when the category's channel
is; in-app and `urgent` at once; non-urgent email into the user's `hourly`/`daily` digest; other
non-urgent channels held until their quiet hours (in their timezone) end. Held channels wait in
the store; `release()` from a schedule sends them, and the `notifications.digest` job sends each
user's digest as one email. Stores: `memoryNotificationPreferenceStore`,
`drizzleNotificationPreferenceStore` (`/drizzle`), `prismaNotificationPreferenceStore` (`/prisma`).

## Routes

`notificationRoutes({ store, preferences?, translate?, readerLanguage?, use? })` from
`@tatara/notifications/routes`: the inbox (`GET /`, `/unread-count`, `POST /read`), push devices
(`POST|DELETE /push-tokens`) and, with `preferences`, `GET|PATCH /preferences`.
