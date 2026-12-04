// Reads the Flutter app's source (no Flutter SDK needed): model field types from
// lib/core/models/*.dart and the sample data from lib/core/data/mock_data.dart.
//
//   node test/flutterContract.js [path-to-medivault-flutter]   -> rewrites test/fixtures/flutter-contract.json
//
// test/contract.test.js uses the Dart source when the Flutter repo is next to this one (or FLUTTER_REPO
// points at it) and checks the committed fixture is still in step with it; otherwise it uses the fixture.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURE = path.join(here, 'fixtures', 'flutter-contract.json');
export const DEFAULT_REPO = path.resolve(here, '..', '..', '..', 'medivault-flutter');

const MODEL_FILES = ['family_member.dart', 'medical_record.dart', 'other_models.dart'];
const MOCK_CLASSES = ['FamilyMember', 'MedicalRecord', 'MedicineItem', 'AppointmentItem', 'InsurancePolicy'];

function parseValue(raw) {
  if (raw.startsWith("'")) return raw.slice(1, -1).replace(/\\'/g, "'");
  if (raw === 'true' || raw === 'false') return raw === 'true';
  return Number(raw);
}

function parseArgs(body) {
  const out = {};
  const re = /(\w+):\s*('(?:[^'\\]|\\.)*'|-?\d+(?:\.\d+)?|true|false)/g;
  let m;
  while ((m = re.exec(body))) out[m[1]] = parseValue(m[2]);
  return out;
}

/** { models: { Class: { field: dartType } }, mock: { categories, FamilyMember: [...], ..., emergencies: { memberId: {...} } } } */
export function parseFlutter(repo) {
  const models = {};
  for (const file of MODEL_FILES) {
    const src = fs.readFileSync(path.join(repo, 'lib', 'core', 'models', file), 'utf8');
    const classRe = /class (\w+) \{([\s\S]*?)\n\}/g;
    let c;
    while ((c = classRe.exec(src))) {
      const fields = {};
      for (const f of c[2].matchAll(/^\s+final ([\w<>?]+) (\w+);/gm)) fields[f[2]] = f[1];
      models[c[1]] = fields;
    }
  }

  const mockSrc = fs.readFileSync(path.join(repo, 'lib', 'core', 'data', 'mock_data.dart'), 'utf8');
  const cats = /categories = \[([\s\S]*?)\];/.exec(mockSrc);
  const mock = { categories: [...cats[1].matchAll(/'([^']*)'/g)].map((m) => m[1]) };
  for (const cls of MOCK_CLASSES) {
    mock[cls] = [...mockSrc.matchAll(new RegExp(`const ${cls}\\(([\\s\\S]*?)\\n\\s*\\),`, 'g'))].map((m) => parseArgs(m[1]));
  }
  mock.emergencies = {};
  for (const m of mockSrc.matchAll(/'(\w+)':\s*const EmergencyProfile\(([\s\S]*?)\n\s*\),/g)) mock.emergencies[m[1]] = parseArgs(m[2]);

  // AppState.getEmergencyProfile's fallback for members without a profile.
  const stateSrc = fs.readFileSync(path.join(repo, 'lib', 'providers', 'app_state.dart'), 'utf8');
  const fallback = /\?\?\s*const EmergencyProfile\(([\s\S]*?)\);/.exec(stateSrc);
  mock.emergencyDefault = fallback ? parseArgs(fallback[1]) : null;
  return { models, mock };
}

export function loadContract() {
  const repo = process.env.FLUTTER_REPO || DEFAULT_REPO;
  const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  const hasRepo = fs.existsSync(path.join(repo, 'lib', 'core', 'data', 'mock_data.dart'));
  return { fixture, parsed: hasRepo ? parseFlutter(repo) : null, repo };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repo = process.argv[2] || process.env.FLUTTER_REPO || DEFAULT_REPO;
  const data = parseFlutter(repo);
  fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
  fs.writeFileSync(FIXTURE, `${JSON.stringify(data, null, 2)}\n`);
  console.log(`Wrote ${FIXTURE} from ${repo}`);
}
