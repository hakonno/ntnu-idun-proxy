import fs from "node:fs";

// Only reuse capabilities for known families with interchangeable date suffixes.
// MMDD has no year, so never guess which of two live revisions is newer.
const dated = /^(deepseek-ai\/DeepSeek-V4\.1-Flash)-(\d{4})(-instant)?$/;
function profileKey(id) {
  return id.replace(dated, "$1$3");
}

// The example sets conservative client budgets. A live limit can only lower them.
function capped(budget, live) {
  return Number.isSafeInteger(live) && live > 0 ? Math.min(budget, live) : budget;
}

export function openCodeModels(entries) {
  const example = JSON.parse(fs.readFileSync(new URL("./opencode.json", import.meta.url), "utf8"));
  const profiles = new Map(Object.entries(example.provider.idun.models)
    .map(([id, profile]) => [profileKey(id), profile]));
  const models = {};
  for (const { id, max_input_tokens, max_output_tokens } of entries) {
    const key = profileKey(id);
    const profile = profiles.get(key);
    if (!profile) continue;
    const limit = { ...profile.limit };
    limit.input = capped(limit.input, max_input_tokens);
    limit.context = Math.min(limit.context, limit.input);
    limit.output = capped(limit.output, max_output_tokens);
    models[id] = { ...profile, limit };
    if (key !== id) models[id].name += " " + id.match(dated)[2];
  }
  if (!Object.keys(models).length) throw new Error("No live IDs match the OpenCode example. Check 'idun models'.");
  return models;
}
