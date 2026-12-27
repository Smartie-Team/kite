// Fills the local homeserver with people and chats to develop against. Safe to run again: it reuses accounts.
// `node dev/seed.mjs two` makes a second, separate set: demo-two, ida-two and so on.
import zlib from "node:zlib";

const HS = process.env.HS ?? "http://127.0.0.1:8008";
const PASSWORD = "kite-dev-password";

async function api(token, method, path, body, raw) {
  for (;;) {
    const res = await fetch(`${HS}${path}`, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": raw ?? "application/json" },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
    const json = await res.json();
    if (res.status === 429) {
      await new Promise((r) => setTimeout(r, json.retry_after_ms ?? 1000));
      continue;
    }
    if (!res.ok) throw Object.assign(new Error(`${method} ${path}: ${json.errcode} ${json.error}`), { json });
    return json;
  }
}
const v3 = "/_matrix/client/v3";
// Right after `pnpm homeserver` the server is still getting ready.
for (let i = 0; !(await fetch(`${HS}/health`).then((r) => r.ok, () => false)); i++) {
  if (i > 60) throw new Error(`No homeserver answers at ${HS}. Start one with pnpm homeserver.`);
  await new Promise((r) => setTimeout(r, 1000));
}
const TAG = process.argv[2] ? `-${process.argv[2]}` : "";

async function user(name, displayname) {
  let s;
  try {
    s = await api(null, "POST", `${v3}/register`, { username: name, password: PASSWORD, auth: { type: "m.login.dummy" }, initial_device_display_name: "Seed script" });
  } catch (e) {
    if (e.json?.errcode !== "M_USER_IN_USE") throw e;
    s = await api(null, "POST", `${v3}/login`, { type: "m.login.password", identifier: { type: "m.id.user", user: name }, password: PASSWORD, initial_device_display_name: "Seed script" });
  }
  await api(s.access_token, "PUT", `${v3}/profile/${encodeURIComponent(s.user_id)}/displayname`, { displayname });
  return { id: s.user_id, token: s.access_token, name: displayname };
}

let txn = Date.now();
const send = async (u, room, content, type = "m.room.message") => (await api(u.token, "PUT", `${v3}/rooms/${encodeURIComponent(room)}/send/${type}/${txn++}`, content)).event_id;
const say = (u, room, body, extra = {}) => send(u, room, { msgtype: "m.text", body, ...extra });
const react = (u, room, id, key) => send(u, room, { "m.relates_to": { rel_type: "m.annotation", event_id: id, key } }, "m.reaction");
const create = async (u, o) => (await api(u.token, "POST", `${v3}/createRoom`, o)).room_id;
const join = (u, room) => api(u.token, "POST", `${v3}/join/${encodeURIComponent(room)}`, {});

/** A small gradient PNG, so photos have something to show. */
function png(w, h, [r1, g1, b1], [r2, g2, b2]) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const hill = y > h * (0.62 + 0.12 * Math.sin((x / w) * 7) + 0.05 * Math.sin((x / w) * 19));
    const sun = Math.hypot(x - w * 0.72, y - h * 0.3) < h * 0.1;
    const k = y / h;
    const c = sun ? [255, 244, 214] : hill ? [r2 * 0.45, g2 * 0.5, b2 * 0.55] : [r1 + (r2 - r1) * k, g1 + (g2 - g1) * k, b1 + (b2 - b1) * k];
    c.forEach((v, i) => (raw[y * (w * 3 + 1) + 1 + x * 3 + i] = Math.max(0, Math.min(255, v))));
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body) >>> 0, body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
async function photo(u, room, w, h, a, b, extra = {}) {
  const data = png(w, h, a, b);
  const { content_uri } = await api(u.token, "POST", "/_matrix/media/v3/upload?filename=photo.png", data, "image/png");
  return send(u, room, { msgtype: "m.image", body: "photo.png", filename: "photo.png", url: content_uri, info: { w, h, mimetype: "image/png", size: data.length }, ...extra });
}

const [demo, ida, tomas, noor, wen] = [await user(`demo${TAG}`, "Demo"), await user(`ida${TAG}`, "Ida Lindqvist"), await user(`tomas${TAG}`, "Tomas Hruby"), await user(`noor${TAG}`, "Noor Haddad"), await user(`wen${TAG}`, "Wen Li")];
for (const [u, a, b] of [[ida, [255, 170, 120], [230, 90, 110]], [tomas, [120, 200, 240], [60, 110, 200]], [noor, [190, 160, 250], [110, 80, 190]]]) {
  const { content_uri } = await api(u.token, "POST", "/_matrix/media/v3/upload?filename=a.png", png(256, 256, a, b), "image/png");
  await api(u.token, "PUT", `${v3}/profile/${encodeURIComponent(u.id)}/avatar_url`, { avatar_url: content_uri });
}

