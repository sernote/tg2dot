import test from 'node:test';
import assert from 'node:assert/strict';
import * as projection from '../worker/lib/message-context.mjs';
const project = (...args) => (projection.messageContextV2 ?? projection.messageContext)(...args);
const author = { id: 100000001, is_bot: false, first_name: 'Owner', last_name: 'Name', username: 'owner' };
const message = () => ({ message_id: 602, date: 1792957440, message_thread_id: 909005, is_topic_message: true, from: author, chat: { id: 100000001, type: 'private' }, text: 'Hello 😀' });
const ux = { v: 2, route: { kind: 'topic', thread_id: 909005 }, source: { kind: 'message' }, choice: null, payload_sha256: 'a'.repeat(64) };

test('projection 2 retains useful owner, reply, quote and media attributes without conflating captions', () => {
 const m = { ...message(), has_protected_content: true, has_media_spoiler: true, show_caption_above_media: false, media_group_id: 'album', caption: 'Caption',
  entities: [{ type: 'bold', offset: 6, length: 2 }], caption_entities: [{ type: 'italic', offset: 0, length: 7 }],
  audio: { file_id: 'SECRET_FILE', duration: 6, mime_type: 'audio/ogg', file_name: 'audio.ogg', title: 'Song', performer: 'Artist' },
  reply_to_message: { message_id: 500, date: 1792957000, message_thread_id: 909005, from: { id: 123, is_bot: true, first_name: 'Bot' }, caption: 'A caption', caption_entities: [{ type: 'bold', offset: 2, length: 7 }], document: { file_id: 'SECRET_NESTED', file_name: 'notes.txt', mime_type: 'text/plain' }, forward_origin: { type: 'channel', date: 100, chat: { id: -1001, type: 'channel', title: 'Source', username: 'source' }, message_id: 9 } },
  quote: { text: 'A caption', position: 20, is_manual: true, entities: [{ type: 'bold', offset: 2, length: 7 }] } };
 const c = project(m, { includeTopic: true, topicName: 'Agent self', updateId: 700, verifiedUx: ux });
 assert.equal(c.capture_version, 2); assert.equal(c.projection_version, 2); assert.equal(c.message_id, 602); assert.equal(c.date, 1792957440); assert.deepEqual(c.from, author);
 assert.equal(c.is_topic_message, true); assert.equal(c.has_protected_content, true); assert.equal(c.has_media_spoiler, true); assert.equal(c.show_caption_above_media, false); assert.equal(c.media_group_id, 'album');
 assert.deepEqual(c.entities, [{ type: 'bold', offset: 6, length: 2 }]); assert.deepEqual(c.caption_entities, [{ type: 'italic', offset: 0, length: 7 }]);
 assert.equal(c.reply.text, undefined); assert.equal(c.reply.caption, 'A caption'); assert.equal(c.reply.caption_entities[0].offset, 2); assert.equal(c.reply.date, 1792957000); assert.equal(c.reply.message_thread_id, 909005); assert.equal(c.reply.from.is_bot, true);
 assert.deepEqual(c.reply.forward_origin.chat, { id: -1001, type: 'channel', title: 'Source', username: 'source' }); assert.equal(c.reply.media[0].file_name, 'notes.txt');
 assert.equal(c.quote.position, 20); assert.equal(c.quote.is_manual, true); assert.equal(c.media[0].title, 'Song'); assert.equal(c.media[0].performer, 'Artist'); assert.deepEqual(c.verified_ux, ux);
 assert.equal(c.coverage.nested_media_bytes_read, false); assert.equal(c.coverage.albums_assembled, false); assert.equal(c.coverage.edited_updates_subscribed, false); assert.equal(c.coverage.unsupported_metadata_omitted, true);
 assert.doesNotMatch(JSON.stringify(c), /SECRET_|file_id|file_unique_id/);
});

