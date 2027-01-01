// RefrifastGo - primeiro acesso, troca obrigatoria de senha provisoria e
// biometria/passkey (WebAuthn) neste aparelho, com fallback por senha.
// Como marcar um usuario criado com senha provisoria (admin, no painel ou no
// Firebase): users/{uid}/trocarSenhaObrigatorio = true
// No primeiro login o painel fica bloqueado ate a nova senha ser definida.
// Observacao: sem backend (Cloud Functions) nao ha como verificar a
// assinatura WebAuthn no servidor nem emitir token do Firebase; a passkey
// aqui desbloqueia a sessao salva neste aparelho. Se a sessao expirar, o
// fallback e a senha (nenhuma senha e guardada no aparelho).
import { getApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged, updatePassword, reauthenticateWithCredential, EmailAuthProvider, signOut } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getDatabase, ref, get, update } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";

const CHAVE_LOCAL = "refrifast_passkey_v1";
const $ = (id) => document.getElementById(id);
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const deB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const desafio = () => crypto.getRandomValues(new Uint8Array(32));
const suportaPasskey = () => window.isSecureContext && "PublicKeyCredential" in window && !!navigator.credentials;
const salvo = () => { try { return JSON.parse(localStorage.getItem(CHAVE_LOCAL) || "null"); } catch (e) { return null; } };

let app, auth, db;
for (let i = 0; i < 50 && !app; i++) {
  try { app = getApp(); } catch (e) { await new Promise((r) => setTimeout(r, 200)); }
}
if (!app) throw new Error("Firebase nao inicializado");
auth = getAuth(app); db = getDatabase(app);

async function registrarPasskey(user) {
  const cred = await navigator.credentials.create({ publicKey: {
    challenge: desafio(),
    rp: { name: "RefrifastGo", id: location.hostname },
    user: { id: new TextEncoder().encode(user.uid), name: user.email || user.uid, displayName: user.email || "Usuario RefrifastGo" },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
    authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
    attestation: "none", timeout: 60000
  } });
  const dados = { credId: b64url(cred.rawId), uid: user.uid, email: user.email || "", criadoEm: Date.now() };
  localStorage.setItem(CHAVE_LOCAL, JSON.stringify(dados));
  try { await update(ref(db, "users/" + user.uid + "/passkeys/" + dados.credId), { criadoEm: dados.criadoEm, email: dados.email }); } catch (e) {}
  return dados;
}

async function entrarComBiometria(msgEl) {
  const s = salvo();
  if (!s) { msgEl.textContent = "Nenhuma biometria salva neste aparelho. Entre com a senha e salve o acesso."; return; }
  try {
    await navigator.credentials.get({ publicKey: {
      challenge: desafio(), rpId: location.hostname, timeout: 60000, userVerification: "required",
      allowCredentials: [{ type: "public-key", id: deB64url(s.credId), transports: ["internal", "hybrid"] }]
    } });
  } catch (e) {
    msgEl.textContent = "Biometria cancelada ou nao reconhecida. Use sua senha abaixo.";
    const campo = $("senha"); if (campo) campo.focus(); return;
  }
  const user = auth.currentUser;
  if (user && user.uid === s.uid) {
    if ($("login")) $("login").hidden = true;
    if ($("painel")) $("painel").hidden = false;
    msgEl.textContent = "";
  } else {
    if ($("email") && s.email) $("email").value = s.email;
    msgEl.textContent = "Biometria confirmada, mas a sessao expirou neste aparelho. Digite sua senha para entrar; o acesso volta a ficar salvo.";
    const campo = $("senha"); if (campo) campo.focus();
  }
}