const direct = {};
async function dm(peer) {
  const room = await create(peer, { is_direct: true, invite: [demo.id], preset: "trusted_private_chat" });
  await join(demo, room);
  direct[peer.id] = [room];
  return room;
}

const trip = await create(ida, { name: "Tatras weekend", topic: "Cabin is booked for Friday. Trail map: https://example.org/map", preset: "private_chat", invite: [demo.id, tomas.id, noor.id, wen.id] });
for (const u of [demo, tomas, noor, wen]) await join(u, trip);
await say(ida, trip, "The cabin confirmed! We get the keys on Friday at 16:00.");
const q = await say(tomas, trip, "Who's driving?");
await say(demo, trip, "I can take three people. Leaving the office at 14:00.", { "m.relates_to": { "m.in_reply_to": { event_id: q } } });
const yes = await say(noor, trip, "I'm in. Can you pick me up at the station?");
await react(demo, trip, yes, "👍");
await react(ida, trip, yes, "👍");
await react(tomas, trip, yes, "🎉");
await photo(ida, trip, 1200, 800, [250, 190, 130], [130, 120, 200]);
await photo(ida, trip, 800, 1000, [130, 200, 240], [90, 150, 160]);
await photo(ida, trip, 1200, 800, [240, 140, 140], [90, 70, 140]);
await say(wen, trip, "**Packing list**\n- boots\n- rain jacket\n- `headlamp` with spare batteries", { format: "org.matrix.custom.html", formatted_body: "<p><strong>Packing list</strong></p><ul><li>boots</li><li>rain jacket</li><li><code>headlamp</code> with spare batteries</li></ul>" });
const poll = await send(tomas, trip, {
  "org.matrix.msc3381.poll.start": { kind: "org.matrix.msc3381.poll.disclosed", max_selections: 1, question: { "org.matrix.msc1767.text": "Which trail on Saturday?" }, answers: [{ id: "a", "org.matrix.msc1767.text": "Ridge route, 6 hours" }, { id: "b", "org.matrix.msc1767.text": "Lake loop, 3 hours" }, { id: "c", "org.matrix.msc1767.text": "Sleep in" }] },
  "org.matrix.msc1767.text": "Which trail on Saturday?\n1. Ridge route, 6 hours\n2. Lake loop, 3 hours\n3. Sleep in",
}, "org.matrix.msc3381.poll.start");
for (const [u, id] of [[ida, "a"], [noor, "b"], [wen, "a"]]) await send(u, trip, { "m.relates_to": { rel_type: "m.reference", event_id: poll }, "org.matrix.msc3381.poll.response": { answers: [id] } }, "org.matrix.msc3381.poll.response");
const root = await say(ida, trip, "Food: tell me about allergies in the thread.");
for (const [u, t] of [[noor, "No nuts for me, please."], [wen, "Vegetarian here."]]) await say(u, trip, t, { "m.relates_to": { rel_type: "m.thread", event_id: root, is_falling_back: true, "m.in_reply_to": { event_id: root } } });
await api(ida.token, "PUT", `${v3}/rooms/${encodeURIComponent(trip)}/state/m.room.pinned_events/`, { pinned: [root] });

const withIda = await dm(ida);
for (let i = 0; i < 48; i++) await say(i % 3 ? ida : demo, withIda, ["Morning!", "Did the parcel arrive?", "Not yet, tracking says tomorrow.", "Lunch at noon?", "Works for me. The usual place?", "Yes. I'll book the window table."][i % 6]);
await say(ida, withIda, "I sorted the photos from last year. Look how small the tree was.");
const tree = await photo(ida, withIda, 1200, 800, [250, 200, 150], [120, 150, 110]);
await react(demo, withIda, tree, "❤️");
await say(demo, withIda, "And we thought it wouldn't survive the winter!");
const print = await say(ida, withIda, "Shall I print one for your wall?");
await say(demo, withIda, "Yes please. The one with the red door.", { "m.relates_to": { "m.in_reply_to": { event_id: print } } });
await say(ida, withIda, "Done. I'll bring it on Friday, together with your ladder.");
const withTomas = await dm(tomas);
await say(tomas, withTomas, "The new build is up. Could you check the login screen when you have a minute?");
const withNoor = await dm(noor);
await say(noor, withNoor, "Thank you for the photos!");
await say(demo, withNoor, "Happy you like them");

