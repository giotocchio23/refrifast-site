/*
  RefrifastGo ESP32 v6 NTC (padrão) — ativação automática da placa
  ------------------------------------------------------------------
  Sketch padrão baseado no v6, trocando SÓ o sensor:
    v6:     DS18B20 no GPIO 4 (OneWire/DallasTemperature)
    padrão: NTC Carel 10 kΩ @ 25 °C, Beta 3435, no GPIO 32 (ADC1)

  Ligação (Giovanni):
    3V3 ── NTC Carel ── GPIO 32 ── resistor fixo 10 kΩ ── GND
  V_GPIO32 = 3,3 V x 10 kΩ / (R_ntc + 10 kΩ)
  R_ntc    = 10 kΩ x (3300 - V_mV) / V_mV

  Portal de configuração pede SÓ: Wi-Fi (rede + senha) e o código único
  gerado no painel. Nada de device-id nem token manual: ao salvar, a
  placa chama a Cloud Function ativarPlaca, recebe device-id + token
  seguro gerados no servidor e guarda os dois na memória NVS.
  Depois envia a temperatura para enviarTelemetria com o token.

  Bibliotecas: nenhuma externa (só o core ESP32).
  Placa: ESP32 Dev Module. Segurar o botão BOOT por 5 s apaga a
  configuração (Wi-Fi, código, device-id e token) e reabre o portal.
*/
#include <WiFi.h>
#include <WebServer.h>
#include <DNSServer.h>
#include <Preferences.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <time.h>
#include <math.h>

#define FIRMWARE "v6.1.0"
#define PINO_SENSOR 32          // GPIO32 = ADC1_CH4 (ok com Wi-Fi ligado)
#define PINO_LED 2
#define PINO_BOTAO 0
#define INTERVALO_TELEMETRIA_MS 60000UL

// ---- NTC Carel: 10 kΩ @ 25 °C, Beta 3435, resistor fixo de 10 kΩ ----
static const float R_SERIE_OHMS   = 10000.0f;  // resistor fixo (GPIO32 -> GND)
static const float R_NOMINAL_OHMS = 10000.0f;  // NTC a 25 °C
static const float T_NOMINAL_K    = 298.15f;   // 25 °C em kelvin
static const float BETA_NTC       = 3435.0f;
static const float VCC_MV         = 3300.0f;   // ajuste se medir outro 3V3
static const int   AMOSTRAS_ADC   = 32;

static const char* URL_ATIVAR =
  "https://us-central1-refrifastgo.cloudfunctions.net/ativarPlaca";
static const char* URL_TELEMETRIA =
  "https://us-central1-refrifastgo.cloudfunctions.net/enviarTelemetria";

// CA raiz da cadeia TLS das Cloud Functions (GlobalSign Root CA,
// válida até 28/01/2028 — atualizar o firmware antes do vencimento).
static const char* CA_RAIZ = R"PEM(
-----BEGIN CERTIFICATE-----
MIIDdTCCAl2gAwIBAgILBAAAAAABFUtaw5QwDQYJKoZIhvcNAQEFBQAwVzELMAkG
A1UEBhMCQkUxGTAXBgNVBAoTEEdsb2JhbFNpZ24gbnYtc2ExEDAOBgNVBAsTB1Jv
b3QgQ0ExGzAZBgNVBAMTEkdsb2JhbFNpZ24gUm9vdCBDQTAeFw05ODA5MDExMjAw
MDBaFw0yODAxMjgxMjAwMDBaMFcxCzAJBgNVBAYTAkJFMRkwFwYDVQQKExBHbG9i
YWxTaWduIG52LXNhMRAwDgYDVQQLEwdSb290IENBMRswGQYDVQQDExJHbG9iYWxT
aWduIFJvb3QgQ0EwggEiMA0GCSqGSIb3DQEBAQUAA4IBDwAwggEKAoIBAQDaDuaZ
jc6j40+Kfvvxi4Mla+pIH/EqsLmVEQS98GPR4mdmzxzdzxtIK+6NiY6arymAZavp
xy0Sy6scTHAHoT0KMM0VjU/43dSMUBUc71DuxC73/OlS8pF94G3VNTCOXkNz8kHp
1Wrjsok6Vjk4bwY8iGlbKk3Fp1S4bInMm/k8yuX9ifUSPJJ4ltbcdG6TRGHRjcdG
snUOhugZitVtbNV4FpWi6cgKOOvyJBNPc1STE4U6G7weNLWLBYy5d4ux2x8gkasJ
U26Qzns3dLlwR5EiUWMWea6xrkEmCMgZK9FGqkjWZCrXgzT/LCrBbBlDSgeF59N8
9iFo7+ryUp9/k5DPAgMBAAGjQjBAMA4GA1UdDwEB/wQEAwIBBjAPBgNVHRMBAf8E
BTADAQH/MB0GA1UdDgQWBBRge2YaRQ2XyolQL30EzTSo//z9SzANBgkqhkiG9w0B
AQUFAAOCAQEA1nPnfE920I2/7LqivjTFKDK1fPxsnCwrvQmeU79rXqoRSLblCKOz
yj1hTdNGCbM+w6DjY1Ub8rrvrTnhQ7k4o+YviiY776BQVvnGCv04zcQLcFGUl5gE
38NflNUVyRRBnMRddWQVDf9VMOyGj/8N7yy5Y0b2qvzfvGn9LhJIZJrglfCm7ymP
AbEVtQwdpf5pLGkkeB6zpxxxYu7KyJesF12KwvhHhm4qxFYxldBniYUr+WymXUad
DKqC5JlR3XC321Y9YeRq4VzW9v493kHMB65jUr9TU/Qr6cf9tveCX4XSQRjbgbME
HMUfpIBvFSDJ3gyICh3WZlXi/EjJKSZp4A==
-----END CERTIFICATE-----
)PEM";

