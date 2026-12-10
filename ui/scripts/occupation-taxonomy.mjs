// Writes occupation-taxonomy.json: every occupation field and its occupation groups (SSYK 2012, level 4) from the
// JobTech taxonomy, at its latest published version. The filter templates' tests check every concept they name against
// this file, so a template can only use real concepts with their real labels. Developer tool, not run by the build:
//   node scripts/occupation-taxonomy.mjs
import { writeFileSync } from "node:fs";

const API = "https://taxonomy.api.jobtechdev.se/v1/taxonomy";

async function get(url) {
  const response = await fetch(url, { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
}

const versions = await get(`${API}/main/versions`);
const version = Math.max(...versions.map((v) => v["taxonomy/version"]));
const query = `query {
  concepts(type: "occupation-field", version: "${version}") {
    id preferred_label
    narrower(type: "ssyk-level-4") { id preferred_label ssyk_code_2012 }
  }
}`;
const answer = await get(`${API}/graphql?query=${encodeURIComponent(query)}`);
const fields = answer.data.concepts
  .map((f) => ({
    id: f.id,
    label: f.preferred_label,
    groups: f.narrower
      .map((g) => ({ id: g.id, label: g.preferred_label, ssyk: g.ssyk_code_2012 }))
      .sort((a, b) => a.ssyk.localeCompare(b.ssyk)),
  }))
  .sort((a, b) => a.label.localeCompare(b.label, "sv"));

const out = {
  taxonomyVersion: version,
  source: `${API}/graphql`,
  generatedUtc: new Date().toISOString(),
  fields,
};
const file = new URL("./occupation-taxonomy.json", import.meta.url);
writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
console.log(`Taxonomy version ${version}: ${fields.length} fields, ${fields.reduce((n, f) => n + f.groups.length, 0)} groups.`);
