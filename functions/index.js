// RefrifastGo — ativação automática da placa ESP32.
// Fluxo: painel (autenticado) chama gerarCodigoAtivacao -> código único,
// de uso único e com validade, guardado no RTDB só como hash SHA-256.
// A placa envia Wi-Fi + código no portal e chama ativarPlaca; o servidor
// gera o device-id e um token seguro (32 bytes), guardado só como hash em
// deviceSecrets/<id> (nó sem leitura/escrita para clientes). A telemetria
// vai para enviarTelemetria com Authorization: Bearer <token>.
// Nenhum token é digitado manualmente e nenhum código/token em claro
// fica gravado no banco.
const crypto = require('crypto');
const admin = require('firebase-admin');
const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const logger = require('firebase-functions/logger');

admin.initializeApp({ databaseURL: 'https://refrifastgo-default-rtdb.firebaseio.com' });
const db = admin.database();
const REGIAO = 'us-central1';
const ADMIN_EMAILS = ['giotocchio23@gmail.com'];
const ALFABETO_CODIGO = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sem 0/O/1/I
const VALIDADE_CODIGO_MS = 7 * 24 * 60 * 60 * 1000;

const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
const normalizarCodigo = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const formatarCodigo = (c) => c.slice(0, 4) + '-' + c.slice(4, 8) + '-' + c.slice(8, 10);

function gerarCodigo() {
  let c = '';
  for (let i = 0; i < 10; i++) c += ALFABETO_CODIGO[crypto.randomInt(ALFABETO_CODIGO.length)];
  return c;
}
function texto(v, max) {
  if (v == null) return null;
  const s = String(v).trim().slice(0, max || 120);
  return s || null;
}
function numero(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
async function ehAdmin(auth) {
  if (!auth) return false;
  const email = String((auth.token && auth.token.email) || '').toLowerCase();
  if (ADMIN_EMAILS.includes(email)) return true;
  const snap = await db.ref('users/' + auth.uid).once('value');
  const u = snap.val() || {};
  return u.role === 'admin' || u.tipo === 'ADMINISTRADOR';
}
// Só campos conhecidos da câmara entram no cadastro pendente.
function sanitizarDados(d) {
  d = d || {};
  const cad = d.cadastro || {};
  const dados = {
    name: texto(d.name, 100),
    client: texto(d.client, 120),
    estabelecimento: texto(d.estabelecimento || d.client, 120),
    tipo: texto(d.tipo, 60),
    ownerUid: texto(d.ownerUid, 128),
    ownerEmail: texto(d.ownerEmail, 200),
    minTemp: numero(d.minTemp),
    maxTemp: numero(d.maxTemp),
    cadastro: {
      motorModelo: texto(cad.motorModelo, 80), hp: numero(cad.hp),
      tensao: texto(cad.tensao, 60), correnteA: numero(cad.correnteA),
      potenciaKw: numero(cad.potenciaKw), gas: texto(cad.gas, 30),
      setpointC: numero(cad.setpointC)
    }
  };
  if (dados.ownerEmail) dados.ownerEmail = dados.ownerEmail.toLowerCase();
  return dados;
}
async function resolverOwnerUid(dados) {
  if (dados.ownerUid || !dados.ownerEmail) return dados;
  try {
    const u = await admin.auth().getUserByEmail(dados.ownerEmail);
    dados.ownerUid = u.uid;
  } catch (e) { /* cliente ainda sem conta: fica pendente pelo e-mail */ }
  return dados;
}

// Painel: gera o código único. Aceita {dados} (câmara nova; o device-id
// só nasce na ativação) ou {deviceId} (troca/reativação de placa numa
// câmara existente, rotacionando o token).
exports.gerarCodigoAtivacao = onCall({ region: REGIAO, invoker: 'public' }, async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Entre na sua conta.');
  const adminUser = await ehAdmin(req.auth);
  const entrada = req.data || {};
  let deviceId = texto(entrada.deviceId, 80);
  let dados = null;
  if (deviceId) {
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(deviceId)) throw new HttpsError('invalid-argument', 'deviceId inválido.');
    const snap = await db.ref('devices/' + deviceId).once('value');
    if (!snap.exists()) throw new HttpsError('not-found', 'Câmara não encontrada.');
    const dev = snap.val() || {};
    if (!adminUser && dev.ownerUid !== req.auth.uid)
      throw new HttpsError('permission-denied', 'Sem permissão nesta câmara.');
    dados = sanitizarDados(dev);
  } else {
    dados = sanitizarDados(entrada.dados);
    if (!dados.name) throw new HttpsError('invalid-argument', 'Informe o nome da câmara.');
    if ((dados.minTemp == null) !== (dados.maxTemp == null) ||
        (dados.minTemp != null && dados.minTemp >= dados.maxTemp))
      throw new HttpsError('invalid-argument', 'Confira os limites de temperatura.');
    if (!adminUser) { // cliente só cadastra para si
      dados.ownerUid = req.auth.uid;
      dados.ownerEmail = String(req.auth.token.email || '').toLowerCase() || dados.ownerEmail;
    }
    dados = await resolverOwnerUid(dados);
  }
  const agora = Date.now();
  for (let tentativa = 0; tentativa < 10; tentativa++) {
    const codigo = gerarCodigo();
    const ref = db.ref('activationCodes/' + sha256(codigo));
    const res = await ref.transaction((atual) => {
      if (atual) return; // colisão de hash/código: tenta outro
      return {
        status: 'pendente', deviceId: deviceId || null, dados,
        createdBy: req.auth.uid, createdAt: agora,
        expiresAt: agora + VALIDADE_CODIGO_MS
      };
    });
    if (res.committed) {
      logger.info('codigo de ativacao gerado', { deviceId: deviceId || '(novo)' });
      return { codigo: formatarCodigo(codigo), expiresAt: agora + VALIDADE_CODIGO_MS, deviceId };
    }
  }
  throw new HttpsError('internal', 'Não foi possível gerar um código único. Tente de novo.');
});