Preferences prefs;
WebServer servidor(80);
DNSServer dns;

String wifiSsid, wifiSenha, codigoPendente, deviceId, deviceToken;
bool portalAtivo = false;
unsigned long ultimaTelemetria = 0;
unsigned long botaoDesde = 0;

// ---------- Sensor NTC Carel (GPIO32) ----------
// Ligação: 3V3 -[NTC]- GPIO32 -[10k]- GND
// Retorna false se aberto (tensão ~0, resistor puxa p/ GND)
// ou em curto (tensão ~3V3).
bool lerTemperaturaNTC(float& tempC, float& resistenciaOhms, uint32_t& tensaoMv) {
  uint32_t soma = 0;
  for (int i = 0; i < AMOSTRAS_ADC; i++) {
    soma += analogReadMilliVolts(PINO_SENSOR);
    delay(2);
  }
  tensaoMv = soma / AMOSTRAS_ADC;
  resistenciaOhms = NAN;
  tempC = NAN;
  if (tensaoMv <= 50 || tensaoMv >= 3250) return false;  // aberto / curto

  // Divisor: 3V3 -[NTC]- GPIO32 -[10k]- GND
  // V = Vcc * R_serie / (R_ntc + R_serie)  =>  R_ntc = R_serie*(Vcc-V)/V
  resistenciaOhms = R_SERIE_OHMS * (VCC_MV - (float)tensaoMv) / (float)tensaoMv;

  // Equação Beta: 1/T = 1/T0 + ln(R/R0)/Beta
  float invT = 1.0f / T_NOMINAL_K +
               logf(resistenciaOhms / R_NOMINAL_OHMS) / BETA_NTC;
  tempC = 1.0f / invT - 273.15f;
  return tempC >= -60.0f && tempC <= 80.0f;  // mesma faixa aceita no v6
}

String escaparHtml(const String& s) {
  String r = s;
  r.replace("&", "&amp;"); r.replace("<", "&lt;");
  r.replace(">", "&gt;"); r.replace("\"", "&quot;");
  return r;
}
String escaparJson(const String& s) {
  String r;
  for (size_t i = 0; i < s.length(); i++) {
    char c = s[i];
    if (c == '"' || c == '\\') { r += '\\'; r += c; }
    else if ((uint8_t)c < 0x20) r += ' ';
    else r += c;
  }
  return r;
}
// Extrai "campo":"valor" de um JSON simples (respostas das funções).
String campoJson(const String& json, const char* campo) {
  String chave = String("\"") + campo + "\":\"";
  int ini = json.indexOf(chave);
  if (ini < 0) return "";
  ini += chave.length();
  int fim = json.indexOf('"', ini);
  return fim < 0 ? "" : json.substring(ini, fim);
}
void carregarConfig() {
  prefs.begin("refrifast", true);
  wifiSsid = prefs.getString("ssid", "");
  wifiSenha = prefs.getString("senha", "");
  codigoPendente = prefs.getString("codigo", "");
  deviceId = prefs.getString("deviceId", "");
  deviceToken = prefs.getString("token", "");
  prefs.end();
}
void salvarConfig() {
  prefs.begin("refrifast", false);
  prefs.putString("ssid", wifiSsid);
  prefs.putString("senha", wifiSenha);
  prefs.putString("codigo", codigoPendente);
  prefs.putString("deviceId", deviceId);
  prefs.putString("token", deviceToken);
  prefs.end();
}
void apagarConfig() {
  prefs.begin("refrifast", false);
  prefs.clear();
  prefs.end();
  wifiSsid = wifiSenha = codigoPendente = deviceId = deviceToken = "";
}

