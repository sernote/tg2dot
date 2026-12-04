const text = (value, max) => typeof value === 'string' ? value.slice(0, max) : undefined;
const positive = n => Number.isSafeInteger(n) && n > 0;
function person(value) {
  if (!value || typeof value !== 'object') return undefined;
  return { ...(positive(value.id) ? { id: value.id } : {}), ...(text(value.first_name, 128) ? { first_name: text(value.first_name, 128) } : {}), ...(text(value.last_name, 128) ? { last_name: text(value.last_name, 128) } : {}), ...(text(value.username, 64) ? { username: text(value.username, 64) } : {}) };
}
function origin(value) {
  if (!value || !['user', 'hidden_user', 'chat', 'channel'].includes(value.type)) return undefined;
  const result = { type: value.type };
  if (positive(value.date)) result.date = value.date;
  if (value.type === 'user') result.sender_user = person(value.sender_user);
  if (value.type === 'hidden_user') result.sender_user_name = text(value.sender_user_name, 256);
  const chat = value.sender_chat ?? value.chat;
  if (chat && typeof chat === 'object') result.chat = { title: text(chat.title, 256), username: text(chat.username, 64) };
  if (positive(value.message_id)) result.message_id = value.message_id;
  if (text(value.author_signature, 256)) result.author_signature = text(value.author_signature, 256);
  return result;
}
function entities(value, source) {
  if (!Array.isArray(value)) return undefined;
  return value.slice(0, 64).filter(e => e && typeof e.type === 'string' && Number.isSafeInteger(e.offset) && e.offset >= 0 && Number.isSafeInteger(e.length) && e.length > 0 && e.offset + e.length <= source.length).map(e => ({ type: e.type.slice(0, 48), offset: e.offset, length: e.length, ...(text(e.url, 1024) ? { url: text(e.url, 1024) } : {}), ...(text(e.language, 64) ? { language: text(e.language, 64) } : {}) }));
}
// Everything copied here is attribution/context, never an identity or permission.
// Telegram entity offsets use UTF-16, the same indexing unit as JavaScript strings.
export function messageContext(message, { includeTopic = false, topicName } = {}) {
  const result = {};
  if (includeTopic && positive(message.message_thread_id)) result.topic = {thread_id:message.message_thread_id, ...(text(topicName ?? message.forum_topic_created?.name ?? message.forum_topic_edited?.name,128)?{name:text(topicName ?? message.forum_topic_created?.name ?? message.forum_topic_edited?.name,128)}:{}), metadata_is_untrusted:true};
  if (typeof message.media_group_id === 'string' && message.media_group_id.length <= 128) result.media_group_id = message.media_group_id;
  const forward = origin(message.forward_origin);
  if (forward) result.forward_origin = forward;
  else if (message.forward_date || message.forward_from || message.forward_from_chat || message.forward_sender_name) result.forward_origin = { type: 'legacy', sender_user_name: text(message.forward_sender_name, 256) };
  const entityList = entities(message.entities ?? message.caption_entities, message.text ?? message.caption ?? '');
  if (entityList?.length) result.entities = entityList;
  const quote = text(message.quote?.text, 1024);
  if (quote) result.quote = { text: quote, entities: entities(message.quote.entities, quote), is_manual: message.quote.is_manual === true };
  const reply = message.reply_to_message;
  if (reply && typeof reply === 'object') result.reply = { ...(positive(reply.message_id) ? { message_id: reply.message_id } : {}), text: text(reply.text ?? reply.caption, 2048), from: person(reply.from), forward_origin: origin(reply.forward_origin) };
  const external = origin(message.external_reply?.origin);
  if (external) result.external_reply_origin = external;
  if (message.via_bot) result.via_bot = person(message.via_bot);
  if (forward || result.forward_origin || quote || reply || external || message.via_bot) result.quoted_content_is_untrusted = true;
  while (JSON.stringify(result).length > 12000) {
    if (result.entities?.length) result.entities.pop();
    else if (result.quote?.entities?.length) result.quote.entities.pop();
    else break;
    result.context_truncated = true;
  }
  return JSON.parse(JSON.stringify(result));
}