function slug(nome) {
  return String(nome || 'camara').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28) || 'camara';
}
async function limitarTentativas(req) {
  const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();
  const ref = db.ref('activationAttempts/' + sha256(ip || 'sem-ip'));
  const agora = Date.now();
  const res = await ref.transaction((atual) => {
    if (!atual || agora - atual.inicio > 10 * 60 * 1000) return { inicio: agora, n: 1 };
    return { inicio: atual.inicio, n: atual.n + 1 };
  });
  return res.snapshot.val().n <= 20; // 20 tentativas / 10 min por IP
}

// Placa: troca o código único por device-id + token seguro (uma vez só).
exports.ativarPlaca = onRequest({ region: REGIAO, cors: false, invoker: 'public' }, async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, erro: 'metodo' });
  if (!(await limitarTentativas(req))) return res.status(429).json({ ok: false, erro: 'muitas_tentativas' });
  const corpo = req.body || {};
  const codigo = normalizarCodigo(corpo.codigo);
  if (codigo.length !== 10) return res.status(400).json({ ok: false, erro: 'codigo_invalido' });
  const mac = texto(corpo.mac, 32);
  const firmware = texto(corpo.firmware, 40);
  const agora = Date.now();
  const refCodigo = db.ref('activationCodes/' + sha256(codigo));
  // Lê antes da transação: sem cache local ela abortaria com null.
  const antes = (await refCodigo.once('value')).val();
  if (!antes || antes.status !== 'pendente' || agora > antes.expiresAt)
    return res.status(403).json({ ok: false, erro: 'codigo_invalido_ou_usado' });
  let reivindicado = null;
  const claim = await refCodigo.transaction((atual) => {
    // A 1ª chamada pode vir com null (cache vazio): usa o valor lido;
    // se o servidor tiver outro estado, a transação repete com ele.
    const base = atual || antes;
    if (base.status !== 'pendente' || agora > base.expiresAt) return;
    reivindicado = base;
    return { ...base, status: 'ativando', claimedAt: agora };
  });
  if (!claim.committed || !reivindicado)
    return res.status(403).json({ ok: false, erro: 'codigo_invalido_ou_usado' });
  try {
    const dados = await resolverOwnerUid(sanitizarDados(reivindicado.dados));
    let deviceId = reivindicado.deviceId || null;
    const token = crypto.randomBytes(32).toString('base64url');
    if (!deviceId) {
      // device-id gerado no servidor, único (transação cria só se livre)
      for (let i = 0; i < 10 && !deviceId; i++) {
        const candidato = slug(dados.name) + '-' +
          crypto.randomBytes(4).toString('hex').slice(0, 6);
        const criado = await db.ref('devices/' + candidato).transaction((atual) => {
          if (atual) return;
          return {
            ...dados, currentTemp: null, lastUpdated: null, online: false,
            sensorOk: null, wifiRSSI: null, status: 'aguardando leitura',
            createdAt: agora, activatedAt: agora, mac, firmware,
            activation: { status: 'ativado', activatedAt: agora }
          };
        });
        if (criado.committed) deviceId = candidato;
      }
      if (!deviceId) throw new Error('sem device-id livre');
    } else {
      await db.ref('devices/' + deviceId).update({
        mac, firmware, activatedAt: agora,
        activation: { status: 'ativado', activatedAt: agora }
      });
    }
    await db.ref('deviceSecrets/' + deviceId).set({
      tokenHash: sha256(token), revoked: false, mac, firmware,
      createdAt: agora, lastHistoryAt: 0
    });
    await refCodigo.update({ status: 'usado', usedAt: agora, deviceId, dados: null });
    logger.info('placa ativada', { deviceId });
    return res.json({
      ok: true, deviceId, deviceToken: token, name: dados.name,
      minTemp: dados.minTemp, maxTemp: dados.maxTemp
    });
  } catch (e) {
    logger.error('falha ao ativar placa', e);
    await refCodigo.update({ status: 'pendente', claimedAt: null }).catch(() => {});
    return res.status(500).json({ ok: false, erro: 'falha_interna' });
  }
});

