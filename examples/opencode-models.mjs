import fs from "node:fs";

// Only reuse capabilities for known families with interchangeable date suffixes.
// MMDD has no year, so never guess which of two live revisions is newer.
const dated = /^(deepseek-ai\/DeepSeek-V4\.1-Flash)-(\d{4})(-instant)?$/;
function profileKey(id) {
  return id.replace(dated, "$1$3");
}

export function openCodeModels(ids) {
  const example = JSON.parse(fs.readFileSync(new URL("./opencode.json", import.meta.url), "utf8"));
  const profiles = new Map(Object.entries(example.provider.idun.models)
    .map(([id, profile]) => [profileKey(id), profile]));
  const models = {};
  for (const id of new Set(ids)) {
    const key = profileKey(id);
    const profile = profiles.get(key);
    if (!profile) continue;
    models[id] = key === id ? profile : { ...profile, name: profile.name + " " + id.match(dated)[2] };
  }
  if (!Object.keys(models).length) throw new Error("No live IDs match the OpenCode example. Check 'idun models'.");
  return models;
}
