import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { db, parseJSON, questionToObject, getExperimentObject, replaceQuestionRelations, replaceExperimentRelations, verifyPassword, adminSetup } from './db.js';
import { getSettings, saveSettings, publicSettings, sessionProfile, optionLabel, EDITABLE_TEXT_FIELDS, PROFILE_ROLES, LANGUAGES } from './settings.js';
import { analyzeExperiment, analysisExperiments, analyzeOverall } from './analysis.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT || 8000);
const authSessions = new Map();

const text = v => String(v ?? '').trim();
const arr = v => Array.isArray(v) ? v.map(x=>String(x).trim()).filter(Boolean) : [];
const nowIso = () => new Date().toISOString();
function shuffle(a){ const x=[...a]; for(let i=x.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1)); [x[i],x[j]]=[x[j],x[i]]; } return x; }
function normalizedAnswer(a){ return (Array.isArray(a)?a:[a]).map(v=>String(v).trim()).filter(Boolean).sort(); }
function isCorrectAnswer(q, answer){
  const expected=q.correct||[], got=normalizedAnswer(answer);
  if(q.format==='Skaitinis atsakymas'){
    const toNum=v=>Number(String(v??'').replace(/\s/g,'').replace(',','.')),a=toNum(got[0]),b=toNum(expected[0]),tol=Math.abs(Number(q.tolerance)||0);
    return Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=tol+1e-9;
  }
  const exp=[...expected].map(String).sort();
  return got.length===exp.length&&got.every((v,i)=>v===exp[i]);
}
const LEVELS=['Lengvas','Vidutinis','Sunkus'];
function levelOf(q){ const v=text(q.level); return LEVELS.includes(v)?v:''; }
function variantOf(q){ const v=text(q.variant).toUpperCase(); return v==='A'||v==='B'?v:''; }
function toleranceOf(q){ const n=Number(String(q.tolerance??'').replace(',','.')); return String(q.tolerance??'').trim()!==''&&Number.isFinite(n)?Math.abs(n):null; }
function experimentQuestionIds(experimentId,group){ return db.prepare("SELECT q.id FROM experiment_questions eq JOIN questions q ON q.id=eq.question_id WHERE eq.experiment_id=? AND q.status='Aktyvus' AND (q.variant='' OR q.variant=?) ORDER BY eq.position").all(experimentId,group).map(x=>x.id); }
// Dalyvis priskiriamas aktyviam eksperimentui ir grupei, kuriuose iki šiol mažiausiai dalyvių (lygybės atveju – atsitiktinai).
function assignExperiment(excludeIds=[]){
  const cells=[];
  for(const exp of db.prepare("SELECT * FROM experiments WHERE status='Aktyvus'").all()){
    if(excludeIds.includes(exp.id))continue;
    const hasVariants=!!db.prepare("SELECT 1 FROM experiment_questions eq JOIN questions q ON q.id=eq.question_id WHERE eq.experiment_id=? AND q.status='Aktyvus' AND q.variant<>'' LIMIT 1").get(exp.id);
    for(const group of hasVariants?['A','B']:['']){
      if(!experimentQuestionIds(exp.id,group).length)continue;
      cells.push({exp,group,n:db.prepare('SELECT COUNT(*) c FROM participant_sessions WHERE experiment_id=? AND group_label=?').get(exp.id,group).c});
    }
  }
  if(!cells.length)throw httpError(404,'Šiuo metu nėra aktyvaus eksperimento.');
  const min=Math.min(...cells.map(c=>c.n)),pool=cells.filter(c=>c.n===min);
  return pool[Math.floor(Math.random()*pool.length)];
}
// Dalyviui: klausimas pasirinkta kalba. Atsakymo reikšmė visada lietuviškas variantas (pagal jį tikrinamas teisingumas).
// Eksperimentai, kuriuos dalyvis jau pradėjo (visos to paties dalyvio sesijos).
function participantExperimentIds(s){ return s.participant_id?db.prepare('SELECT DISTINCT experiment_id FROM participant_sessions WHERE participant_id=?').all(s.participant_id).map(r=>r.experiment_id):[s.experiment_id]; }
function hasAnotherExperiment(s){ try{assignExperiment(participantExperimentIds(s));return true}catch{return false} }
function createSession({exp,group,lang,profile,device,ua,participantId,label}){
  let ids=experimentQuestionIds(exp.id,group);if(exp.order_mode==='Atsitiktinė')ids=shuffle(ids);
  const id=crypto.randomUUID();
  db.prepare('INSERT INTO participant_sessions(id,experiment_id,participant_label,device_type,group_label,language,profile_json,status,question_order_json,started_at,user_agent,participant_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(id,exp.id,label,device,group,lang,JSON.stringify(profile),'Vykdoma',JSON.stringify(ids),nowIso(),ua,participantId);
  return {sessionId:id,questions:ids.map(qid=>publicQuestion(questionToObject(db.prepare('SELECT * FROM questions WHERE id=?').get(qid),true),lang))};
}
function publicQuestion(q,lang='lt'){ const en=lang==='en'; return {id:q.id,format:q.format,chart:q.chart,image:(en&&q.imageEn)||q.image,text:(en&&q.textEn)||q.text,options:q.options.map((o,i)=>({value:o,label:(en&&q.optionsEn?.[i])||o}))}; }
const langOf=v=>LANGUAGES.includes(v)?v:'lt';

function cookies(req){
  return Object.fromEntries((req.headers.cookie||'').split(';').map(x=>x.trim()).filter(Boolean).map(x=>{const i=x.indexOf('=');return [decodeURIComponent(x.slice(0,i)),decodeURIComponent(x.slice(i+1))]}));
}
function currentUser(req){
  const sid=cookies(req).sid, entry=sid&&authSessions.get(sid);
  if(!entry) return null;
  if(entry.expires<Date.now()){authSessions.delete(sid);return null;}
  entry.expires=Date.now()+8*60*60*1000;
  return entry.user;
}
function requireAdmin(req){ const u=currentUser(req); if(!u) throw httpError(401,'Neautorizuota'); return u; }
function httpError(status,message){ const e=new Error(message); e.status=status; return e; }

function json(res,status,data,headers={}){
  const body=JSON.stringify(data);
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Content-Length':Buffer.byteLength(body),...headers});res.end(body);
}
function sendText(res,status,body,type='text/plain; charset=utf-8',headers={}){
  res.writeHead(status,{'Content-Type':type,'Content-Length':Buffer.byteLength(body),...headers});res.end(body);
}
async function bodyJson(req){
  const chunks=[]; let size=0; const limit=16*1024*1024;
  for await (const chunk of req){ size+=chunk.length; if(size>limit) throw httpError(413,'Užklausa per didelė.'); chunks.push(chunk); }
  if(!chunks.length) return {};
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{throw httpError(400,'Neteisingas JSON formatas.');}
}
function match(pathname,pattern){
  const names=[];
  const regex=new RegExp('^'+pattern.replace(/:[^/]+/g,m=>{names.push(m.slice(1));return '([^/]+)'})+'$');
  const m=pathname.match(regex); if(!m)return null;
  return Object.fromEntries(names.map((n,i)=>[n,decodeURIComponent(m[i+1])]));
}

async function api(req,res,pathname){
  const method=req.method||'GET';
  let params;

  if(pathname==='/api/login'&&method==='POST'){
    const b=await bodyJson(req), email=text(b.email).toLowerCase(), password=String(b.password||'');
    const user=db.prepare('SELECT * FROM users WHERE lower(email)=?').get(email);
    if(!user||!verifyPassword(password,user.password_hash)) throw httpError(401,'Neteisingas el. paštas arba slaptažodis.');
    const sid=crypto.randomBytes(32).toString('hex'), publicUser={id:user.id,email:user.email,role:user.role};
    authSessions.set(sid,{user:publicUser,expires:Date.now()+8*60*60*1000});
    return json(res,200,{user:publicUser},{'Set-Cookie':`sid=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=28800`});
  }
  if(pathname==='/api/logout'&&method==='POST'){
    const sid=cookies(req).sid;if(sid)authSessions.delete(sid);
    return json(res,200,{ok:true},{'Set-Cookie':'sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'});
  }
  if(pathname==='/api/me'&&method==='GET'){
    const user=requireAdmin(req);return json(res,200,{user});
  }
  if(pathname==='/api/recover'&&method==='POST') return json(res,200,{ok:true,message:'Prototipe el. laiškas nesiunčiamas. Kreipkitės į sistemos administratorių.'});

  if(pathname==='/api/admin/dashboard'&&method==='GET'){
    requireAdmin(req);
    const active=db.prepare("SELECT COUNT(*) c FROM experiments WHERE status='Aktyvus'").get().c;
    const sessions=db.prepare('SELECT COUNT(*) c FROM participant_sessions').get().c;
    const completed=db.prepare("SELECT COUNT(*) c FROM participant_sessions WHERE status='Užbaigta'").get().c;
    const questions=db.prepare('SELECT COUNT(*) c FROM questions').get().c;
    const ans=db.prepare('SELECT COUNT(*) n, COALESCE(SUM(is_correct),0) correct FROM answers').get();
    return json(res,200,{activeExperiments:active,sessions,completedSessions:completed,questions,accuracy:ans.n?Math.round(ans.correct*100/ans.n):0});
  }

  if(pathname==='/api/admin/questions'&&method==='GET'){
    requireAdmin(req);return json(res,200,db.prepare('SELECT * FROM questions ORDER BY id').all().map(r=>questionToObject(r,true)));
  }
  if(pathname==='/api/admin/questions'&&method==='POST'){
    requireAdmin(req);const q=await bodyJson(req);const id=text(q.id),questionText=text(q.text),format=text(q.format),options=arr(q.options),correct=arr(q.correct),hyps=arr(q.hyps?.length?q.hyps:(q.hyp?String(q.hyp).split('/'):[]));
    if(!id||!questionText||!format||!text(q.task)||!levelOf(q)||!hyps.length||!q.image)throw httpError(400,'Trūksta privalomų klausimo laukų.');
    if(format!=='Skaitinis atsakymas'&&options.length<2)throw httpError(400,'Reikia bent dviejų atsakymo variantų.');
    if(!correct.length)throw httpError(400,'Pažymėkite teisingą atsakymą.');
    if(format==='Vienas pasirinkimas'&&correct.length!==1)throw httpError(400,'Vienam pasirinkimui turi būti vienas teisingas atsakymas.');
    try{
      db.prepare('INSERT INTO questions(id,task_type,variant_a,variant_b,text,answer_format,status,chart_type,image_data,variant,tolerance,source,text_en,image_en,level) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,text(q.task),text(q.a),text(q.b),questionText,format,text(q.status)||'Aktyvus',text(q.chart)||'bar',String(q.image||''),variantOf(q),toleranceOf(q),text(q.source),text(q.textEn),String(q.imageEn||''),levelOf(q));
      replaceQuestionRelations(id,format==='Skaitinis atsakymas'?correct:options,correct,hyps,arr(q.optionsEn));
    }catch(e){throw httpError(400,e.message.includes('UNIQUE')?'Toks klausimo kodas jau egzistuoja.':e.message)}
    return json(res,201,questionToObject(db.prepare('SELECT * FROM questions WHERE id=?').get(id),true));
  }
  if((params=match(pathname,'/api/admin/questions/:id'))&&method==='PUT'){
    requireAdmin(req);const q=await bodyJson(req),id=params.id,format=text(q.format),options=arr(q.options),correct=arr(q.correct),hyps=arr(q.hyps?.length?q.hyps:(q.hyp?String(q.hyp).split('/'):[]));
    if(!text(q.text)||!format||!correct.length||!text(q.task)||!levelOf(q)||!hyps.length||!q.image)throw httpError(400,'Trūksta privalomų laukų.');
    db.prepare('UPDATE questions SET task_type=?,variant_a=?,variant_b=?,text=?,answer_format=?,status=?,chart_type=?,image_data=?,variant=?,tolerance=?,source=?,text_en=?,image_en=?,level=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(text(q.task),text(q.a),text(q.b),text(q.text),format,text(q.status)||'Aktyvus',text(q.chart)||'bar',String(q.image||''),variantOf(q),toleranceOf(q),text(q.source),text(q.textEn),String(q.imageEn||''),levelOf(q),id);
    replaceQuestionRelations(id,format==='Skaitinis atsakymas'?correct:options,correct,hyps,arr(q.optionsEn));
    return json(res,200,questionToObject(db.prepare('SELECT * FROM questions WHERE id=?').get(id),true));
  }
  if((params=match(pathname,'/api/admin/questions/:id'))&&method==='DELETE'){
    requireAdmin(req);try{db.prepare('DELETE FROM questions WHERE id=?').run(params.id)}catch{throw httpError(409,'Klausimas jau naudojamas eksperimente arba sesijose, todėl jo šalinti negalima. Pakeiskite būseną į „Neaktyvus“.')}return json(res,200,{ok:true});
  }

  if(pathname==='/api/admin/hypotheses'&&method==='GET'){
    requireAdmin(req);const rows=db.prepare('SELECT * FROM hypotheses ORDER BY CAST(substr(code,2) AS INTEGER),code').all();return json(res,200,rows.map(h=>({code:h.code,h0:h.h0,h1:h.h1,dep:h.dependent_variable,ind:h.independent_variable,rec:h.recommendation})));
  }
  if(pathname==='/api/admin/hypotheses'&&method==='POST'){
    requireAdmin(req);const h=await bodyJson(req),code=text(h.code);if(!code||!text(h.h0)||!text(h.h1))throw httpError(400,'Nurodykite kodą, H0 ir H1.');
    try{db.prepare('INSERT INTO hypotheses(code,h0,h1,dependent_variable,independent_variable,recommendation) VALUES(?,?,?,?,?,?)').run(code,text(h.h0),text(h.h1),text(h.dep),text(h.ind),text(h.rec));if(text(h.rec))db.prepare('INSERT INTO recommendation_versions(hypothesis_code,recommendation,version) VALUES(?,?,1)').run(code,text(h.rec));}catch(e){throw httpError(400,e.message.includes('UNIQUE')?'Toks hipotezės kodas jau egzistuoja.':e.message)}return json(res,201,{ok:true});
  }
  if((params=match(pathname,'/api/admin/hypotheses/:code/history'))&&method==='GET'){
    requireAdmin(req);return json(res,200,db.prepare('SELECT version,recommendation,created_at FROM recommendation_versions WHERE hypothesis_code=? ORDER BY version DESC').all(params.code));
  }
  if((params=match(pathname,'/api/admin/hypotheses/:code'))&&method==='PUT'){
    requireAdmin(req);const h=await bodyJson(req),old=db.prepare('SELECT * FROM hypotheses WHERE code=?').get(params.code);if(!old)throw httpError(404,'Hipotezė nerasta.');const rec=text(h.rec);
    db.prepare('UPDATE hypotheses SET h0=?,h1=?,dependent_variable=?,independent_variable=?,recommendation=?,updated_at=CURRENT_TIMESTAMP WHERE code=?').run(text(h.h0),text(h.h1),text(h.dep),text(h.ind),rec,params.code);
    if(rec&&rec!==old.recommendation){const v=db.prepare('SELECT COALESCE(MAX(version),0)+1 v FROM recommendation_versions WHERE hypothesis_code=?').get(params.code).v;db.prepare('INSERT INTO recommendation_versions(hypothesis_code,recommendation,version) VALUES(?,?,?)').run(params.code,rec,v)}return json(res,200,{ok:true});
  }

  if(pathname==='/api/admin/experiments'&&method==='GET'){
    requireAdmin(req);return json(res,200,db.prepare('SELECT * FROM experiments ORDER BY id DESC').all().map(getExperimentObject));
  }
  if(pathname==='/api/admin/experiments'&&method==='POST'){
    requireAdmin(req);const x=await bodyJson(req);if(!text(x.title)||!text(x.desc)||!arr(x.questions).length||!arr(x.hyps).length)throw httpError(400,'Užpildykite privalomus eksperimento laukus (pavadinimas, aprašas, klausimai, hipotezės).');const r=db.prepare('INSERT INTO experiments(title,description,status,order_mode) VALUES(?,?,?,?)').run(text(x.title),text(x.desc),text(x.status)||'Juodraštis',text(x.order)||'Atsitiktinė');const id=Number(r.lastInsertRowid);replaceExperimentRelations(id,arr(x.questions),arr(x.hyps));return json(res,201,getExperimentObject(db.prepare('SELECT * FROM experiments WHERE id=?').get(id)));
  }
  if((params=match(pathname,'/api/admin/experiments/:id/status'))&&method==='PATCH'){
    requireAdmin(req);const b=await bodyJson(req),id=Number(params.id),status=text(b.status);db.prepare('UPDATE experiments SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(status,id);return json(res,200,{ok:true});
  }
  if((params=match(pathname,'/api/admin/experiments/:id'))&&method==='PUT'){
    requireAdmin(req);const x=await bodyJson(req),id=Number(params.id);if(!text(x.title)||!text(x.desc)||!arr(x.questions).length||!arr(x.hyps).length)throw httpError(400,'Užpildykite privalomus eksperimento laukus (pavadinimas, aprašas, klausimai, hipotezės).');db.prepare('UPDATE experiments SET title=?,description=?,status=?,order_mode=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(text(x.title),text(x.desc),text(x.status)||'Juodraštis',text(x.order)||'Atsitiktinė',id);replaceExperimentRelations(id,arr(x.questions),arr(x.hyps));return json(res,200,getExperimentObject(db.prepare('SELECT * FROM experiments WHERE id=?').get(id)));
  }

  if(pathname==='/api/admin/sessions'&&method==='GET'){
    requireAdmin(req);const rows=db.prepare(`SELECT s.*,e.title experiment_title,(SELECT COUNT(*) FROM answers a WHERE a.session_id=s.id) answered,(SELECT COALESCE(SUM(is_correct),0) FROM answers a WHERE a.session_id=s.id) correct,(SELECT COALESCE(AVG(elapsed_seconds),0) FROM answers a WHERE a.session_id=s.id) avg_time FROM participant_sessions s JOIN experiments e ON e.id=s.experiment_id ORDER BY s.started_at DESC`).all();return json(res,200,rows.map(r=>({...r,accuracy:r.answered?Math.round(r.correct*100/r.answered):0,avg_time:Number(r.avg_time||0).toFixed(2)})));
  }
  if((params=match(pathname,'/api/admin/sessions/:id'))&&method==='GET'){
    requireAdmin(req);const s=db.prepare('SELECT s.*,e.title experiment_title FROM participant_sessions s JOIN experiments e ON e.id=s.experiment_id WHERE s.id=?').get(params.id);if(!s)throw httpError(404,'Sesija nerasta.');const order=parseJSON(s.question_order_json,[]),answers=db.prepare('SELECT * FROM answers WHERE session_id=?').all(s.id),amap=new Map(answers.map(a=>[a.question_id,a]));const questions=order.map(id=>{const row=db.prepare('SELECT * FROM questions WHERE id=?').get(id);if(!row)return null;const q=questionToObject(row,true),a=amap.get(id);return {...q,response:a?{answer:parseJSON(a.answer_json,[]),isCorrect:!!a.is_correct,elapsedSeconds:a.elapsed_seconds,clarity:a.clarity,appeal:a.appeal,difficulty:a.difficulty}:null}}).filter(Boolean);const answersProfile=sessionProfile(s),st=getSettings(),sessionRatings=parseJSON(s.ratings_json,{})||{};return json(res,200,{session:s,questions,ratings:st.ratingQuestions.map(q=>({title:q.title.lt,value:sessionRatings[q.key]??null,cannotAnswer:q.key in sessionRatings&&sessionRatings[q.key]===null})),gaveUp:s.gave_up?{at:s.gave_up_at,questionId:s.gave_up_question_id,elapsedSeconds:s.gave_up_elapsed_seconds,answer:parseJSON(s.gave_up_answer_json,null),answered:answers.length,total:order.length}:null,profile:st.profileQuestions.map(p=>{const v=answersProfile[p.key]||'';return {title:p.title.lt,value:p.type==='scale'&&v?`${v} / 5`:optionLabel(p,v)}})});
  }

  if(pathname==='/api/admin/settings'&&method==='GET'){
    requireAdmin(req);return json(res,200,{settings:getSettings(),textFields:EDITABLE_TEXT_FIELDS,roles:PROFILE_ROLES,languages:LANGUAGES});
  }
  if(pathname==='/api/admin/settings'&&method==='PUT'){
    requireAdmin(req);const b=await bodyJson(req);try{return json(res,200,{settings:saveSettings(b)})}catch(e){throw httpError(400,e.message)}
  }
  if(pathname==='/api/admin/analysis'&&method==='GET'){
    requireAdmin(req);return json(res,200,analysisExperiments());
  }
  if(pathname==='/api/admin/analysis-overall'&&method==='GET'){
    requireAdmin(req);return json(res,200,analyzeOverall());
  }
  if((params=match(pathname,'/api/admin/analysis/:id'))&&method==='GET'){
    requireAdmin(req);const r=analyzeExperiment(Number(params.id));if(!r)throw httpError(404,'Eksperimentas nerastas.');return json(res,200,r);
  }
  if(pathname==='/api/admin/export.csv'&&method==='GET'){
    requireAdmin(req);const csvSettings=getSettings(),profileQs=csvSettings.profileQuestions,ratingQs=csvSettings.ratingQuestions;const rows=db.prepare(`SELECT s.participant_label participant,s.participant_id,s.id session_id,e.code experiment,s.group_label,s.language,s.device_type,s.profile_json,s.ratings_json,s.gender,s.age_group,s.field_area,s.viz_frequency,s.analysis_experience,s.gave_up,s.gave_up_question_id,s.gave_up_elapsed_seconds,s.gave_up_answer_json,s.question_order_json,(SELECT COUNT(*) FROM answers x WHERE x.session_id=s.id) questions_answered,q.id question_id,q.level question_level,q.task_type,CASE q.variant WHEN 'A' THEN q.variant_a WHEN 'B' THEN q.variant_b ELSE '' END chart_type_seen,q.answer_format,a.answer_json,a.is_correct,a.elapsed_seconds,a.clarity,a.appeal,a.difficulty,a.submitted_at FROM participant_sessions s JOIN experiments e ON e.id=s.experiment_id LEFT JOIN answers a ON a.session_id=s.id LEFT JOIN questions q ON q.id=a.question_id WHERE a.id IS NOT NULL OR s.gave_up=1 ORDER BY s.started_at,q.id`).all();rows.forEach(r=>{const pr=sessionProfile(r),rt=parseJSON(r.ratings_json,{})||{};profileQs.forEach(p=>{r['profile_'+p.key]=optionLabel(p,pr[p.key]||'')});ratingQs.forEach(q=>{r['rating_'+q.key]=rt[q.key]??'';r['rating_'+q.key+'_cannot_answer']=q.key in rt?(rt[q.key]===null?1:0):''});r.cannot_answer=r.answer_json?(parseJSON(r.answer_json,[]).includes('Negaliu atsakyti')?1:0):'';r.gave_up=r.gave_up?1:0;r.questions_total=parseJSON(r.question_order_json,[]).length;r.gave_up_answer=r.gave_up_answer_json?parseJSON(r.gave_up_answer_json,[]).join(' | '):'';['clarity','appeal','difficulty'].forEach(k=>{if(!r[k])r[k]=''})});const headers=['participant','participant_id','session_id','experiment','group_label','language','device_type',...profileQs.map(p=>'profile_'+p.key),'question_id','question_level','task_type','chart_type_seen','answer_format','answer','is_correct','cannot_answer','elapsed_seconds','questions_total','questions_answered','gave_up','gave_up_question_id','gave_up_elapsed_seconds','gave_up_answer',...ratingQs.flatMap(q=>['rating_'+q.key,'rating_'+q.key+'_cannot_answer']),'clarity','appeal','difficulty','submitted_at'];const csvEsc=v=>'"'+String(v??'').replaceAll('"','""')+'"';const csv='\ufeff'+[headers.map(csvEsc).join(','),...rows.map(r=>headers.map(h=>csvEsc(h==='answer'?parseJSON(r.answer_json,[]).join(' | '):r[h])).join(','))].join('\n');return sendText(res,200,csv,'text/csv; charset=utf-8',{'Content-Disposition':'attachment; filename="eksperimento_rezultatai.csv"'});
  }

  if(pathname==='/api/public/settings'&&method==='GET') return json(res,200,publicSettings());
  if(pathname==='/api/public/start'&&method==='POST'){
    const b=await bodyJson(req),lang=langOf(b.language),settings=getSettings(),input=b.profile||{},profile={};for(const p of settings.profileQuestions){const v=text(input[p.key]);if(!p.options.some(o=>o.value===v))throw httpError(400,settings.texts[lang].requiredMissing);profile[p.key]=v}let assigned;try{assigned=assignExperiment()}catch(e){if(e.status===404)throw httpError(404,settings.texts[lang].noActiveExperiment);throw e}const {exp,group}=assigned;const n=db.prepare('SELECT COUNT(DISTINCT COALESCE(participant_id,id)) c FROM participant_sessions').get().c+1,ua=req.headers['user-agent']||'',device=text(b.device)||(/Mobi|Android|iPhone|iPad/i.test(ua)?'Mobilusis':'Kompiuteris');return json(res,201,createSession({exp,group,lang,profile,device,ua,participantId:crypto.randomUUID(),label:`Dalyvis #${n}`}));
  }
  if((params=match(pathname,'/api/public/sessions/:id/answer'))&&method==='POST'){
    const b=await bodyJson(req),s=db.prepare('SELECT * FROM participant_sessions WHERE id=?').get(params.id);if(!s)throw httpError(404,'Sesija nerasta.');if(s.status==='Užbaigta'||s.gave_up)throw httpError(409,'Sesija jau užbaigta.');const qid=text(b.questionId);if(!parseJSON(s.question_order_json,[]).includes(qid))throw httpError(400,'Klausimas nepriklauso šiai sesijai.');const row=db.prepare('SELECT * FROM questions WHERE id=?').get(qid),q=questionToObject(row,true),elapsed=Math.max(0,Math.round((Number(b.elapsedSeconds)||0)*100)/100),rating=v=>{const n=Number(v);return Number.isInteger(n)&&n>=1&&n<=5?n:0},clarity=rating(b.clarity),appeal=rating(b.appeal),difficulty=rating(b.difficulty);const correct=isCorrectAnswer(q,b.answer)?1:0;db.prepare('INSERT INTO answers(session_id,question_id,answer_json,is_correct,elapsed_seconds,clarity,appeal,difficulty) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(session_id,question_id) DO UPDATE SET answer_json=excluded.answer_json,is_correct=excluded.is_correct,elapsed_seconds=excluded.elapsed_seconds,clarity=excluded.clarity,appeal=excluded.appeal,difficulty=excluded.difficulty,submitted_at=CURRENT_TIMESTAMP').run(s.id,qid,JSON.stringify(normalizedAnswer(b.answer)),correct,elapsed,clarity,appeal,difficulty);return json(res,200,{ok:true});
  }
  // Kitas eksperimentas tam pačiam dalyviui: profilis, kalba ir įrenginys perimami iš baigtos sesijos.
  if((params=match(pathname,'/api/public/sessions/:id/next'))&&method==='POST'){
    const s=db.prepare('SELECT * FROM participant_sessions WHERE id=?').get(params.id);if(!s)throw httpError(404,'Sesija nerasta.');if(s.status!=='Užbaigta')throw httpError(409,'Pirmiausia užbaikite eksperimentą.');
    const lang=langOf(s.language);
    if(s.next_session_id){const n=db.prepare('SELECT * FROM participant_sessions WHERE id=?').get(s.next_session_id);if(n)return json(res,200,{sessionId:n.id,questions:parseJSON(n.question_order_json,[]).map(qid=>publicQuestion(questionToObject(db.prepare('SELECT * FROM questions WHERE id=?').get(qid),true),lang))})}
    let assigned;try{assigned=assignExperiment(participantExperimentIds(s))}catch(e){if(e.status===404)throw httpError(404,getSettings().texts[lang].noActiveExperiment);throw e}
    const participantId=s.participant_id||crypto.randomUUID();if(!s.participant_id)db.prepare('UPDATE participant_sessions SET participant_id=? WHERE id=?').run(participantId,s.id);
    const created=createSession({exp:assigned.exp,group:assigned.group,lang,profile:sessionProfile(s),device:s.device_type,ua:req.headers['user-agent']||s.user_agent||'',participantId,label:s.participant_label});
    db.prepare('UPDATE participant_sessions SET next_session_id=? WHERE id=?').run(created.sessionId,s.id);
    return json(res,201,created);
  }
  // „Pasiduodu“: iki šiol pateikti atsakymai lieka, pažymima, kuriame klausime pasiduota; toliau – vertinimai.
  if((params=match(pathname,'/api/public/sessions/:id/give-up'))&&method==='POST'){
    const b=await bodyJson(req),s=db.prepare('SELECT * FROM participant_sessions WHERE id=?').get(params.id);if(!s)throw httpError(404,'Sesija nerasta.');if(s.status==='Užbaigta')throw httpError(409,'Sesija jau užbaigta.');
    if(!s.gave_up){const qid=text(b.questionId),inSession=parseJSON(s.question_order_json,[]).includes(qid),elapsed=Math.max(0,Math.round((Number(b.elapsedSeconds)||0)*100)/100),partial=normalizedAnswer(b.answer??[]);
      db.prepare('UPDATE participant_sessions SET gave_up=1,gave_up_at=?,gave_up_question_id=?,gave_up_elapsed_seconds=?,gave_up_answer_json=? WHERE id=?').run(nowIso(),inSession?qid:null,inSession?elapsed:null,inSession&&partial.length?JSON.stringify(partial):null,s.id);}
    return json(res,200,{ok:true});
  }
  if((params=match(pathname,'/api/public/sessions/:id/complete'))&&method==='POST'){
    const s=db.prepare('SELECT * FROM participant_sessions WHERE id=?').get(params.id);if(!s)throw httpError(404,'Sesija nerasta.');const expected=parseJSON(s.question_order_json,[]).length,answered=db.prepare('SELECT COUNT(*) c FROM answers WHERE session_id=?').get(s.id).c;if(answered<expected&&!s.gave_up)throw httpError(400,`Atsakyta ${answered} iš ${expected} klausimų.`);const settings=getSettings(),b=await bodyJson(req),input=b.ratings||{},ratings={};for(const q of settings.ratingQuestions){if(!(q.key in input))throw httpError(400,settings.texts[langOf(s.language)].requiredMissing);if(input[q.key]===null){ratings[q.key]=null;continue}/* null – „Negaliu atsakyti“ */const v=Number(input[q.key]);if(!Number.isInteger(v)||v<1||v>5)throw httpError(400,settings.texts[langOf(s.language)].requiredMissing);ratings[q.key]=v}db.prepare("UPDATE participant_sessions SET status='Užbaigta',finished_at=?,ratings_json=? WHERE id=?").run(nowIso(),JSON.stringify(ratings),s.id);return json(res,200,{ok:true,anotherAvailable:hasAnotherExperiment(s)});
  }

  throw httpError(404,'API maršrutas nerastas.');
}

const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'application/javascript; charset=utf-8','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.svg':'image/svg+xml','.ico':'image/x-icon'};
function staticFile(res,pathname){
  let requested=pathname==='/'?'index.html':pathname==='/admin'?'admin.html':pathname.replace(/^\//,'');
  const file=path.resolve(publicDir,requested);if(!file.startsWith(path.resolve(publicDir)+path.sep)&&file!==path.resolve(publicDir,'index.html'))throw httpError(403,'Draudžiama.');
  if(!fs.existsSync(file)||!fs.statSync(file).isFile())throw httpError(404,'Failas nerastas.');
  const data=fs.readFileSync(file);res.writeHead(200,{'Content-Type':mime[path.extname(file).toLowerCase()]||'application/octet-stream','Content-Length':data.length,'Cache-Control':'no-store'});res.end(data);
}

const server=http.createServer(async(req,res)=>{
  try{
    const url=new URL(req.url||'/',`http://${req.headers.host||'localhost'}`),pathname=decodeURIComponent(url.pathname);
    if(pathname.startsWith('/api/')) return await api(req,res,pathname);
    return staticFile(res,pathname);
  }catch(e){
    console.error(e.status>=500||!e.status?e:'');
    if((req.url||'').startsWith('/api/'))return json(res,e.status||500,{error:e.status?e.message:'Serverio klaida.'});
    return sendText(res,e.status||500,e.status?e.message:'Serverio klaida.');
  }
});
server.listen(PORT,'0.0.0.0',()=>{
  console.log(`\nSistema paleista:`);
  console.log(`Dalyvio portalas: http://localhost:${PORT}`);
  console.log(`Tyrėjo portalas:  http://localhost:${PORT}/admin`);
  console.log(`Duomenų bazė:     ${path.join(process.env.DATA_DIR || 'data', 'experiment.db')}`);
  const accounts=db.prepare('SELECT email FROM users ORDER BY id').all().map(u=>u.email).join(', ')||'—';
  console.log(`Kodo versija:     ${(process.env.RAILWAY_GIT_COMMIT_SHA||'lokali').slice(0,7)}`);
  console.log(adminSetup.envEmail?`ADMIN_EMAIL:      ${adminSetup.envEmail} (slaptažodžio ilgis: ${adminSetup.envPasswordLength} simb.)`:'ADMIN_EMAIL/ADMIN_PASSWORD: nenustatyti arba tušti');
  console.log(`Tyrėjo paskyros:  ${accounts}`);
  console.log(`\nSustabdyti: Ctrl + C\n`);
});
