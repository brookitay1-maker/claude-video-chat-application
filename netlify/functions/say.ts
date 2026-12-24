import type { Config } from "@netlify/functions";
import { sayRoute } from "../lib/say.ts";
import { deps, directMode } from "../lib/deps.ts";
import { models, say } from "../lib/voice.ts";

export default async (req: Request) => {
  try {
    const id = new URL(req.url).pathname.split("/")[3];
    return await sayRoute(req, id, deps(directMode()), async (text) => say(text, await models()));
  } catch (e) {
    console.error(e);
    return Response.json({ error: "server error" }, { status: 500 });
  }
};

export const config: Config = { path: "/api/say/:id" };
