import { fileURLToPath } from "node:url";
import say from "./functions/say.ts";
import { notSetUp, serve } from "./lib/node.ts";
import { storageReady } from "./lib/store.ts";

process.env.VOICE_DIR ??= fileURLToPath(new URL("voice", import.meta.url)); // packed beside this file

export default serve(async (req) => (storageReady() ? say(req) : notSetUp()));