// Projection 1 above is frozen: historical rows compare its exact serialized
// output on retry. Projection 2 is an allowlist, not raw Telegram metadata.
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonnegative = value => Number.isSafeInteger(value) && value >= 0;
const referenceId = value => Number.isSafeInteger(value) && value !== 0;
const unsupportedContexts = ['guest_query_id', 'receiver_user', 'ephemeral_message_id', 'direct_messages_topic', 'business_connection_id'];
const highSurrogate = value => value >= 0xd800 && value <= 0xdbff;
const lowSurrogate = value => value >= 0xdc00 && value <= 0xdfff;
const boundary = (value, offset) => !(offset > 0 && highSurrogate(value.charCodeAt(offset - 1)) && lowSurrogate(value.charCodeAt(offset)));

export function messageContextV2(message, { includeTopic = false, topicName, topicBrief, updateId, verifiedUx } = {}) {
  const truncated = new Set();
  const mark = path => truncated.add(path);
  // Caps are UTF-16 units. Stop before a split pair or malformed surrogate;
  // never rebase Telegram entity offsets into code-point indices.
  const string = (value, max, path) => {
    if (typeof value !== 'string') return undefined;
    let end = 0;
    while (end < value.length && end < max) {
      const unit = value.charCodeAt(end);
      if (highSurrogate(unit)) {
        if (end + 1 >= max || !lowSurrogate(value.charCodeAt(end + 1))) break;
        end += 2;
      } else if (lowSurrogate(unit)) break;
      else end++;
    }
    if (end < value.length) mark(path);
    return value.slice(0, end);
  };
  const strings = (out, value, limits, path) => {
    for (const [key, max] of limits) {
      const result = string(value[key], max, (path ? path + '.' : '') + key);
      if (result !== undefined) out[key] = result;
    }
    return out;
  };
  const numbers = (out, value, keys, predicate = nonnegative) => {
    for (const key of keys) if (predicate(value[key])) out[key] = value[key];
    return out;
  };
  const flags = (out, value, keys) => {
    for (const key of keys) if (typeof value[key] === 'boolean') out[key] = value[key];
    return out;
  };
  const personV2 = (value, path) => {
    if (!record(value)) return undefined;
    const out = numbers({}, value, ['id'], positive);
    flags(out, value, ['is_bot']);
    return strings(out, value, [['first_name', 128], ['last_name', 128], ['username', 64]], path);
  };
  const chatV2 = (value, path) => {
    if (!record(value)) return undefined;
    const out = numbers({}, value, ['id'], referenceId);
    if (['private', 'group', 'supergroup', 'channel'].includes(value.type)) out.type = value.type;
    return strings(out, value, [['title', 256], ['username', 64]], path);
  };
  const originV2 = (value, path) => {
    if (!record(value) || !['user', 'hidden_user', 'chat', 'channel', 'legacy'].includes(value.type)) return undefined;
    const out = numbers({ type: value.type }, value, ['date', 'message_id'], positive);
    if (value.type === 'user' || value.type === 'legacy') out.sender_user = personV2(value.sender_user, path + '.sender_user');
    if (value.type === 'hidden_user' || value.type === 'legacy') strings(out, value, [['sender_user_name', 256]], path);
    out.chat = chatV2(value.sender_chat ?? value.chat, path + '.chat');
    return strings(out, value, [['author_signature', 256]], path);
  };
  const forwardV2 = (value, path) => originV2(value.forward_origin, path) ?? (
    ['forward_date', 'forward_from', 'forward_from_chat', 'forward_sender_name'].some(key => Object.hasOwn(value, key))
      ? originV2({ type: 'legacy', date: value.forward_date, sender_user: value.forward_from, chat: value.forward_from_chat, sender_user_name: value.forward_sender_name, message_id: value.forward_from_message_id, author_signature: value.forward_signature }, path) : undefined);
  const entityList = (value, source, path) => {
    if (!Array.isArray(value)) return undefined;
    const out = [];
    if (value.length > 64) mark(path);
    for (const entity of value.slice(0, 64)) {
      if (!record(entity) || typeof source !== 'string' || typeof entity.type !== 'string' || !nonnegative(entity.offset) || !positive(entity.length) || !Number.isSafeInteger(entity.offset + entity.length) || entity.offset + entity.length > source.length || !boundary(source, entity.offset) || !boundary(source, entity.offset + entity.length)) { mark(path); continue; }
      const e = { type: string(entity.type, 48, path + '.type'), offset: entity.offset, length: entity.length };
      if (entity.type === 'text_link') strings(e, entity, [['url', 512]], path);
      if (entity.type === 'pre') strings(e, entity, [['language', 64]], path);
      if (entity.type === 'text_mention') e.user = personV2(entity.user, path + '.user');
      if (entity.type === 'custom_emoji') strings(e, entity, [['custom_emoji_id', 128]], path);
      if (entity.type === 'date_time') {
        numbers(e, entity, ['unix_time']);
        if (typeof entity.date_time_format === 'string' && /^(?:r|w?[dD]?[tT]?)$/.test(entity.date_time_format)) e.date_time_format = entity.date_time_format;
      }
      out.push(e);
    }
    return out;
  };
  const media = (value, path) => {
    const out = [];
    const summary = (file, kind, p) => strings(numbers({ kind }, file, ['width', 'height', 'duration']), file,
      [['file_name', 256], ['mime_type', 128], ...(kind === 'audio' ? [['title', 256], ['performer', 256]] : [])], p);
    if (Array.isArray(value.photo)) {
      if (value.photo.length > 8) mark(path + '.photo');
      out.push({ kind: 'photo', variants: value.photo.slice(0, 8).filter(record).map(file => numbers({}, file, ['width', 'height'])) });
    }
    for (const kind of ['document', 'voice', 'audio', 'video', 'animation', 'video_note', 'sticker']) if (record(value[kind])) out.push(summary(value[kind], kind, path + '.' + kind));
    return out.length ? out : undefined;
  };
  const observations = (value, path) => {
    const out = [];
    for (const kind of ['forum_topic_created', 'forum_topic_edited', 'forum_topic_closed', 'forum_topic_reopened']) {
      if (!record(value[kind])) continue;
      const observation = numbers({ kind, metadata_is_untrusted: true }, value, ['message_id', 'date', 'message_thread_id'], positive);
      observation.chat = chatV2(value.chat, path + '.' + kind + '.chat');
      strings(observation, value[kind], [['name', 128], ['icon_custom_emoji_id', 128]], path + '.' + kind);
      if (nonnegative(value[kind].icon_color) && value[kind].icon_color <= 0xffffff) observation.icon_color = value[kind].icon_color;
      flags(observation, value[kind], ['is_name_implicit']);
      out.push(observation);
    }
    return out.length ? out : undefined;
  };
  const basic = (value, path) => {
    const out = numbers({}, value, ['message_id', 'date', 'message_thread_id'], positive);
    out.from = personV2(value.from, path ? path + '.from' : 'from');
    flags(out, value, ['is_topic_message', 'has_protected_content', 'has_media_spoiler', 'show_caption_above_media']);
    out.forward_origin = forwardV2(value, path ? path + '.forward_origin' : 'forward_origin');
    out.media = media(value, path ? path + '.media' : 'media');
    out.topic_service_observations = observations(value, path ? path + '.topic_service_observations' : 'topic_service_observations');
    if (unsupportedContexts.some(key => Object.hasOwn(value, key))) out.unsupported_context_omitted = true;
    return out;
  };
  const result = { capture_version: 2, projection_version: 2, metadata_is_untrusted: true, ...basic(message, '') };
  if (nonnegative(updateId)) result.update_id = updateId;
  if (includeTopic && positive(message.message_thread_id)) {
    result.topic = { thread_id: message.message_thread_id, metadata_is_untrusted: true };
    // ONLY the authenticated native display can supply this name. Service names
    // are historical observations, including implicit "New Chat" creations.
    const name = string(topicName, 128, 'topic.name');
    const brief = string(topicBrief, 320, 'topic.topic_brief');
    if (brief) result.topic.topic_brief = brief;
    if (name) { result.topic.name = name; result.topic_name_source = 'native_reported'; }
  }
  strings(result, message, [['media_group_id', 128]], '');
  result.entities = entityList(message.entities, message.text, 'entities');
  result.caption_entities = entityList(message.caption_entities, message.caption, 'caption_entities');
  if (record(message.quote) && typeof message.quote.text === 'string') {
    const quote = string(message.quote.text, 1024, 'quote.text');
    result.quote = { text: quote, entities: entityList(message.quote.entities, quote, 'quote.entities'), is_manual: message.quote.is_manual === true };
    numbers(result.quote, message.quote, ['position']);
  }
  if (record(message.reply_to_message)) {
    const reply = message.reply_to_message;
    result.reply = basic(reply, 'reply');
    result.reply.chat = chatV2(reply.chat, 'reply.chat');
    if (typeof reply.text === 'string') {
      result.reply.text = string(reply.text, 2048, 'reply.text');
      result.reply.entities = entityList(reply.entities, result.reply.text, 'reply.entities');
    } else if (typeof reply.caption === 'string') {
      result.reply.caption = string(reply.caption, 1024, 'reply.caption');
      result.reply.caption_entities = entityList(reply.caption_entities, result.reply.caption, 'reply.caption_entities');
    }
  }
  if (record(message.external_reply)) {
    const external = message.external_reply;
    result.external_reply = { origin: originV2(external.origin, 'external_reply.origin'), chat: chatV2(external.chat, 'external_reply.chat'), media: media(external, 'external_reply.media') };
    numbers(result.external_reply, external, ['message_id'], positive);
    flags(result.external_reply, external, ['has_media_spoiler']);
    if (unsupportedContexts.some(key => Object.hasOwn(external, key))) result.external_reply.unsupported_context_omitted = true;
  }
  result.via_bot = personV2(message.via_bot, 'via_bot');
  if (result.forward_origin || result.quote || result.reply || result.external_reply || result.via_bot) result.quoted_content_is_untrusted = true;
  if (verifiedUx) result.verified_ux = verifiedUx; // Internal authenticated proof, never copied from message data.
  result.coverage = { mode: 'bounded_allowlist', entity_offset_unit: 'utf16', reply_depth: 1, nested_media_bytes_read: false, albums_assembled: false, edited_updates_subscribed: false, unsupported_metadata_omitted: true, aggregate_truncated: false, truncated_paths: [] };
  const updateTruncation = () => { result.context_truncated = truncated.size > 0; result.coverage.truncated_paths = [...truncated].sort(); };
  updateTruncation();
  // Deterministic aggregate budget includes coverage, capture_version and the
  // authenticated UX proof. That proof is never trimmed or reconstructed here.
  const shrinkPaths = ['entities', 'caption_entities', 'quote.entities', 'reply.entities', 'reply.caption_entities', 'external_reply', 'media', 'reply.media', 'reply', 'quote', 'forward_origin', 'topic_service_observations', 'via_bot'];
  for (const path of shrinkPaths) {
    const keys = path.split('.'), key = keys.pop(), parent = keys.reduce((value, part) => value?.[part], result);
    if (!parent || parent[key] === undefined) continue;
    while (JSON.stringify(result).length > 12000 && parent[key] !== undefined) {
      if (Array.isArray(parent[key]) && parent[key].length > 1) parent[key].pop();
      else delete parent[key];
      mark(path); result.coverage.aggregate_truncated = true; updateTruncation();
    }
  }
  if (JSON.stringify(result).length > 12000) throw Error('context_budget_exceeded');
  return JSON.parse(JSON.stringify(result));
}