async function autenticarPlaca(req) {
  const deviceId = texto((req.body || {}).deviceId, 80);
  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!deviceId || !/^[a-z0-9][a-z0-9_-]*$/.test(deviceId) || !token) return null;
  const snap = await db.ref('deviceSecrets/' + deviceId).once('value');
  const segredo = snap.val();
  if (!segredo || segredo.revoked || !segredo.tokenHash) return null;
  const recebido = Buffer.from(sha256(token));
  const esperado = Buffer.from(String(segredo.tokenHash));
  if (recebido.length !== esperado.length || !crypto.timingSafeEqual(recebido, esperado)) return null;
  return { deviceId, segredo };
}

// Placa: telemetria autenticada pelo token (nunca escreve direto no RTDB).
exports.enviarTelemetria = onRequest({ region: REGIAO, cors: false, invoker: 'public' }, async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, erro: 'metodo' });
  const placa = await autenticarPlaca(req);
  if (!placa) return res.status(401).json({ ok: false, erro: 'token_invalido' });
  const corpo = req.body || {};
  const d = corpo;
  if (d.backfill === true) {
    const agora = Date.now();
    let ts = (typeof d.clientTs === 'number' && Number.isFinite(d.clientTs)) ? Math.round(d.clientTs) : null;
    if (ts !== null && (ts > agora + 5 * 60 * 1000 || ts < agora - 7 * 24 * 3600 * 1000)) ts = null;
    const estimado = d.tsEstimado === true || ts === null;
    if (ts === null) ts = agora;
    if (typeof d.currentTemp === 'number' && Number.isFinite(d.currentTemp)) {
      const ponto = { temp: d.currentTemp, ts, estimado, backfill: true };
      if (typeof d.evapTemp === 'number' && Number.isFinite(d.evapTemp)) ponto.evapTemp = d.evapTemp;
      if (typeof d.evapOk === 'boolean') ponto.evapOk = d.evapOk;
      await db.ref('temp_history/' + placa.deviceId).push(ponto);
    }
    return res.status(200).json({ ok: true, backfill: true });
  }
  const temp = numero(corpo.currentTemp);
  const sensorOk = corpo.sensorOk !== false && temp != null && temp >= -60 && temp <= 80;
  // Segundo sensor (evaporador) - firmware v7+. Placas v6 nao enviam estes campos.
  const evapTemp = numero(corpo.evapTemp);
  const evapOk = corpo.evapOk === undefined ? null : corpo.evapOk !== false;
  const temEvap = evapTemp !== null && Number.isFinite(evapTemp) && evapTemp > -100 && evapTemp < 150;
  const agora = Date.now();
  const devSnap = await db.ref('devices/' + placa.deviceId).once('value');
  const dev = devSnap.val() || {};
  const foraDaFaixa = sensorOk && dev.minTemp != null && dev.maxTemp != null &&
    (temp < dev.minTemp || temp > dev.maxTemp);
  const atualizacao = {
    lastUpdated: agora, online: true, sensorOk,
    wifiRSSI: numero(corpo.wifiRSSI),
    status: !sensorOk ? 'erro no sensor' : (foraDaFaixa ? 'alerta' : 'online')
  };
  if (sensorOk) atualizacao.currentTemp = Math.round(temp * 100) / 100;
  const umidade = numero(corpo.humidity);
  if (umidade != null && umidade >= 0 && umidade <= 100) atualizacao.humidity = umidade;
  if (texto(corpo.firmware, 40)) atualizacao.firmware = texto(corpo.firmware, 40);
  if (temEvap) { atualizacao.evapTemp = Math.round(evapTemp * 100) / 100; if (evapOk !== null) atualizacao.evapOk = evapOk; }
  await db.ref('devices/' + placa.deviceId).update(atualizacao);
  // Histórico no mesmo formato do painel, no máximo 1 ponto a cada 5 min.
  if (sensorOk && agora - (placa.segredo.lastHistoryAt || 0) >= 5 * 60 * 1000) {
    const pontoHist = { temp: atualizacao.currentTemp, ts: agora };
    if (temEvap) { pontoHist.evapTemp = atualizacao.evapTemp; if (evapOk !== null) pontoHist.evapOk = evapOk; }
    await db.ref('temp_history/' + placa.deviceId).push(pontoHist);
    await db.ref('deviceSecrets/' + placa.deviceId + '/lastHistoryAt').set(agora);
  }
  // Configuracao remota opcional em devices/{deviceId}/config. Campos ausentes sao
  // omitidos; placas v6 ignoram campos extras na resposta.
  let cfg = {};
  try { const cfgSnap = await db.ref('devices/' + placa.deviceId + '/config').once('value'); cfg = cfgSnap.val() || {}; }
  catch (e) { console.warn('config nao lida', placa.deviceId, e.message); }
  const resp = { ok: true, serverTime: agora, name: dev.name || placa.deviceId, minTemp: dev.minTemp ?? null, maxTemp: dev.maxTemp ?? null };
  if (typeof cfg.calibAmb === 'number' && Number.isFinite(cfg.calibAmb)) resp.calibAmb = cfg.calibAmb;
  if (typeof cfg.calibEvap === 'number' && Number.isFinite(cfg.calibEvap)) resp.calibEvap = cfg.calibEvap;
  if (typeof cfg.intervaloSeg === 'number' && Number.isFinite(cfg.intervaloSeg) && cfg.intervaloSeg > 0) resp.intervaloSeg = cfg.intervaloSeg;
  if (typeof cfg.otaVersao === 'string' && cfg.otaVersao) resp.otaVersao = cfg.otaVersao;
  if (typeof cfg.otaUrl === 'string' && cfg.otaUrl) resp.otaUrl = cfg.otaUrl;
  return res.json(resp);
});

