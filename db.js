import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const dataDir = process.env.DATA_DIR || path.join(process.cwd(), 'data');
fs.mkdirSync(dataDir, { recursive: true });
const dbPath = path.join(dataDir, 'experiment.db');
export const db = new DatabaseSync(dbPath);


export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
export function verifyPassword(password, stored) {
  const [salt, hex] = String(stored || '').split(':');
  if (!salt || !hex) return false;
  const expected = Buffer.from(hex, 'hex');
  const actual = crypto.scryptSync(String(password), salt, expected.length);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

db.exec(`
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'researcher',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS hypotheses (
  code TEXT PRIMARY KEY,
  h0 TEXT NOT NULL,
  h1 TEXT NOT NULL,
  dependent_variable TEXT DEFAULT '',
  independent_variable TEXT DEFAULT '',
  recommendation TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS recommendation_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  hypothesis_code TEXT NOT NULL REFERENCES hypotheses(code) ON DELETE CASCADE,
  recommendation TEXT NOT NULL,
  version INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(hypothesis_code, version)
);

CREATE TABLE IF NOT EXISTS questions (
  id TEXT PRIMARY KEY,
  task_type TEXT NOT NULL DEFAULT '',
  variant_a TEXT NOT NULL DEFAULT '',
  variant_b TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  answer_format TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Aktyvus',
  chart_type TEXT NOT NULL DEFAULT 'bar',
  image_data TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS question_options (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  option_text TEXT NOT NULL,
  is_correct INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS question_hypotheses (
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  hypothesis_code TEXT NOT NULL REFERENCES hypotheses(code) ON DELETE CASCADE,
  PRIMARY KEY(question_id, hypothesis_code)
);

CREATE TABLE IF NOT EXISTS experiments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Juodraštis',
  order_mode TEXT NOT NULL DEFAULT 'Atsitiktinė',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS experiment_questions (
  experiment_id INTEGER NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE RESTRICT,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(experiment_id, question_id)
);

CREATE TABLE IF NOT EXISTS experiment_hypotheses (
  experiment_id INTEGER NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
  hypothesis_code TEXT NOT NULL REFERENCES hypotheses(code) ON DELETE RESTRICT,
  PRIMARY KEY(experiment_id, hypothesis_code)
);

CREATE TABLE IF NOT EXISTS participant_sessions (
  id TEXT PRIMARY KEY,
  experiment_id INTEGER NOT NULL REFERENCES experiments(id) ON DELETE RESTRICT,
  participant_label TEXT NOT NULL,
  device_type TEXT DEFAULT '',
  experience_level INTEGER,
  status TEXT NOT NULL DEFAULT 'Vykdoma',
  question_order_json TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  user_agent TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS answers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES participant_sessions(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE RESTRICT,
  answer_json TEXT NOT NULL,
  is_correct INTEGER NOT NULL,
  elapsed_seconds INTEGER NOT NULL,
  clarity INTEGER NOT NULL,
  appeal INTEGER NOT NULL,
  difficulty INTEGER NOT NULL,
  submitted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(session_id, question_id)
);

CREATE TABLE IF NOT EXISTS quality_surveys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL UNIQUE REFERENCES participant_sessions(id) ON DELETE CASCADE,
  answers_json TEXT NOT NULL,
  likes TEXT DEFAULT '',
  improvements TEXT DEFAULT '',
  submitted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_answers_session ON answers(session_id);
CREATE INDEX IF NOT EXISTS idx_answers_question ON answers(question_id);
CREATE INDEX IF NOT EXISTS idx_sessions_experiment ON participant_sessions(experiment_id);
`);

// Ankstesnės versijos profilio stulpeliai (dabar profilis saugomas profile_json).
const sessionColumns = new Set(db.prepare('PRAGMA table_info(participant_sessions)').all().map(c => c.name));
for (const column of ['gender', 'age_group', 'field_area', 'viz_frequency', 'analysis_experience']) {
  if (!sessionColumns.has(column)) db.exec(`ALTER TABLE participant_sessions ADD COLUMN ${column} TEXT DEFAULT ''`);
}

// A/B grupės: klausimo variantas ('' – abiem grupėms), dalyvio grupė, eksperimento kodas.
function addColumn(table, column, definition) {
  const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name));
  if (!columns.has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
addColumn('participant_sessions', 'group_label', "TEXT DEFAULT ''");
addColumn('questions', 'variant', "TEXT NOT NULL DEFAULT ''");
addColumn('questions', 'tolerance', 'REAL');
addColumn('questions', 'source', "TEXT NOT NULL DEFAULT ''");
addColumn('experiments', 'code', "TEXT DEFAULT ''");
// Dalyvio profilis (JSON pagal nustatymų klausimų raktus), kalba ir klausimų vertimai į anglų k.
addColumn('participant_sessions', 'profile_json', 'TEXT');
addColumn('participant_sessions', 'language', "TEXT NOT NULL DEFAULT 'lt'");
addColumn('questions', 'text_en', "TEXT NOT NULL DEFAULT ''");
addColumn('questions', 'image_en', "TEXT NOT NULL DEFAULT ''");
addColumn('question_options', 'option_text_en', "TEXT NOT NULL DEFAULT ''");
// Klausimo sunkumo žyma (Lengvas / Vidutinis / Sunkus) ir eksperimentų rinkinio versija.
addColumn('questions', 'level', "TEXT NOT NULL DEFAULT ''");
addColumn('experiments', 'seed_version', 'INTEGER NOT NULL DEFAULT 1');
// Tas pats dalyvis keliuose eksperimentuose: bendras participant_id ir nuoroda į kitą sesiją.
addColumn('participant_sessions', 'participant_id', 'TEXT');
addColumn('participant_sessions', 'next_session_id', 'TEXT');
// Subjektyvūs vertinimai, pateikti eksperimento pabaigoje (JSON pagal nustatymų raktus).
addColumn('participant_sessions', 'ratings_json', 'TEXT');
// Mygtukas „Pasiduodu“: dalyvis nutraukė užduotis ir perėjo prie vertinimų.
// Iki tol pateikti atsakymai lieka lentelėje answers; čia – klausimas, kuriame pasiduota,
// jame praleistas laikas ir (jei buvo pažymėtas) nepateiktas atsakymas.
addColumn('participant_sessions', 'gave_up', 'INTEGER NOT NULL DEFAULT 0');
addColumn('participant_sessions', 'gave_up_at', 'TEXT');
addColumn('participant_sessions', 'gave_up_question_id', 'TEXT');
addColumn('participant_sessions', 'gave_up_elapsed_seconds', 'REAL');
addColumn('participant_sessions', 'gave_up_answer_json', 'TEXT');

function tx(fn) {
  db.exec('BEGIN');
  try { const result = fn(); db.exec('COMMIT'); return result; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

export function parseJSON(value, fallback = []) {
  try { return JSON.parse(value); } catch { return fallback; }
}

export const adminSetup = { envEmail: '', envPasswordLength: 0 };

// Tyrimo hipotezės: [kodas, H0, H1, priklausomas kintamasis, nepriklausomas kintamasis].
// Rekomendacijos pildomos tyrėjo portale (skiltis „Hipotezės“).
const HYPOTHESES = [
  ['H1','Diagramos tipas nedaro įtakos darbo našumui laiko eigos užduotyse.','Diagramos tipas daro įtaką darbo našumui laiko eigos užduotyse.','Atsakymo teisingumas, atlikimo laikas','Diagramos tipas (laiko eiga)'],
  ['H2a','Diagramos tipas nedaro įtakos atsakymo tikslumui kategorijų palyginimo užduotyse.','Diagramos tipas daro įtaką atsakymo tikslumui kategorijų palyginimo užduotyse.','Atsakymo teisingumas','Diagramos tipas (kategorijos)'],
  ['H2b','Diagramos tipas nedaro įtakos atlikimo laikui kategorijų palyginimo užduotyse.','Diagramos tipas daro įtaką atlikimo laikui kategorijų palyginimo užduotyse.','Atlikimo laikas','Diagramos tipas (kategorijos)'],
  ['H3','Diagramos tipas nedaro įtakos suprantamumui proporcijų vertinimo užduotyse.','Diagramos tipas daro įtaką suprantamumui proporcijų vertinimo užduotyse.','Atsakymo paklaida','Diagramos tipas (proporcijos)'],
  ['H4','Sklaidos diagrama, lyginant su stulpeline ar linine, nedidina suprantamumo ryšio nustatymo užduotyse.','Sklaidos diagrama didina suprantamumą ryšio tarp dviejų kintamųjų nustatymo užduotyse.','Atsakymo teisingumas','Diagramos tipas (ryšys)'],
  ['H5a','Pateikimo būdas nedaro įtakos subjektyviam aiškumo vertinimui.','Pateikimo būdas daro įtaką subjektyviam aiškumo vertinimui.','Subjektyvus aiškumas','Pateikimo būdas'],
  ['H5b','Pateikimo būdas nedaro įtakos estetiniam pasitenkinimui.','Pateikimo būdas daro įtaką estetiniam pasitenkinimui.','Vizualinis pasitenkinimas','Pateikimo būdas'],
  ['H6','Naudotojo patirties lygis nemoderuoja ryšio tarp diagramos tipo ir darbo našumo.','Naudotojo patirties lygis moderuoja ryšį tarp diagramos tipo ir darbo našumo.','Atsakymo teisingumas, atlikimo laikas','Diagramos tipas × Patirtis'],
  ['H7a','Kompiuteriu ir mobiliuoju įrenginiu dirbančių dalyvių atsakymo teisingumas nesiskiria.','Kompiuteriu ir mobiliuoju įrenginiu dirbančių dalyvių atsakymo teisingumas skiriasi.','Atsakymo teisingumas','Įrenginio tipas'],
  ['H7b','Kompiuteriu ir mobiliuoju įrenginiu dirbančių dalyvių atlikimo laikas nesiskiria.','Kompiuteriu ir mobiliuoju įrenginiu dirbančių dalyvių atlikimo laikas skiriasi.','Atlikimo laikas','Įrenginio tipas'],
  ['H7c','Kompiuteriu ir mobiliuoju įrenginiu dirbančių dalyvių subjektyvūs vertinimai nesiskiria.','Kompiuteriu ir mobiliuoju įrenginiu dirbančių dalyvių subjektyvūs vertinimai skiriasi.','Subjektyvūs vertinimai','Įrenginio tipas'],
  ['H8a','Skirtingų amžiaus grupių dalyvių atsakymo teisingumas nesiskiria.','Skirtingų amžiaus grupių dalyvių atsakymo teisingumas skiriasi.','Atsakymo teisingumas','Amžiaus grupė'],
  ['H8b','Skirtingų amžiaus grupių dalyvių atlikimo laikas nesiskiria.','Skirtingų amžiaus grupių dalyvių atlikimo laikas skiriasi.','Atlikimo laikas','Amžiaus grupė'],
  ['H8c','Skirtingų amžiaus grupių dalyvių subjektyvūs vertinimai nesiskiria.','Skirtingų amžiaus grupių dalyvių subjektyvūs vertinimai skiriasi.','Subjektyvūs vertinimai','Amžiaus grupė'],
  ['H9a','Moterų ir vyrų atsakymo teisingumas nesiskiria.','Moterų ir vyrų atsakymo teisingumas skiriasi.','Atsakymo teisingumas','Lytis'],
  ['H9b','Moterų ir vyrų atlikimo laikas nesiskiria.','Moterų ir vyrų atlikimo laikas skiriasi.','Atlikimo laikas','Lytis'],
  ['H9c','Moterų ir vyrų subjektyvūs vertinimai nesiskiria.','Moterų ir vyrų subjektyvūs vertinimai skiriasi.','Subjektyvūs vertinimai','Lytis'],
  ['H10a','Skirtingų išsilavinimo / darbo sričių dalyvių atsakymo teisingumas nesiskiria.','Skirtingų išsilavinimo / darbo sričių dalyvių atsakymo teisingumas skiriasi.','Atsakymo teisingumas','Išsilavinimo / darbo sritis'],
  ['H10b','Skirtingų išsilavinimo / darbo sričių dalyvių atlikimo laikas nesiskiria.','Skirtingų išsilavinimo / darbo sričių dalyvių atlikimo laikas skiriasi.','Atlikimo laikas','Išsilavinimo / darbo sritis'],
  ['H10c','Skirtingų išsilavinimo / darbo sričių dalyvių subjektyvūs vertinimai nesiskiria.','Skirtingų išsilavinimo / darbo sričių dalyvių subjektyvūs vertinimai skiriasi.','Subjektyvūs vertinimai','Išsilavinimo / darbo sritis']
];

function seed() {
  // ADMIN_EMAIL ir ADMIN_PASSWORD taikomi kiekvieno paleidimo metu: jei nustatyti,
  // tyrėjo paskyra sukuriama arba jos slaptažodis atnaujinamas.
  const envValue = name => String(process.env[name] || '').trim().replace(/^(["'])(.*)\1$/, '$2').trim();
  const adminEmail = envValue('ADMIN_EMAIL').toLowerCase(), adminPassword = envValue('ADMIN_PASSWORD');
  if (adminEmail && adminPassword) {
    const existing = db.prepare('SELECT id FROM users WHERE lower(email)=?').get(adminEmail);
    if (existing) db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(adminPassword), existing.id);
    else db.prepare('INSERT INTO users(email,password_hash,role) VALUES(?,?,?)').run(adminEmail, hashPassword(adminPassword), 'researcher');
    // Pašalinama numatytoji paskyra, jei ji vis dar su viešai žinomu slaptažodžiu.
    const fallback = db.prepare("SELECT id,password_hash FROM users WHERE lower(email)='tyrejas@ktu.lt' AND lower(email)<>?").get(adminEmail);
    if (fallback && verifyPassword('prototipas', fallback.password_hash)) db.prepare('DELETE FROM users WHERE id=?').run(fallback.id);
  }
  adminSetup.envEmail = adminEmail;
  adminSetup.envPasswordLength = adminPassword.length;
  const users = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  if (!users) {
    db.prepare('INSERT INTO users(email,password_hash,role) VALUES(?,?,?)')
      .run('tyrejas@ktu.lt', hashPassword('prototipas'), 'researcher');
  }

  const hc = db.prepare('SELECT COUNT(*) AS c FROM hypotheses').get().c;
  if (!hc) {
    const ins = db.prepare("INSERT INTO hypotheses(code,h0,h1,dependent_variable,independent_variable,recommendation) VALUES(?,?,?,?,?,'')");
    tx(() => HYPOTHESES.forEach(h => ins.run(...h)));
  }

  const qc = db.prepare('SELECT COUNT(*) AS c FROM questions').get().c;
  if (!qc) {
    const questions = [
      {id:'U1',hyps:['H2a','H2b'],task:'Reikšmių palyginimas',a:'Stulpelinė',b:'Skritulinė',text:'Kuri kategorija turi didžiausią reikšmę?',format:'Vienas pasirinkimas',options:['A','B','C','D'],correct:['D'],chart:'bar'},
      {id:'U2',hyps:['H2a','H2b'],task:'Reikšmių palyginimas',a:'Stulpelinė',b:'Skritulinė',text:'Kurių dviejų kategorijų reikšmės panašiausios?',format:'Vienas pasirinkimas',options:['A ir B','B ir C','A ir D','C ir D'],correct:['B ir C'],chart:'bar'},
      {id:'U3',hyps:['H1'],task:'Laiko eiga',a:'Linijinė',b:'Stulpelinė',text:'Kuriais metais rodiklis buvo didžiausias?',format:'Vienas pasirinkimas',options:['2019','2020','2021','2022','2023'],correct:['2023'],chart:'line'},
      {id:'U4',hyps:['H1'],task:'Tendencijų nustatymas',a:'Linijinė',b:'Stulpelinė',text:'Kokia bendra tendencija pateiktu laikotarpiu?',format:'Vienas pasirinkimas',options:['Didėjanti','Mažėjanti','Stabili','Ciklinė'],correct:['Didėjanti'],chart:'line'},
      {id:'U5',hyps:['H3'],task:'Proporcijų vertinimas',a:'Skritulinė',b:'Stulpelinė',text:'Kuri kategorija sudaro didžiausią visumos dalį?',format:'Vienas pasirinkimas',options:['A','B','C','D'],correct:['A'],chart:'pie'},
      {id:'U6',hyps:['H3'],task:'Proporcijų vertinimas',a:'Skritulinė',b:'Pareto',text:'Kokią visumos dalį procentais sudaro kategorija B?',format:'Skaitinis atsakymas',options:['25'],correct:['25'],chart:'pie'},
      {id:'U7',hyps:['H4'],task:'Ryšio nustatymas',a:'Sklaidos',b:'Histograma',text:'Ar didėjant X didėja Y?',format:'Taip / Ne',options:['Taip','Ne'],correct:['Taip'],chart:'scatter'},
      {id:'U8',hyps:['H4'],task:'Ryšio nustatymas',a:'Sklaidos',b:'Histograma',text:'Ar diagramoje matomas išskirtinis taškas?',format:'Taip / Ne',options:['Taip','Ne'],correct:['Taip'],chart:'scatter'},
      {id:'U9',hyps:['H5a','H5b'],task:'Pateikimo būdas',a:'Su reikšmių žymomis',b:'Be reikšmių žymų',text:'Kokia kategorijos B reikšmė?',format:'Skaitinis atsakymas',options:['72'],correct:['72'],chart:'barlabels'},
      {id:'U10',hyps:['H5a','H5b'],task:'Pateikimo būdas',a:'Kontrastingos spalvos',b:'Mažesnio kontrasto spalvos',text:'Kurios grupės pažymėtos mažesnio kontrasto spalva?',format:'Keli pasirinkimai',options:['A','B','C','D'],correct:['B','D'],chart:'contrast'}
    ];
    const iq = db.prepare('INSERT INTO questions(id,task_type,variant_a,variant_b,text,answer_format,status,chart_type) VALUES(?,?,?,?,?,?,?,?)');
    const io = db.prepare('INSERT INTO question_options(question_id,option_text,is_correct,position) VALUES(?,?,?,?)');
    const ih = db.prepare('INSERT INTO question_hypotheses(question_id,hypothesis_code) VALUES(?,?)');
    tx(() => questions.forEach(q => {
      iq.run(q.id,q.task,q.a,q.b,q.text,q.format,'Aktyvus',q.chart);
      q.options.forEach((o,i)=>io.run(q.id,o,q.correct.includes(o)?1:0,i));
      q.hyps.forEach(h=>ih.run(q.id,h));
    }));
  }

  const ec = db.prepare('SELECT COUNT(*) AS c FROM experiments').get().c;
  if (!ec) {
    tx(() => {
      const r = db.prepare('INSERT INTO experiments(title,description,status,order_mode) VALUES(?,?,?,?)')
        .run('Diagramos tipo ir užduoties atitikties tyrimas','Pagrindinis tyrimas, apimantis H1-H7 hipotezes ir U1-U10 užduotis.','Aktyvus','Atsitiktinė');
      const eid = Number(r.lastInsertRowid);
      const eq = db.prepare('INSERT INTO experiment_questions(experiment_id,question_id,position) VALUES(?,?,?)');
      for (let i=1;i<=10;i++) eq.run(eid, `U${i}`, i-1);
      const eh = db.prepare('INSERT INTO experiment_hypotheses(experiment_id,hypothesis_code) VALUES(?,?)');
      ['H1','H2a','H2b','H3','H4','H5a','H5b','H6','H7a','H7b','H7c'].forEach(h=>eh.run(eid,h));
    });
  }
}

seed();

// Hipotezių sinchronizavimas jau veikiančioje DB.
// 1) Trūkstamos hipotezės (pvz., H8a–H10c) pridedamos ir susiejamos su dabartiniais eksperimentais E1–E4.
// 2) Vieną kartą (migracija „hypotheses_2026_12“): H0, H1 ir kintamieji atnaujinami pagal HYPOTHESES,
//    o anksčiau įrašytos rekomendacijos išvalomos (versijų istorija lieka). Vėlesni tyrėjo pakeitimai neperrašomi.
db.exec('CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)');
function syncHypotheses() {
  const exists = db.prepare('SELECT 1 FROM hypotheses WHERE code=?');
  const missing = HYPOTHESES.filter(h => !exists.get(h[0]));
  const ins = db.prepare("INSERT INTO hypotheses(code,h0,h1,dependent_variable,independent_variable,recommendation) VALUES(?,?,?,?,?,'')");
  const link = db.prepare('INSERT OR IGNORE INTO experiment_hypotheses(experiment_id,hypothesis_code) VALUES(?,?)');
  const experimentIds = db.prepare("SELECT id FROM experiments WHERE code IN ('E1','E2','E3','E4')").all().map(e => e.id);
  const migration = 'hypotheses_2026_12';
  const applied = !!db.prepare('SELECT 1 FROM migrations WHERE name=?').get(migration);
  if (!missing.length && applied) return;
  const upd = db.prepare("UPDATE hypotheses SET h0=?,h1=?,dependent_variable=?,independent_variable=?,recommendation='',updated_at=CURRENT_TIMESTAMP WHERE code=?");
  tx(() => {
    missing.forEach(h => { ins.run(...h); experimentIds.forEach(id => link.run(id, h[0])); });
    if (!applied) {
      db.exec("UPDATE hypotheses SET recommendation=''");
      HYPOTHESES.forEach(([code, h0, h1, dep, ind]) => upd.run(h0, h1, dep, ind, code));
      db.prepare('INSERT INTO migrations(name) VALUES(?)').run(migration);
    }
  });
}
syncHypotheses();

// Eksperimentų rinkiniai iš seed/eksperimentai.json. Importuojama tik tai, ko DB dar nėra
// (klausimai – pagal ID, eksperimentai – pagal kodą), todėl tyrėjo pakeitimai neperrašomi.
// Kai rinkinio versija naujesnė, ankstesnės versijos eksperimentai sustabdomi ir pervadinami
// (pvz., E1 → E1-v1), kad jų sesijos ir rezultatai liktų atskirai nuo naujų.
function importSeedExperiments() {
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), 'seed', 'eksperimentai.json');
  if (!fs.existsSync(file)) return;
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const hypothesisCodes = new Set(db.prepare('SELECT code FROM hypotheses').all().map(h => h.code));
  const version = Number(data.version) || 1, newIds = new Set((data.questions || []).map(q => q.id));
  const createdCodes = [];
  tx(() => {
    for (const e of data.experiments || []) {
      const old = db.prepare('SELECT * FROM experiments WHERE code=?').get(e.code);
      if (!old || (old.seed_version || 1) >= version) continue;
      const v = old.seed_version || 1;
      db.prepare("UPDATE experiments SET code=?,title=?,status='Sustabdytas',updated_at=CURRENT_TIMESTAMP WHERE id=?").run(`${e.code}-v${v}`, `${old.title} (senoji versija v${v})`, old.id);
      const oldIds = db.prepare('SELECT question_id FROM experiment_questions WHERE experiment_id=?').all(old.id).map(r => r.question_id).filter(id => !newIds.has(id));
      oldIds.forEach(id => db.prepare("UPDATE questions SET status='Neaktyvus' WHERE id=?").run(id));
    }
    for (const q of data.questions || []) {
      if (db.prepare('SELECT 1 FROM questions WHERE id=?').get(q.id)) continue;
      db.prepare('INSERT INTO questions(id,task_type,variant_a,variant_b,text,answer_format,status,chart_type,image_data,variant,tolerance,source,text_en,image_en,level) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(q.id, q.task, q.a, q.b, q.text, q.format, 'Aktyvus', q.chart || 'bar', q.image || '', q.variant || '', q.tolerance ?? null, q.source || '', q.textEn || '', q.imageEn || '', q.level || '');
      const io = db.prepare('INSERT INTO question_options(question_id,option_text,is_correct,position,option_text_en) VALUES(?,?,?,?,?)');
      q.options.forEach((o, i) => io.run(q.id, o, q.correct.includes(o) ? 1 : 0, i, q.optionsEn?.[i] || ''));
      const ih = db.prepare('INSERT INTO question_hypotheses(question_id,hypothesis_code) VALUES(?,?)');
      (q.hyps || []).filter(h => hypothesisCodes.has(h)).forEach(h => ih.run(q.id, h));
    }
    for (const e of data.experiments || []) {
      if (db.prepare('SELECT 1 FROM experiments WHERE code=?').get(e.code)) continue;
      const id = Number(db.prepare('INSERT INTO experiments(title,description,status,order_mode,code,seed_version) VALUES(?,?,?,?,?,?)')
        .run(e.title, e.desc, 'Aktyvus', e.order || 'Atsitiktinė', e.code, version).lastInsertRowid);
      const iq = db.prepare('INSERT INTO experiment_questions(experiment_id,question_id,position) VALUES(?,?,?)');
      e.questions.forEach((qid, i) => iq.run(id, qid, i));
      const ih = db.prepare('INSERT INTO experiment_hypotheses(experiment_id,hypothesis_code) VALUES(?,?)');
      (e.hyps || []).filter(h => hypothesisCodes.has(h)).forEach(h => ih.run(id, h));
      createdCodes.push(e.code);
    }
    // Pirmą kartą sukūrus rinkinius, sustabdomi kiti (pvz., prototipo) aktyvūs eksperimentai.
    if (createdCodes.length) {
      const codes = (data.experiments || []).map(e => e.code);
      db.prepare(`UPDATE experiments SET status='Sustabdytas' WHERE status='Aktyvus' AND COALESCE(code,'') NOT IN (${codes.map(() => '?').join(',')})`).run(...codes);
    }
  });
}
importSeedExperiments();

// Ryšio krypties klausimų atsakymų variantai supaprastinti į „Teigiamas / Neigiamas / Ryšio nėra“.
// Jau esančioje DB keičiami tik tie klausimai, kurių variantai vis dar seni (tyrėjo pakeitimai neliečiami).
// Anksčiau pateikti dalyvių atsakymai lieka tokie, kokie buvo.
function migrateRelationshipOptions() {
  const OLD = ['Stiprus teigiamas', 'Silpnas teigiamas', 'Ryšio nėra', 'Neigiamas'];
  const NEW = [['Teigiamas', 'Positive', 1], ['Neigiamas', 'Negative', 0], ['Ryšio nėra', 'No relationship', 0]];
  tx(() => {
    for (const { id } of db.prepare("SELECT id FROM questions WHERE id IN ('E3-04A','E3-04B')").all()) {
      const cur = db.prepare('SELECT option_text FROM question_options WHERE question_id=? ORDER BY position,id').all(id).map(o => o.option_text);
      if (cur.join('|') !== OLD.join('|')) continue;
      db.prepare('DELETE FROM question_options WHERE question_id=?').run(id);
      const io = db.prepare('INSERT INTO question_options(question_id,option_text,is_correct,position,option_text_en) VALUES(?,?,?,?,?)');
      NEW.forEach(([lt, en, ok], i) => io.run(id, lt, ok, i, en));
    }
  });
}
migrateRelationshipOptions();

export function questionToObject(row, includeCorrect = true) {
  const options = db.prepare('SELECT option_text,option_text_en,is_correct FROM question_options WHERE question_id=? ORDER BY position,id').all(row.id);
  const hyps = db.prepare('SELECT hypothesis_code FROM question_hypotheses WHERE question_id=? ORDER BY CAST(substr(hypothesis_code,2) AS INTEGER),hypothesis_code').all(row.id).map(x=>x.hypothesis_code);
  const obj = {
    id: row.id,
    hyp: hyps.join('/'),
    hyps,
    task: row.task_type,
    a: row.variant_a,
    b: row.variant_b,
    text: row.text,
    format: row.answer_format,
    options: options.map(x=>x.option_text),
    optionsEn: options.map(x=>x.option_text_en || ''),
    textEn: row.text_en || '',
    imageEn: row.image_en || '',
    status: row.status,
    chart: row.chart_type,
    image: row.image_data || '',
    variant: row.variant || '',
    level: row.level || '',
    tolerance: row.tolerance ?? null,
    source: row.source || ''
  };
  if (includeCorrect) {
    obj.correct = options.filter(x=>x.is_correct).map(x=>x.option_text);
    obj.answer = obj.correct.join(', ');
  }
  return obj;
}

export function getExperimentObject(row) {
  const questions = db.prepare('SELECT question_id FROM experiment_questions WHERE experiment_id=? ORDER BY position').all(row.id).map(x=>x.question_id);
  const hyps = db.prepare('SELECT hypothesis_code FROM experiment_hypotheses WHERE experiment_id=? ORDER BY CAST(substr(hypothesis_code,2) AS INTEGER),hypothesis_code').all(row.id).map(x=>x.hypothesis_code);
  return { id: row.id, code: row.code || '', title: row.title, desc: row.description, status: row.status, order: row.order_mode, questions, hyps };
}

export function replaceQuestionRelations(questionId, options, correct, hyps, optionsEn = []) {
  tx(() => {
    db.prepare('DELETE FROM question_options WHERE question_id=?').run(questionId);
    db.prepare('DELETE FROM question_hypotheses WHERE question_id=?').run(questionId);
    const io = db.prepare('INSERT INTO question_options(question_id,option_text,is_correct,position,option_text_en) VALUES(?,?,?,?,?)');
    options.forEach((o,i)=>io.run(questionId,o,correct.includes(o)?1:0,i,String(optionsEn[i]||'').trim()));
    const ih = db.prepare('INSERT INTO question_hypotheses(question_id,hypothesis_code) VALUES(?,?)');
    hyps.forEach(h=>ih.run(questionId,h));
  });
}

export function replaceExperimentRelations(experimentId, questions, hyps) {
  tx(() => {
    db.prepare('DELETE FROM experiment_questions WHERE experiment_id=?').run(experimentId);
    db.prepare('DELETE FROM experiment_hypotheses WHERE experiment_id=?').run(experimentId);
    const iq = db.prepare('INSERT INTO experiment_questions(experiment_id,question_id,position) VALUES(?,?,?)');
    questions.forEach((q,i)=>iq.run(experimentId,q,i));
    const ih = db.prepare('INSERT INTO experiment_hypotheses(experiment_id,hypothesis_code) VALUES(?,?)');
    hyps.forEach(h=>ih.run(experimentId,h));
  });
}