// ---------- Portal: só Wi-Fi + código único ----------
String paginaPortal(const String& aviso) {
  String redes;
  int n = WiFi.scanNetworks();
  for (int i = 0; i < n && i < 20; i++) {
    String ssid = escaparHtml(WiFi.SSID(i));
    redes += "<option value=\"" + ssid + "\">" + ssid + " (" +
             String(WiFi.RSSI(i)) + " dBm)</option>";
  }
  String h = "<!DOCTYPE html><html lang=pt-BR><head><meta charset=utf-8>"
    "<meta name=viewport content='width=device-width,initial-scale=1'>"
    "<title>RefrifastGo — configurar placa</title><style>"
    "body{font-family:system-ui,Arial;margin:0;background:#020c1f;color:#fff}"
    ".c{max-width:420px;margin:auto;padding:24px}label{display:block;margin:14px 0 4px}"
    "input,select{width:100%;padding:12px;border-radius:8px;border:1px solid #41B6E6;box-sizing:border-box}"
    "button{width:100%;padding:14px;margin-top:20px;border:0;border-radius:8px;background:#41B6E6;font-weight:700}"
    ".aviso{background:#123;border:1px solid #41B6E6;border-radius:8px;padding:10px}</style></head>"
    "<body><div class=c><h2>RefrifastGo</h2><p>Configure a placa: informe o Wi-Fi da loja "
    "e o código único gerado no painel. O device-id e o token são criados "
    "automaticamente — não digite token nenhum.</p>";
  if (aviso.length()) h += "<p class=aviso>" + escaparHtml(aviso) + "</p>";
  h += "<form method=POST action=/salvar>"
    "<label>Rede Wi-Fi</label><select name=ssid>" + redes + "</select>"
    "<label>ou digite o nome da rede</label><input name=ssidManual autocomplete=off>"
    "<label>Senha do Wi-Fi</label><input name=senha type=password>"
    "<label>Código de ativação (do painel)</label>"
    "<input name=codigo placeholder='XXXX-XXXX-XX' autocomplete=off "
    "style='text-transform:uppercase' required>"
    "<button>Salvar e ativar</button></form></div></body></html>";
  return h;
}
void abrirPortal(const String& aviso) {
  WiFi.mode(WIFI_AP_STA);
  String mac = WiFi.macAddress();
  String ap = "RefrifastGo-Setup-" + mac.substring(12, 14) + mac.substring(15, 17);
  WiFi.softAP(ap.c_str());
  dns.start(53, "*", WiFi.softAPIP());
  servidor.on("/", HTTP_GET, [aviso]() { servidor.send(200, "text/html", paginaPortal(aviso)); });
  servidor.on("/salvar", HTTP_POST, []() {
    String ssid = servidor.arg("ssidManual");
    if (!ssid.length()) ssid = servidor.arg("ssid");
    String codigo = servidor.arg("codigo");
    codigo.toUpperCase();
    if (!ssid.length() || codigo.length() < 10) {
      servidor.send(400, "text/html", paginaPortal("Confira a rede Wi-Fi e o código de ativação."));
      return;
    }
    wifiSsid = ssid;
    wifiSenha = servidor.arg("senha");
    codigoPendente = codigo;
    deviceId = ""; deviceToken = ""; // novo código = nova ativação/token
    salvarConfig();
    servidor.send(200, "text/html",
      "<!DOCTYPE html><html lang=pt-BR><meta charset=utf-8>"
      "<body style='font-family:system-ui;padding:24px'>"
      "<h2>Salvo!</h2><p>A placa vai conectar no Wi-Fi e ativar sozinha. "
      "Acompanhe a câmara no painel RefrifastGo.</p></body></html>");
    delay(800);
    ESP.restart();
  });
  servidor.onNotFound([]() { servidor.send(200, "text/html", paginaPortal("")); });
  servidor.begin();
  portalAtivo = true;
  Serial.println("Portal aberto: conecte no Wi-Fi " + ap + " e abra http://192.168.4.1");
}

