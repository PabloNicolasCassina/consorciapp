import { defineAgent } from "eve";
import { createAIModel } from "../src/ai-config.mjs";

export default defineAgent({
  defaultTools: false,
  model: createAIModel(),
  modelContextWindowTokens: 64000,
});