// Painel: revoga o token da placa (perda/troca). Reativar gera outro.
exports.revogarTokenPlaca = onCall({ region: REGIAO, invoker: 'public' }, async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Entre na sua conta.');
  const deviceId = texto((req.data || {}).deviceId, 80);
  if (!deviceId || !/^[a-z0-9][a-z0-9_-]*$/.test(deviceId))
    throw new HttpsError('invalid-argument', 'deviceId inválido.');
  const dev = (await db.ref('devices/' + deviceId).once('value')).val() || {};
  if (!(await ehAdmin(req.auth)) && dev.ownerUid !== req.auth.uid)
    throw new HttpsError('permission-denied', 'Sem permissão nesta câmara.');
  await db.ref('deviceSecrets/' + deviceId).update({ revoked: true, revokedAt: Date.now() });
  await db.ref('devices/' + deviceId).update({ online: false, status: 'token revogado' });
  return { ok: true, deviceId };
});

// ===== Fiscalização automática dos sensores (sem login Google) =====
// Colar no FIM do functions/index.js JÁ PUBLICADO (o que tem ativação de placa,
// alertaTemperatura etc.). NÃO substituir o arquivo inteiro.
// Pressupõe apenas o que o arquivo publicado já tem: admin inicializado e onSchedule importado.
// Segredo FISCALIZACAO_TOKEN: firebase functions:secrets:set FISCALIZACAO_TOKEN
const {onRequest: _onRequestFisc} = require('firebase-functions/v2/https');
const {onSchedule} = require('firebase-functions/v2/scheduler');
const {defineSecret: _defineSecretFisc} = require('firebase-functions/params');
const _cryptoFisc = require('crypto');
const FISCALIZACAO_TOKEN = _defineSecretFisc('FISCALIZACAO_TOKEN');