/** A reply in a thread, and Kite's name and "done" mark for one. See docs/THREADS.md. */
const inThread = (u, room, top, body) => say(u, room, body, { "m.relates_to": { rel_type: "m.thread", event_id: top, is_falling_back: true, "m.in_reply_to": { event_id: top } } });
const mark = (u, room, top, type, content) => send(u, room, { ...content, "m.relates_to": { rel_type: type, event_id: top } }, type);
const kitchen = await create(tomas, { name: "Kitchen renovation", preset: "private_chat", invite: [demo.id, ida.id, wen.id] });
for (const u of [demo, ida, wen]) await join(u, kitchen);
await say(tomas, kitchen, "Every topic gets its own thread, so nothing gets lost.");
for (const [who, first, name, done, replies] of [
  [tomas, "The old tiles are off. The wall behind them is damp near the sink.", "Damp wall by the sink", false, [[ida, "How big is the patch?"], [tomas, "About a metre. The plumber comes on Monday."]]],
  [wen, "Which green for the cupboards? I have three samples here.", "Colour of the cupboards", false, [[ida, "The dark one. It hides fingerprints."], [demo, "Dark one from me too."], [wen, "Then I'll order two tins."]]],
  [ida, "The electrician sent two offers.", "Electrician", true, [[demo, "The second one includes the oven socket."], [ida, "Taken. She starts on the 14th."]]],
  [tomas, "Can somebody let the delivery in on Thursday?", "Oven delivery on Thursday", false, [[ida, "I'm home until two."]]],
]) {
  const top = await say(who, kitchen, first);
  for (const [u, t] of replies) await inThread(u, kitchen, top, t);
  await mark(who, kitchen, top, "moe.crafty.matrix.thread_name", { name });
  if (done) await mark(who, kitchen, top, "app.kite.thread_done", { done });
}

const news = await create(noor, { name: "City Cycling", topic: "Route news and road closures", preset: "public_chat", visibility: "public", room_alias_name: `cycling-${Date.now().toString(36)}`, power_level_content_override: { events_default: 50, events: { "m.reaction": 0 } } });
await join(demo, news);
await say(noor, news, "The riverside path is closed between the two bridges until Thursday. Use the marked detour along Mill Street.");
await photo(noor, news, 1200, 675, [120, 190, 240], [70, 140, 90], { body: "Detour starts here, by the old tram stop", filename: "detour.png" });

const space = await create(ida, { name: "Climbing club", topic: "Everything for members", preset: "private_chat", creation_content: { type: "m.space" }, invite: [demo.id] });
await join(demo, space);
for (const [name, text] of [["Beginners", "First session is on Tuesday at 18:00."], ["Gear exchange", "Selling size 41 shoes, used twice."]]) {
  const room = await create(ida, { name, preset: "private_chat", invite: [demo.id] });
  await join(demo, room);
  await say(ida, room, text);
  await api(ida.token, "PUT", `${v3}/rooms/${encodeURIComponent(space)}/state/m.space.child/${encodeURIComponent(room)}`, { via: ["localhost"] });
}
const invite = await create(wen, { name: "Board games", preset: "private_chat", invite: [demo.id] });
await say(wen, invite, "Thursday evening?");
await api(demo.token, "PUT", `${v3}/user/${encodeURIComponent(demo.id)}/account_data/m.direct`, direct);
for (const u of [ida, tomas, noor]) if (direct[u.id]) await api(u.token, "PUT", `${v3}/user/${encodeURIComponent(u.id)}/account_data/m.direct`, { [demo.id]: direct[u.id] });
await api(demo.token, "PUT", `${v3}/user/${encodeURIComponent(demo.id)}/rooms/${encodeURIComponent(trip)}/tags/m.favourite`, { order: 0.3 });
for (const u of [demo, ida, tomas, noor, wen]) await api(u.token, "POST", `${v3}/logout`, {});
console.log(`Ready. Sign in at homeserver "localhost" as ${["demo", "ida", "tomas", "noor", "wen"].map((n) => n + TAG).join(", ")}. Password: ${PASSWORD}`);
