# RefrifastGo ESP32 v6 — ativação automática

Sketch: `RefrifastGo_ESP32_v6/RefrifastGo_ESP32_v6.ino`

## Como funciona
1. No painel (aba **Cadastrar**), preencha a câmara e clique em
   **Gerar código de ativação da placa**. O painel mostra um código único
   (`XXXX-XXXX-XX`), de uso único e válido por 7 dias. Para uma câmara já
   cadastrada, use **Código placa** na lista (troca de placa/reativação).
2. Ligue a placa: ela abre o Wi-Fi `RefrifastGo-Setup-XXXX`. Conecte e
   abra `http://192.168.4.1`.
3. No portal informe **só** o Wi-Fi da loja (rede + senha) e o código.
   Não existe campo de device-id nem de token.
4. A placa chama a Cloud Function `ativarPlaca`, que gera o **device-id**
   e um **token seguro** (32 bytes) no servidor. A placa guarda os dois na
   NVS e apaga o código. No banco ficam só os hashes (SHA-256) do código e
   do token; `deviceSecrets/` e `activationCodes/` não têm leitura nem
   escrita para clientes nas regras do RTDB.
5. A telemetria vai a cada 60 s para `enviarTelemetria` com
   `Authorization: Bearer <token>`; a função grava `currentTemp`,
   `lastUpdated`, `online`, `sensorOk`, `wifiRSSI` em `devices/<id>` e o
   histórico em `temp_history/<id>` (1 ponto a cada 5 min).

## Hardware / Arduino IDE
- ESP32 Dev Module; sensor DS18B20 no **GPIO 4** com pull-up de 4,7 kΩ.
- Bibliotecas: **OneWire** e **DallasTemperature**.
- Segurar **BOOT por 5 s** apaga Wi-Fi/código/device-id/token e reabre o portal.
- **Revogar placa** no painel invalida o token; a placa volta ao portal
  pedindo um novo código.
- A CA raiz embutida (GlobalSign) vale até 28/01/2028: atualizar o
  firmware antes disso.

## Publicar as funções
```bash
firebase deploy --only functions:gerarCodigoAtivacao,functions:ativarPlaca,functions:enviarTelemetria,functions:revogarTokenPlaca,database --project refrifastgo
```