bool conectarWifi() {
  WiFi.mode(WIFI_STA);
  WiFi.begin(wifiSsid.c_str(), wifiSenha.c_str());
  for (int i = 0; i < 40 && WiFi.status() != WL_CONNECTED; i++) delay(500);
  if (WiFi.status() != WL_CONNECTED) return false;
  configTime(0, 0, "pool.ntp.org", "time.google.com"); // TLS exige relógio certo
  for (int i = 0; i < 20 && time(nullptr) < 1700000000; i++) delay(500);
  Serial.println("Wi-Fi conectado: " + WiFi.localIP().toString());
  return true;
}
int postJson(const char* url, const String& corpo, const String& token, String& resposta) {
  WiFiClientSecure cliente;
  cliente.setCACert(CA_RAIZ);
  HTTPClient http;
  if (!http.begin(cliente, url)) return -1;
  http.addHeader("Content-Type", "application/json");
  if (token.length()) http.addHeader("Authorization", "Bearer " + token);
  http.setTimeout(15000);
  int status = http.POST(corpo);
  resposta = http.getString();
  http.end();
  return status;
}
bool ativarPlaca() {
  String corpo = "{\"codigo\":\"" + escaparJson(codigoPendente) +
    "\",\"mac\":\"" + WiFi.macAddress() +
    "\",\"firmware\":\"" FIRMWARE "\"}";
  String resposta;
  int status = postJson(URL_ATIVAR, corpo, "", resposta);
  Serial.printf("ativarPlaca HTTP %d\n", status);
  if (status != 200) return false;
  String id = campoJson(resposta, "deviceId");
  String token = campoJson(resposta, "deviceToken");
  if (!id.length() || !token.length()) return false;
  deviceId = id;
  deviceToken = token;
  codigoPendente = ""; // código é de uso único: apaga da placa
  salvarConfig();
  Serial.println("Placa ativada. device-id: " + deviceId);
  return true;
}
void enviarTelemetria() {
  float temp, resistencia;
  uint32_t tensaoMv;
  bool sensorOk = lerTemperaturaNTC(temp, resistencia, tensaoMv);
  String corpo = "{\"deviceId\":\"" + escaparJson(deviceId) +
    "\",\"sensorOk\":" + (sensorOk ? "true" : "false") +
    ",\"wifiRSSI\":" + String(WiFi.RSSI()) +
    ",\"firmware\":\"" FIRMWARE "\"";
  if (sensorOk) corpo += ",\"currentTemp\":" + String(temp, 2);
  corpo += "}";
  String resposta;
  int status = postJson(URL_TELEMETRIA, corpo, deviceToken, resposta);
  Serial.printf("telemetria HTTP %d temp=%.2f sensorOk=%d adc_mV=%u R_ntc=%.0f\n",
                status, temp, sensorOk, tensaoMv, resistencia);
  if (status == 401) { // token revogado: pede novo código no portal
    deviceId = ""; deviceToken = ""; salvarConfig();
    abrirPortal("Token revogado no painel. Gere um novo código de ativação e informe Wi-Fi + código.");
  }
}
void setup() {
  Serial.begin(115200);
  pinMode(PINO_LED, OUTPUT);
  pinMode(PINO_BOTAO, INPUT_PULLUP);
  pinMode(PINO_SENSOR, INPUT);
  analogReadResolution(12);
  analogSetPinAttenuation(PINO_SENSOR, ADC_11db);
  carregarConfig();
  Serial.println("RefrifastGo ESP32 " FIRMWARE " (NTC Carel GPIO32)");
  if (!wifiSsid.length()) { abrirPortal(""); return; }
  if (!conectarWifi()) {
    abrirPortal("Não conectou no Wi-Fi salvo. Confira rede/senha e informe um código válido.");
    return;
  }
  if (!deviceToken.length()) {
    if (!codigoPendente.length() || !ativarPlaca()) {
      abrirPortal("Código inválido, expirado ou já usado. Gere um novo código no painel e tente de novo.");
      return;
    }
  }
  enviarTelemetria();
  ultimaTelemetria = millis();
}
void loop() {
  if (portalAtivo) { dns.processNextRequest(); servidor.handleClient(); }
  // BOOT segurado por 5 s: apaga tudo e reabre o portal
  if (digitalRead(PINO_BOTAO) == LOW) {
    if (!botaoDesde) botaoDesde = millis();
    if (millis() - botaoDesde > 5000) { apagarConfig(); ESP.restart(); }
  } else botaoDesde = 0;
  digitalWrite(PINO_LED, portalAtivo ? (millis() / 300) % 2 : HIGH);
  if (!portalAtivo && deviceToken.length() &&
      millis() - ultimaTelemetria >= INTERVALO_TELEMETRIA_MS) {
    ultimaTelemetria = millis();
    if (WiFi.status() != WL_CONNECTED) conectarWifi();
    if (WiFi.status() == WL_CONNECTED) enviarTelemetria();
  }
  delay(20);
}
