# Referência da API

Base: `http://127.0.0.1:3000` (local) ou a rede interna do Compose. Respostas em JSON, exceto exportações e calendário.

## Autenticação e escopos

Toda rota exige `Authorization: Bearer <token>`, exceto `GET /health`. Query string e cookies são ignorados.

| Credencial | Alcance |
| --- | --- |
| Token de administração (`DOMAINHUNTER_API_TOKEN`) | Tudo, inclusive `/api-tokens` |
| Token `dh_…` com escopo `write` | Todas as rotas de domínio, notificações e configurações (GET, POST, PUT, PATCH, DELETE) |
| Token `dh_…` com escopo `read` | Somente `GET` e `HEAD` |

Códigos: `401` (ausente, inválido, expirado ou revogado, sempre com a mesma resposta), `403` (escopo insuficiente), `429` (mais de 20 falhas por minuto no IP, com `Retry-After`). Detalhes e exemplos de `curl` no [README](../README.md#autenticação-da-api).

## Rotas

Legenda de escopo: **R** leitura, **W** escrita, **A** administração.

### Saúde

| Rota | Escopo | Função |
| --- | --- | --- |
| `GET /health` | público | Estado do servidor |

### Domínios

| Rota | Escopo | Função |
| --- | --- | --- |
| `POST /domains` | W | Cadastra e consulta; reativa domínio removido |
| `POST /domains/batch` | W | Até 200 domínios; relatório por item (`created`, `duplicate`, `invalid`) |
| `POST /domains/import` | W | CSV ou JSON, até 1 MB |
| `GET /domains/export?format=csv\|json` | R | Exportação reimportável |
| `GET /domains` | R | Lista com filtros `q`, `tag`, `status`, `priority`, `monitoringState` e ordenação `sort` e `order` |
| `GET /domains/:id` | R | Um domínio |
| `PATCH /domains/:id` | W | `monitoringState`, `tags`, `notes` |
| `DELETE /domains/:id` | W | Remove o acompanhamento |
| `GET /domains/:id/timeline` | R | Eventos do domínio |
| `GET /domains/:id/changes` | R | Alterações observadas entre consultas WHOIS/RDAP; `limit` de 1 a 100 (padrão 20) |
| `GET /domains/:id/dns` | R | DNS atual e histórico de mudanças (monitoramento opt-in); `limit` de 1 a 50 (padrão 20) |
| `GET /domains/:id/ssl` | R | Certificado SSL atual e histórico (monitoramento opt-in); `limit` de 1 a 50 (padrão 20) |
| `POST /domains/:id/check` | W | Enfileira consulta manual |
| `GET /tags` | R | Tags em uso com contagem |
| `GET /stats` | R | Dados do dashboard |
| `GET /calendar.ics` | R | iCalendar; `?domain=<id>` para um domínio |
| `GET /events.rss` | R | Feed RSS 2.0 dos 50 eventos notificáveis mais recentes; `?domain=<id>` para um domínio |
| `GET /metrics` | R | Métricas no formato texto do Prometheus 0.0.4 |

### Notificações e preferências

| Rota | Escopo | Função |
| --- | --- | --- |
| `GET /notifications` | R | Notificações do painel |
| `GET /domains/:id/notifications` | R | Notificações de um domínio |
| `POST /notifications/:id/read` | W | Marca como lida |
| `POST /notifications/clear` | W | Limpa notificações |
| `GET /notification-preferences` | R | Preferências globais |
| `PUT /notification-preferences` | W | Substitui as regras globais |
| `POST /notification-preferences/bulk` | W | Uma regra para até 500 domínios |
| `GET /domains/:id/notification-preferences` | R | Valores efetivos do domínio |
| `PUT /domains/:id/notification-preferences` | W | Substitui as sobrescritas do domínio |
| `DELETE /domains/:id/notification-preferences` | W | Volta a herdar o padrão global |

### Configurações

| Rota | Escopo | Função |
| --- | --- | --- |
| `GET /settings` | R | E-mail e antecedências dos avisos |
| `PUT /settings` | W | Atualiza `expirationNoticeDaysList` (1 a 10 inteiros positivos, sem repetição) |
| `GET /app-settings` | R | Lista as configurações editáveis pela tela (ver abaixo) e quais segredos do ambiente estão definidos |
| `PUT /app-settings` | W | Salva sobrescritas: `{ "settings": { "chave": valor \| null } }`; `null` remove a sobrescrita e volta ao ambiente. Tudo ou nada: qualquer valor inválido responde `400 invalid_settings` com `errors` por chave e nada é gravado. Segredos e chaves desconhecidas são recusados com `400` |
| `POST /app-settings/test-email` | W | Envia um e-mail de teste ao destinatário configurado: 202 `{ "status": "sent" }`, 409 `email_not_configured` (SMTP ou destinatário incompletos) ou 502 `email_send_failed` com mensagem sem segredos |
| `POST /digest/send` | W | Pede o envio imediato do resumo semanal: 202 (`status: "queued"`, `requestId`) ou 409 `email_not_configured`. O worker envia no próximo ciclo |

### Tokens

| Rota | Escopo | Função |
| --- | --- | --- |
| `POST /api-tokens` | A | Cria token (`name`, `scope`, `expiresInDays`); o segredo aparece uma vez |
| `GET /api-tokens` | A | Lista sem segredos |
| `DELETE /api-tokens/:id` | A | Revoga (idempotente) |

## Corpos e formatos

- **Lote:** `{ "domains": ["a.com.br", "b.com.br"] }`.
- **Preferência:** `{ "preferences": [{ "eventType": "DOMAIN_AVAILABLE", "channel": "email", "enabled": true }] }`.
- **Preferência em lote:** `{ "domainIds": [1, 2], "eventType": "...", "channel": "...", "enabled": false }`.
- **Tipos de evento:** `DOMAIN_CREATED_MONITOR`, `DOMAIN_STATUS_CHANGED`, `DOMAIN_RENEWED`, `DOMAIN_EXPIRATION_CHANGED`, `DOMAIN_APPROACHING_EXPIRATION`, `DOMAIN_POST_EXPIRATION`, `DOMAIN_RELEASE_DETECTED`, `DOMAIN_ENTERED_RELEASE`, `CANDIDATURE_WINDOW_OPEN`, `CANDIDATURE_WINDOW_CLOSED`, `COMPETITIVE_PROCESS_DETECTED`, `RELEASE_RESULT_PUBLISHED`, `DOMAIN_AVAILABLE`, `DOMAIN_UNAVAILABLE`, `CHECK_FAILED`, `DNS_CHANGED`, `SSL_CHANGED`, `SSL_EXPIRING`, `SSL_INVALID` e os de liberação `EXPIRATION_APPROACHING`, `RELEASE_DETECTED`, `RELEASE_CANDIDATURE_OPEN`, `RELEASE_COMPETITIVE`, `RELEASE_CLOSED`.
- **Canais:** `dashboard`, `email`, `ntfy`, `discord`, `telegram`, `apprise` (só os ativos na instância aparecem nas respostas).
- **Alterações observadas** (`GET /domains/:id/changes`): `{ "domainId": "...", "changes": [{ "observedAt": "2026-08-11T12:00:00.000Z", "source": "whois", "changes": [{ "campo": "owner", "antes": "A", "depois": "B" }] }] }`, mais novas primeiro. `campo` é `exists`, `owner`, `ownerId`, `expiresAt`, `createdAt`, `changedAt`, `status` ou `nameServers`. Em `status` e `nameServers`, `antes` e `depois` são listas e vêm também `adicionados` e `removidos`. Cada fonte (`whois`, `rdap`) é comparada com a consulta anterior dela mesma; o primeiro instantâneo não gera entrada. `limit` fora de 1 a 100 responde `400 invalid_limit`.
- **DNS** (`GET /domains/:id/dns`): `{ "domainId": "...", "enabled": true, "intervalHours": 24, "current": { "observedAt": "2026-08-11T12:00:00.000Z", "records": { "A": ["1.1.1.1"], "AAAA": [], "MX": ["10 mx.exemplo.com.br"], "NS": ["a.dns.br"], "TXT": [], "CNAME": [] } }, "history": [{ "observedAt": "...", "changes": [{ "tipo": "A", "antes": ["1.1.1.1"], "depois": ["2.2.2.2"], "adicionados": ["2.2.2.2"], "removidos": ["1.1.1.1"] }] }] }`. Os registros vêm ordenados e sem repetição; `MX` no formato `prioridade servidor`. `current` é `null` enquanto não houve leitura (ou com o monitoramento desligado); `history` traz só as mudanças (a primeira leitura é a linha de base e não gera entrada), mais novas primeiro. `limit` fora de 1 a 50 responde `400 invalid_limit`.
- **SSL** (`GET /domains/:id/ssl`): `{ "domainId": "...", "enabled": true, "intervalHours": 24, "current": { "observedAt": "2026-08-11T12:00:00.000Z", "state": "valid", "daysRemaining": 62, "certificate": { "fingerprint": "AA:BB:...", "issuer": "CN=R3, O=Let's Encrypt, C=US", "subject": "CN=exemplo.com.br", "sans": ["exemplo.com.br"], "validFrom": "...", "validTo": "...", "authorized": true, "authorizationError": null } }, "history": [{ "observedAt": "...", "state": "valid", "fingerprint": "AA:BB:...", "validTo": "..." }] }`. `state` é `valid`, `expiring` (faltam 30 dias ou menos, ou já expirou), `invalid` (cadeia não confiável) ou `none` (sem HTTPS; `certificate` e `daysRemaining` ficam `null`). `current` é `null` enquanto não houve leitura (ou com o monitoramento desligado); `history` traz um item por instantâneo (só gravados quando o fingerprint ou a confiança mudam), mais novos primeiro. `limit` fora de 1 a 50 responde `400 invalid_limit`.
- **Configurações da tela** (`GET /app-settings`): `{ "settings": [{ "key": "dns_interval_hours", "envVar": "DOMAINHUNTER_DNS_INTERVAL_HOURS", "section": "monitoring", "type": "int", "label": "...", "description": "...", "value": 12, "source": "env", "default": 24 }], "secrets": [{ "envVar": "DOMAINHUNTER_SMTP_PASS", "label": "Senha do SMTP", "configured": true }] }`. `source` é `db` (definido na tela), `env` ou `default`; `value` e `default` vêm tipados (`int`, `bool`, `text`, `list`). `secrets` informa só `configured`, nunca o valor. Chaves: `weekly_digest_day` (0 a 6; vazio desliga), `weekly_digest_hour` (0 a 23), `notification_email_to`, `smtp_host`, `smtp_port`, `smtp_secure`, `smtp_user`, `smtp_from`, `dns_monitor`, `dns_interval_hours`, `dns_servers`, `ssl_monitor`, `ssl_interval_hours` e `public_url` (só http/https, sem usuário e senha). `PUT` devolve a mesma listagem mais `changed` (chaves alteradas). Servidor e worker releem a cada requisição e a cada ciclo.
- **CSV:** colunas e regras em [Formato do CSV](../README.md#formato-do-csv-de-importação-e-exportação).
- **Herança de alertas:** [regra de herança](../README.md#regra-de-herança-dos-alertas).

## Rotas do painel

O painel (`apps/web`) usa cookie de sessão obtido em `/login`. Páginas: `/` (dashboard), `/domains`, `/domains/new`, `/domains/import`, `/domains/export`, `/domains/:id`, `/notifications`, `/notifications/preferences`, `/settings` (alertas, configurações editáveis e e-mail de teste) e `/settings/tokens`, além de `/calendar.ics` e `/events.rss`. As ações (consultar, pausar, editar tags e notas, preferências, remover, revogar token) são formulários `POST` nas mesmas páginas.

## Feed RSS e métricas

### `GET /events.rss`

RSS 2.0 (`Content-Type: application/rss+xml; charset=utf-8`) com os 50 eventos mais recentes de domínios não removidos, apenas dos tipos notificáveis (os mesmos das preferências; `CHECK_SUCCEEDED` e `NOTIFICATION_SENT` ficam de fora). Cada item tem título em português (`Disponível para registro: exemplo.com.br`), `guid` com o id do evento (`isPermaLink="false"`), `pubDate` RFC 822 e `description` com a mudança de valor, quando houver. O `link` aponta para `<DOMAINHUNTER_PUBLIC_URL>/domains/<id>`; sem `DOMAINHUNTER_PUBLIC_URL` os links são omitidos. `?domain=<id>` limita a um domínio (404 se não existir). Todo texto é escapado para XML.

Leitores de RSS comuns não enviam o cabeçalho `Authorization`, e **o token não é aceito na query string**. Use o proxy do painel, que exige login: `https://painel.exemplo/events.rss`. Para clientes que enviam cabeçalhos, use a API com um token `read`:

```bash
curl -H "Authorization: Bearer dh_..." http://127.0.0.1:3000/events.rss
```

### `GET /metrics`

Formato texto do Prometheus 0.0.4 (`text/plain; version=0.0.4`), todas como `gauge`, com `# HELP` e `# TYPE`:

| Métrica | Rótulo | Observação |
| --- | --- | --- |
| `domainhunter_domains` | `status` | Domínios não removidos por estado |
| `domainhunter_domains_by_phase` | `phase` | Fases A a E |
| `domainhunter_domains_by_priority` | `priority` | |
| `domainhunter_domains_monitoring` | `state` | `ACTIVE` e `PAUSED` |
| `domainhunter_expirations_within_days` | `days` (`7`, `30`, `90`) | Expirações entre agora e agora + N dias (cumulativo) |
| `domainhunter_notifications` | `status` | Total acumulado por status |
| `domainhunter_jobs_pending` | | Consultas agendadas pendentes |
| `domainhunter_events_total` | `type` | Eventos **dos últimos 30 dias** (janela fixa para manter a consulta barata) |
| `domainhunter_ssl_certificates` | `state` (`valid`, `expiring`, `invalid`, `none`) | Último instantâneo SSL de cada domínio monitorado; zeros com o monitoramento desligado. Não há série por domínio (cardinalidade alta) |
| `domainhunter_build_info` | `version` | Sempre 1; versão de `DOMAINHUNTER_VERSION` |

Exemplo de `scrape_config` (o Prometheus envia o token como Bearer):

```yaml
scrape_configs:
  - job_name: domainhunter
    metrics_path: /metrics
    authorization:
      type: Bearer
      credentials: dh_SEU_TOKEN_DE_LEITURA
    static_configs:
      - targets: ["domainhunter-server:3000"]
```

Use um token `read` criado em `/settings/tokens`; `credentials_file` também funciona para não deixar o segredo no YAML.