function montarBotaoLogin() {
  const btn = $("btnEntrar"); if (!btn || $("btnBiometria")) return;
  if ($("email")) $("email").setAttribute("autocomplete", "username webauthn");
  const box = document.createElement("div"); box.style.marginTop = "10px";
  box.innerHTML = '<button type="button" id="btnBiometria" class="btn" style="width:100%">Entrar com biometria / passkey</button>' +
    '<p id="msgBiometria" class="muted" style="font-size:13px;margin-top:6px"></p>' +
    '<p class="muted" style="font-size:12px">Sem biometria neste aparelho? Use e-mail e senha normalmente.</p>';
  btn.after(box);
  const b = $("btnBiometria");
  if (!suportaPasskey() || !salvo()) b.hidden = true;
  b.onclick = () => entrarComBiometria($("msgBiometria"));
}

function montarCartaoPainel(user, perfil) {
  const painel = $("painel"); if (!painel || $("cartaoBiometria")) return;
  const s = salvo(); const ativa = s && s.uid === user.uid;
  const card = document.createElement("section"); card.id = "cartaoBiometria"; card.className = "card";
  
  card.classList.add("tab-panel");card.dataset.panel="config";card.hidden=true;card.innerHTML = "<h2>Acesso neste celular</h2>" +
    (ativa
      ? '<p class="muted">Biometria/passkey ativa neste aparelho para ' + (s.email || "") + '. No proximo acesso, use o botao de biometria na tela de login.</p>'
      : '<p class="muted">Salve o acesso com a biometria/passkey deste celular para entrar sem digitar a senha. A senha continua valendo como alternativa.</p>') +
    '<button type="button" id="btnSalvarBiometria" class="btn">' + (ativa ? "Atualizar biometria neste aparelho" : "Salvar acesso com biometria/passkey") + "</button> " +
    (ativa ? '<button type="button" id="btnRemoverBiometria" class="btn ghost">Remover deste aparelho</button>' : "") +
    '<p id="msgSalvarBiometria" class="muted" style="font-size:13px;margin-top:6px"></p>' +
    (perfil && perfil.role === "admin"
      ? '<hr><h3>Senha provisoria (admin)</h3><p class="muted" style="font-size:13px">Informe o UID do usuario criado com senha provisoria. No primeiro login ele sera obrigado a criar uma nova senha antes de ver o painel.</p>' +
        '<input id="uidProvisorio" placeholder="UID do usuario" style="width:100%;margin-bottom:8px">' +
        '<button type="button" id="btnMarcarProvisorio" class="btn">Exigir troca de senha no proximo login</button>' +
        '<p id="msgProvisorio" class="muted" style="font-size:13px;margin-top:6px"></p>'
      : "");
  painel.prepend(card);
  const btnSalvar = $("btnSalvarBiometria");
  if (!suportaPasskey()) { btnSalvar.disabled = true; $("msgSalvarBiometria").textContent = "Este aparelho/navegador nao suporta passkey. Continue usando a senha."; }
  btnSalvar.onclick = async () => {
    try { await registrarPasskey(user); $("msgSalvarBiometria").textContent = "Acesso salvo neste aparelho. Saia e teste o botao de biometria na tela de login."; }
    catch (e) { $("msgSalvarBiometria").textContent = "Nao foi possivel salvar a biometria (cancelado ou nao suportado). A senha continua funcionando."; }
  };
  const btnRemover = $("btnRemoverBiometria");
  if (btnRemover) btnRemover.onclick = () => { localStorage.removeItem(CHAVE_LOCAL); card.remove(); montarCartaoPainel(user, perfil); };
  const btnMarcar = $("btnMarcarProvisorio");
  if (btnMarcar) btnMarcar.onclick = async () => {
    const uid = $("uidProvisorio").value.trim();
    if (!uid) { $("msgProvisorio").textContent = "Informe o UID."; return; }
    try { await update(ref(db, "users/" + uid), { trocarSenhaObrigatorio: true }); $("msgProvisorio").textContent = "Marcado: esse usuario tera de trocar a senha no proximo login."; }
    catch (e) { $("msgProvisorio").textContent = "Nao foi possivel marcar (verifique as regras do banco): " + e.message; }
  };
}

