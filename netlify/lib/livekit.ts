import { AccessToken, DataPacket_Kind, RoomConfiguration, RoomServiceClient, TokenVerifier, WebhookReceiver } from "livekit-server-sdk";

export interface Rooms {
  url: string;
  token(room: string, identity: string, name: string): Promise<string>;
  /** Returns who the caller is, or null if the token is not valid for this room. */
  verify(token: string, room: string): Promise<{ identity: string; name: string } | null>;
  count(room: string): Promise<number>;
  setClaude(room: string, on: boolean): Promise<void>;
  send(room: string, topic: string, payload: unknown): Promise<void>;
  close(room: string): Promise<void>;
  /** Room name if this is a genuine "room finished" webhook. */
  finishedRoom(body: string, auth: string | null): Promise<string | null>;
}

const env = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`Missing environment variable ${k}`);
  return v;
};

export function livekitRooms(): Rooms {
  const url = env("LIVEKIT_URL"), key = env("LIVEKIT_API_KEY"), secret = env("LIVEKIT_API_SECRET");
  const svc = new RoomServiceClient(url.replace(/^ws/, "http"), key, secret);
  // Before the first person connects (or after the last leaves) the room does not exist yet; that is fine.
  const ignoreMissing = (e: unknown) => {
    if ((e as { status?: number }).status !== 404) throw e;
  };
  return {
    url,
    async token(room, identity, name) {
      const t = new AccessToken(key, secret, { identity, name, ttl: "6h" });
      t.addGrant({ roomJoin: true, room, canPublish: true, canSubscribe: true, canPublishData: true, canUpdateOwnMetadata: false });
      // Keep the room for 10 minutes after the last person leaves, so a break does not end the meeting.
      t.roomConfig = new RoomConfiguration({ emptyTimeout: 600, departureTimeout: 600 });
      return t.toJwt();
    },
    async verify(token, room) {
      try {
        const c = await new TokenVerifier(key, secret).verify(token);
        return c.video?.room === room && c.sub ? { identity: c.sub, name: c.name ?? "" } : null;
      } catch {
        return null;
      }
    },
    async count(room) {
      const [r] = await svc.listRooms([room]);
      return r?.numParticipants ?? 0;
    },
    async setClaude(room, on) {
      await svc.updateRoomMetadata(room, JSON.stringify({ claude: on })).catch(ignoreMissing);
    },
    async send(room, topic, payload) {
      await svc.sendData(room, new TextEncoder().encode(JSON.stringify(payload)), DataPacket_Kind.RELIABLE, { topic }).catch(ignoreMissing);
    },
    async close(room) {
      await svc.deleteRoom(room).catch(ignoreMissing);
    },
    async finishedRoom(body, auth) {
      const e = await new WebhookReceiver(key, secret).receive(body, auth ?? undefined);
      return e.event === "room_finished" ? (e.room?.name ?? null) : null;
    },
  };
}