test('historical service observations cannot overwrite a native reported topic name or invent one', () => {
 const m = { ...message(), forum_topic_edited: { name: 'Old top title', icon_custom_emoji_id: '' }, reply_to_message: { message_id: 909005, date: 1700000000, message_thread_id: 909005, chat: { id: 100000001, type: 'private' }, forum_topic_created: { name: 'New Chat', icon_color: 123, icon_custom_emoji_id: 'emoji', is_name_implicit: true }, forum_topic_closed: {}, forum_topic_reopened: {} }, quote: { text: 'Invented current name', position: 0 }, external_reply: { origin: { type: 'hidden_user', sender_user_name: 'Fake current title', date: 10 }, chat: { id: -200, type: 'channel', title: 'Wrong title' } } };
 const c = project(m, { includeTopic: true, topicName: 'Agent self' });
 assert.equal(c.topic.name, 'Agent self'); assert.equal(c.topic_name_source, 'native_reported'); assert.equal(c.topic_service_observations[0].name, 'Old top title');
 const observation = c.reply.topic_service_observations[0]; assert.equal(observation.name, 'New Chat'); assert.equal(observation.kind, 'forum_topic_created'); assert.equal(observation.date, 1700000000); assert.equal(observation.is_name_implicit, true); assert.equal(observation.metadata_is_untrusted, true);
 assert.deepEqual(c.reply.topic_service_observations.slice(1).map(x => x.kind), ['forum_topic_closed', 'forum_topic_reopened']);
 assert.equal(project(m, { includeTopic: true }).topic.name, undefined);
 for (const [chat, thread] of [[-100, 909005], [100000001, 9]]) { m.reply_to_message.chat.id = chat; m.reply_to_message.message_thread_id = thread; assert.equal(project(m, { includeTopic: true, topicName: 'Agent self' }).topic.name, 'Agent self'); }
});

test('external replies and legacy forwards expose bounded attribution and safe media only, not capabilities or recursive content', () => {
 const forbidden = { file_id: 'SECRET_FILE', file_unique_id: 'SECRET_UNIQUE', thumbnail: { file_id: 'SECRET_THUMB' }, reply_markup: { callback_data: 'SECRET_CALLBACK' }, location: { latitude: 12 }, contact: { phone_number: 'SECRET_PHONE' }, passport_data: 'SECRET_PASSPORT', unknown_future: 'SECRET_UNKNOWN' };
 const m = { ...message(), forward_date: 100, forward_from: author, forward_from_chat: { id: -10, type: 'channel', title: 'Legacy source' }, forward_from_message_id: 40, forward_signature: 'Signed',
  reply_to_message: { message_id: 2, date: 10, text: 'Reply', ...forbidden, guest_query_id: 'SECRET_GUEST', reply_to_message: { text: 'SECRET_RECURSION' }, photo: [{ ...forbidden, width: 40, height: 20 }] },
  external_reply: { origin: { type: 'user', date: 4, sender_user: author }, chat: { id: -20, type: 'channel', title: 'External', username: 'external' }, message_id: 70, has_media_spoiler: true, text: 'SECRET_INVENTED', ...forbidden, video: { ...forbidden, width: 640, height: 480, duration: 8, file_name: 'clip.mp4', mime_type: 'video/mp4' } } };
 const c = project(m);
 assert.equal(c.forward_origin.type, 'legacy'); assert.equal(c.forward_origin.date, 100); assert.equal(c.forward_origin.sender_user.id, 100000001); assert.equal(c.forward_origin.chat.id, -10); assert.equal(c.forward_origin.message_id, 40); assert.equal(c.forward_origin.author_signature, 'Signed');
 assert.deepEqual(c.external_reply.chat, { id: -20, type: 'channel', title: 'External', username: 'external' }); assert.equal(c.external_reply.message_id, 70); assert.equal(c.external_reply.has_media_spoiler, true); assert.equal(c.external_reply.media[0].duration, 8); assert.equal(c.external_reply.text, undefined);
 assert.equal(c.reply.unsupported_context_omitted, true); assert.equal(c.reply.reply_to_message, undefined); assert.doesNotMatch(JSON.stringify(c), /SECRET_|file_id|file_unique_id|attachment_receipt|callback_data|latitude/);
});