function _tsMs(v) {
  if (typeof v === 'number') return v < 1e12 ? v * 1000 : v;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

async function _avaliarSensores() {
  const db = admin.database();
  const now = Date.now();
  const [devSnap, alertSnap] = await Promise.all([
    db.ref('devices').once('value'),
    db.ref('alerts').once('value'),
  ]);
  const devices = devSnap.val() || {};
  const alerts = alertSnap.val() || {};
  const problemas = [];
  const avisos = [];
  const lista = [];
  for (const [id, d] of Object.entries(devices)) {
    const nome = d.name || id;
    const temp = typeof d.currentTemp === 'number' ? d.currentTemp : null;
    const ultima = _tsMs(d.lastUpdated);
    const idadeMin = ultima ? Math.round((now - ultima) / 60000) : null;
    lista.push({
      id, nome, temp, minTemp: d.minTemp ?? null, maxTemp: d.maxTemp ?? null,
      online: d.online === true, sensorOk: d.sensorOk !== false,
      ultimaLeituraMin: idadeMin, alarmActive: d.alarmActive === true,
    });
    if (d.sensorOk === false) problemas.push({id, nome, tipo: 'sensor', detalhe: 'sensorOk=false'});
    if (idadeMin === null || idadeMin > 15) {
      problemas.push({id, nome, tipo: 'offline', detalhe: idadeMin === null ? 'sem lastUpdated' : `sem leitura há ${idadeMin} min`});
    }
    if (temp === null && d.sensorOk !== false) {
      problemas.push({id, nome, tipo: 'sem-temperatura', detalhe: 'currentTemp ausente'});
    }
    if (temp !== null && typeof d.minTemp === 'number' && typeof d.maxTemp === 'number' &&
        (temp < d.minTemp || temp > d.maxTemp)) {
      const desde = _tsMs(d.outOfRangeSince);
      const foraMin = desde ? Math.round((now - desde) / 60000) : null;
      const item = {id, nome, tipo: 'fora-da-faixa', detalhe: `${temp.toFixed(2)}°C fora de ${d.minTemp} a ${d.maxTemp}°C` + (foraMin !== null ? ` há ${foraMin} min` : '')};
      // Tolerância de degelo do Giovanni: só vira problema após 40 min contínuos.
      if (foraMin !== null && foraMin >= 40) problemas.push(item); else avisos.push(item);
    }
    if (d.alarmActive === true) avisos.push({id, nome, tipo: 'alarme-ativo', detalhe: 'alarmActive=true'});
    const tipo = String(d.tipo || d.cadastro?.tipo || '');
    if (/congelad/i.test(tipo) && typeof d.minTemp === 'number' && d.minTemp > -5) {
      avisos.push({id, nome, tipo: 'faixa-incompativel', detalhe: `tipo ${tipo} com faixa ${d.minTemp} a ${d.maxTemp}°C (teste de bancada?)`});
    }
  }
  const alertasRecentes = Object.values(alerts).filter((a) => {
    const t = _tsMs(a?.createdAt ?? a?.timestamp ?? a?.ts);
    return t && now - t < 24 * 3600 * 1000 && a?.resolved !== true && a?.resolvido !== true;
  }).length;
  return {geradoEm: new Date(now).toISOString(), problemas, avisos, dispositivos: lista, alertasRecentes};
}

// Roda sozinha a cada 15 min no servidor (Admin SDK, nenhuma sessão Google).
exports.fiscalizacaoSensores = onSchedule(
  {schedule: 'every 15 minutes', region: 'us-central1', timeZone: 'America/Sao_Paulo'},
  async () => {
    const db = admin.database();
    const resumo = await _avaliarSensores();
    await db.ref('fiscalizacao/ultima').set(resumo);
    // Push só para problema que o alertaTemperatura não cobre (offline/sensor),
    // só para admin, sem repetir a mesma assinatura por 1 hora.
    const criticos = resumo.problemas.filter((p) => p.tipo === 'offline' || p.tipo === 'sensor' || p.tipo === 'sem-temperatura');
    if (!criticos.length) return;
    const assinatura = criticos.map((p) => `${p.id}:${p.tipo}`).sort().join('|');
    const ant = (await db.ref('fiscalizacao/ultimoPush').once('value')).val() || {};
    if (ant.assinatura === assinatura && Date.now() - (ant.em || 0) < 3600 * 1000) return;
    const users = (await db.ref('users').once('value')).val() || {};
    const tokens = [];
    for (const u of Object.values(users)) {
      if (u?.role !== 'admin' && u?.tipo !== 'ADMINISTRADOR') continue;
      for (const t of Object.keys(u.fcmTokens || {})) tokens.push(t);
    }
    if (tokens.length) {
      await admin.messaging().sendEachForMulticast({
        tokens,
        notification: {title: '⚠️ RefrifastGo fiscalização', body: criticos.map((p) => `${p.nome}: ${p.detalhe}`).join('; ').slice(0, 240)},
        webpush: {headers: {Urgency: 'high'}},
      });
    }
    await db.ref('fiscalizacao/ultimoPush').set({assinatura, em: Date.now()});
  }
);

// Leitura do resumo pelo mano/cron: HTTPS + token secreto (sem Google, sem senha de conta).
exports.resumoFiscalizacao = _onRequestFisc(
  {region: 'us-central1', cors: false, secrets: [FISCALIZACAO_TOKEN]},
  async (req, res) => {
    const esperado = Buffer.from(FISCALIZACAO_TOKEN.value());
    const recebido = Buffer.from(String(req.get('x-fiscalizacao-token') || ''));
    if (recebido.length !== esperado.length || !_cryptoFisc.timingSafeEqual(recebido, esperado)) {
      res.status(401).json({erro: 'não autorizado'});
      return;
    }
    res.json(await _avaliarSensores());
  }
);