function exigirNovaSenha(user) {
  if ($("overlayTrocaSenha")) return;
  const ov = document.createElement("div"); ov.id = "overlayTrocaSenha";
  ov.style.cssText = "position:fixed;inset:0;z-index:9999;background:rgba(10,15,26,.96);display:flex;align-items:center;justify-content:center;padding:16px";
  ov.innerHTML = '<form id="formTrocaSenha" class="card" style="max-width:420px;width:100%">' +
    "<h2>Crie sua nova senha</h2>" +
    '<p class="muted">Este e seu primeiro acesso com senha provisoria. Para continuar, defina uma nova senha (minimo 8 caracteres, com letras e numeros).</p>' +
    '<label>Senha provisoria atual<input id="senhaAtual" type="password" autocomplete="current-password" required style="width:100%"></label>' +
    '<label>Nova senha<input id="senhaNova" type="password" autocomplete="new-password" required minlength="8" style="width:100%"></label>' +
    '<label>Repita a nova senha<input id="senhaNova2" type="password" autocomplete="new-password" required minlength="8" style="width:100%"></label>' +
    '<p id="msgTrocaSenha" class="muted" style="font-size:13px"></p>' +
    '<button class="btn" style="width:100%">Salvar nova senha e entrar</button>' +
    '<button type="button" id="btnSairTroca" class="btn ghost" style="width:100%;margin-top:8px">Sair</button></form>';
  document.body.appendChild(ov);
  $("btnSairTroca").onclick = async () => { await signOut(auth); location.reload(); };
  $("formTrocaSenha").onsubmit = async (ev) => {
    ev.preventDefault();
    const atual = $("senhaAtual").value, nova = $("senhaNova").value, nova2 = $("senhaNova2").value, msg = $("msgTrocaSenha");
    if (nova !== nova2) { msg.textContent = "As novas senhas nao conferem."; return; }
    if (nova === atual) { msg.textContent = "A nova senha precisa ser diferente da provisoria."; return; }
    if (nova.length < 8 || !/[A-Za-z]/.test(nova) || !/[0-9]/.test(nova)) { msg.textContent = "Use ao menos 8 caracteres, com letras e numeros."; return; }
    try {
      msg.textContent = "Salvando...";
      await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, atual));
      await updatePassword(user, nova);
      await update(ref(db, "users/" + user.uid), { trocarSenhaObrigatorio: false, senhaProvisoria: false, senhaAlteradaEm: Date.now(), primeiroLoginConcluidoEm: Date.now() });
    } catch (e) {
      msg.textContent = "Nao foi possivel trocar: confira a senha provisoria e tente de novo. (" + (e.code || e.message) + ")"; return;
    }
    if (suportaPasskey() && !(salvo() && salvo().uid === user.uid)) {
      msg.textContent = "Senha alterada. Quer salvar a biometria/passkey neste celular para os proximos acessos?";
      const form = $("formTrocaSenha");
      form.querySelectorAll("input,label,button").forEach((el) => { el.hidden = true; });
      const sim = document.createElement("button"); sim.type = "button"; sim.className = "btn"; sim.style.width = "100%"; sim.textContent = "Salvar biometria neste celular";
      const nao = document.createElement("button"); nao.type = "button"; nao.className = "btn ghost"; nao.style.cssText = "width:100%;margin-top:8px"; nao.textContent = "Agora nao, entrar com senha";
      sim.onclick = async () => { try { await registrarPasskey(user); } catch (e) {} location.reload(); };
      nao.onclick = () => location.reload();
      form.append(sim, nao);
    } else location.reload();
  };
}

montarBotaoLogin();
onAuthStateChanged(auth, async (user) => {
  montarBotaoLogin();
  if (!user) return;
  const painel = $("painel");
  if (painel) painel.style.visibility = "hidden";
  try {
    const snap = await get(ref(db, "users/" + user.uid));
    const perfil = snap.exists() ? snap.val() : {};
    if (perfil.trocarSenhaObrigatorio === true || perfil.senhaProvisoria === true) { exigirNovaSenha(user); return; }
    montarCartaoPainel(user, perfil);
  } catch (e) { console.warn("auth-seguranca", e); }
  finally { if (painel && !$("overlayTrocaSenha")) painel.style.visibility = ""; }
});