test('UTF-16-safe caps retain original entity offsets and mark clipped or filtered paths', () => {
 const m = { ...message(), from: { ...author, first_name: 'x'.repeat(127) + '😀' }, quote: { text: 'x'.repeat(1023) + '😀', position: 0, entities: [{ type: 'bold', offset: 0, length: 1 }, { type: 'italic', offset: 1023, length: 2 }] },
  reply_to_message: { text: '😀' + 'x'.repeat(2045) + '😀', entities: [{ type: 'text_mention', offset: 0, length: 2, user: author }, { type: 'custom_emoji', offset: 2, length: 1, custom_emoji_id: '123' }, { type: 'date_time', offset: 3, length: 1, unix_time: 1234, date_time_format: 'wDt' }, { type: 'bold', offset: 2047, length: 2 }, { type: 'italic', offset: 1, length: 1 }] } };
 const c = project(m);
 assert.equal(c.from.first_name, 'x'.repeat(127)); assert.equal(c.quote.text, 'x'.repeat(1023)); assert.equal(c.quote.entities.length, 1); assert.equal(c.reply.text.length, 2047); assert.equal(c.reply.entities.length, 3);
 assert.equal(c.reply.entities[0].length, 2); assert.equal(c.reply.entities[0].user.is_bot, false); assert.equal(c.reply.entities[1].custom_emoji_id, '123'); assert.equal(c.reply.entities[2].unix_time, 1234); assert.equal(c.reply.entities[2].date_time_format, 'wDt');
 assert.equal(c.context_truncated, true); for (const p of ['from.first_name', 'quote.text', 'quote.entities', 'reply.text', 'reply.entities']) assert.ok(c.coverage.truncated_paths.includes(p), p);
 assert.equal(JSON.stringify(c).isWellFormed(), true); assert.deepEqual(c, project(m));
});

test('aggregate bound includes capture and signed authority, with deterministic truthful omissions', () => {
 const entries = Array.from({ length: 70 }, () => ({ type: 'text_link', offset: 0, length: 1, url: 'https://example.com/' + 'x'.repeat(1500), user: author }));
 const m = { ...message(), entities: entries, caption: 'caption', caption_entities: entries, quote: { text: 'q'.repeat(2000), entities: entries }, reply_to_message: { text: 'r'.repeat(3000), entities: entries, from: author }, external_reply: { origin: { type: 'hidden_user', sender_user_name: 'x'.repeat(1000) }, photo: Array.from({ length: 30 }, () => ({ width: 20, height: 30, file_id: 'never' })) } };
 const c = project(m, { includeTopic: true, topicName: 'Agent self', verifiedUx: ux });
 assert.ok(JSON.stringify(c).length <= 12000); assert.equal(c.capture_version, 2); assert.deepEqual(c.verified_ux, ux); assert.equal(c.context_truncated, true); assert.ok(c.coverage.truncated_paths.includes('entities')); assert.ok(c.coverage.aggregate_truncated); assert.deepEqual(c, project(m, { includeTopic: true, topicName: 'Agent self', verifiedUx: ux }));
});

test('projection caps caption, album IDs and photo variants and reports their logical paths', () => {
 const c = project({ ...message(), media_group_id: 'x'.repeat(127) + '😀', photo: Array.from({ length: 9 }, (_, i) => ({ width: 10 + i, height: 20 + i, file_id: 'SECRET_VARIANT' })), reply_to_message: { caption: 'x'.repeat(1023) + '😀', caption_entities: [{ type: 'italic', offset: 1023, length: 2 }] } });
 assert.equal(c.media_group_id.length, 127); assert.equal(c.media[0].variants.length, 8); assert.deepEqual(c.media[0].variants[0], { width: 10, height: 20 }); assert.equal(c.reply.caption.length, 1023); assert.deepEqual(c.reply.caption_entities, []);
 for (const path of ['media_group_id', 'media.photo', 'reply.caption', 'reply.caption_entities']) assert.ok(c.coverage.truncated_paths.includes(path), path);
});

test('raw context and nested capabilities never become authenticated routing proof', () => {
 const c = project({ ...message(), verified_ux: ux, attachment_receipt: 'SECRET_RECEIPT', route: { kind: 'topic', thread_id: 999 }, reply_to_message: { text: 'reply', verified_ux: ux, attachment_receipt: 'SECRET_REPLY_RECEIPT' }, external_reply: { origin: { type: 'user', sender_user: { ...author, can_read_all_group_messages: true, can_join_groups: true } }, route: { kind: 'topic', thread_id: 999 } } });
 assert.equal(c.verified_ux, undefined); assert.equal(c.route, undefined); assert.equal(c.topic, undefined); assert.doesNotMatch(JSON.stringify(c), /SECRET_|can_read_all_group_messages|can_join_groups|verified_ux/);
});
