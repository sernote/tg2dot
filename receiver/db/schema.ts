import { sqliteTable, integer, text, uniqueIndex, primaryKey } from 'drizzle-orm/sqlite-core';
export const receiverOwner = sqliteTable('receiver_owner', {
  singleton: integer('singleton').primaryKey(), userId: text('user_id').notNull(),
  boundAt: integer('bound_at').notNull(), bootstrapSealed: integer('bootstrap_sealed').notNull(),
});
export const telegramUpdates = sqliteTable('telegram_updates', {
  updateId: integer('update_id').primaryKey(), botId: integer('bot_id').notNull(),
  chatId: integer('chat_id').notNull(), senderId: integer('sender_id').notNull(),
  messageId: integer('message_id').notNull(), messageDate: integer('message_date').notNull(),
  callbackAttemptStartedAtMs: integer('callback_attempt_started_at_ms'),
  callbackResponseAtMs: integer('callback_response_at_ms'),
  firstCallbackAcceptedAtMs: integer('first_callback_accepted_at_ms'),
  receivedAt: integer('received_at').notNull(), kind: text('kind').notNull(),
  text: text('text').notNull(), state: text('state').notNull(),
  contextJson: text('context_json').notNull().default('{}'),
  attachmentsJson: text('attachments_json').notNull().default('[]'),
  userId: text('user_id'), subscriptionId: text('subscription_id'), eventId: text('event_id'), envelope: text('envelope'),
  attempts: integer('attempts').notNull().default(0), nextAttemptAt: integer('next_attempt_at'), resultCode: text('result_code'), httpStatus: integer('http_status'),
}, table => [uniqueIndex('telegram_update_event_id').on(table.eventId)]);
export const receiverControl = sqliteTable('receiver_control', {
  singleton: integer('singleton').primaryKey(), userId: text('user_id').notNull(), acceptAfter: integer('accept_after').notNull(), armedAt: integer('armed_at').notNull(),
});
export const receiverSubscription = sqliteTable('receiver_subscription', {
  singleton: integer('singleton').primaryKey(), userId: text('user_id').notNull(), id: text('id').notNull(),
  url: text('url'), secret: text('secret'), previousSecret: text('previous_secret'), previousUntil: integer('previous_until'),
  state: text('state').notNull(), verificationWindowStartedAt: integer('verification_window_started_at').notNull(),
  expiresAt: integer('expires_at').notNull(), verifiedAt: integer('verified_at'), verificationAttempts: integer('verification_attempts').notNull(),
});
export const receiverLease = sqliteTable('receiver_lease', {
  singleton: integer('singleton').primaryKey(), holder: text('holder').notNull(), expiresAt: integer('expires_at').notNull(),
});

// Independent event identity and verified signing lifecycle at the pinned message URL.
// Closed rows retain their binding so accepted choices remain readable, never adopted.
export const receiverChoiceSubscription = sqliteTable('receiver_choice_subscription', {
  id: text('id').primaryKey(), userId: text('user_id').notNull(),
  messageSubscriptionId: text('message_subscription_id').notNull(), url: text('url').notNull(),
  secret: text('secret'), previousSecret: text('previous_secret'), previousUntil: integer('previous_until'),
  state: text('state').notNull(), verificationWindowStartedAt: integer('verification_window_started_at').notNull(),
  expiresAt: integer('expires_at').notNull(), verifiedAt: integer('verified_at'), verificationAttempts: integer('verification_attempts').notNull(),
});

// Additive UX provenance does not rewrite v1 updates, receipts or subscriptions.
export const telegramUxEventMetadata = sqliteTable('telegram_ux_event_metadata', {
  updateId: integer('update_id').primaryKey(), routeJson: text('route_json').notNull(),
  sourceJson: text('source_json').notNull(), choiceJson: text('choice_json'),
});
export const telegramUxEventRegistrations = sqliteTable('telegram_ux_event_registrations', {
  subscriptionId: text('subscription_id').notNull(), eventName: text('event_name').notNull(),
  state: text('state').notNull().default('disabled'), version: integer('version').notNull().default(2),
}, table => [primaryKey({ columns: [table.subscriptionId, table.eventName] })]);

export const telegramRelayProvenance=sqliteTable('telegram_relay_provenance',{userId:text('user_id').notNull(),relayVersion:integer('relay_version').notNull(),updateId:integer('update_id').notNull(),payloadSha256:text('payload_sha256').notNull(),terminalReason:text('terminal_reason'),createdAt:integer('created_at').notNull()},t=>[primaryKey({columns:[t.userId,t.relayVersion,t.updateId,t.payloadSha256]})]);
