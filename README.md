<p align="center">
  <img src="docs/logo.svg" alt="Logo do DomainHunter" width="120" height="120" />
</p>

# DomainHunter

Aplicação para acompanhar domínios `.br`. O painel permite cadastrar domínios, consultar o estado observado, ver o histórico de eventos, solicitar uma verificação, pausar o acompanhamento e configurar notificações.

O cadastro consulta WHOIS, RDAP e ISAVAIL do Registro.br. A disponibilidade só é confirmada por uma resposta válida do ISAVAIL. Erros de consulta preservam o último estado confirmado.

## Documentação

| Documento | Conteúdo |
| --- | --- |
| [Funcionalidades](docs/funcionalidades.md) | O que o DomainHunter faz hoje: cadastro, fases de consulta, liberação, notificações, calendário e segurança |
| [Arquitetura](docs/arquitetura.md) | Componentes, fluxo de uma consulta, banco de dados e migrações, decisões importantes |
| [Referência da API](docs/api.md) | Rotas, escopos de token, corpos e formatos |
| [Configuração e publicação](docs/configuracao.md) | Variáveis de ambiente, Docker Compose, proxy reverso e backup |
| [Notas de versão](docs/notas-de-versao.md) | Mudanças por pull request, incompatibilidades, limitações conhecidas e próximas fases |

Também há READMEs das fontes de dados: [WHOIS](packages/providers/src/whois/README.md) e [ISAVAIL](packages/providers/src/isavail/README.md).

## Capturas de tela

### Painel em modo claro

![Lista de domínios monitorados no modo claro](docs/capturas/painel-claro.png)

### Painel em modo escuro

![Lista de domínios monitorados no modo escuro](docs/capturas/painel-escuro.png)

### Cadastro de domínio

![Formulário de cadastro de domínio](docs/capturas/cadastrar-dominio.png)

### Notificações

![Página de notificações](docs/capturas/notificacoes.png)

### Configurações de alertas

![Página de configurações de alertas](docs/capturas/configuracoes.png)

## Estrutura

| Diretório | Responsabilidade |
| --- | --- |
| `apps/web` | Painel web com autenticação por senha e páginas renderizadas no servidor |
| `apps/server` | API HTTP para domínios, eventos, notificações e configurações |
| `apps/automations` | Worker de tarefas agendadas e envio de e-mails |
| `packages/domain-core` | Regras de estado, eventos e persistência SQLite |
| `packages/providers` | Clientes WHOIS, RDAP, ISAVAIL e listas de liberação |
| `packages/notifications` | Criação e entrega de notificações |

O servidor e o worker compartilham o mesmo banco SQLite. Por padrão, o arquivo fica em `data/domainhunter.sqlite` e é criado automaticamente. O diretório `data/` não é versionado.

## Requisitos

- Node.js 24 ou superior
- pnpm 9 ou superior

## Executar localmente

```bash
pnpm install
pnpm dev
```

O painel abre em <http://127.0.0.1:8080> e a API em <http://127.0.0.1:3000>. O worker roda em paralelo. Para iniciar um processo por terminal:

```bash
pnpm --filter @domainhunter/server dev
pnpm --filter @domainhunter/web dev
pnpm --filter @domainhunter/automations dev
```

> **Mudança incompatível:** a API agora exige autenticação por token em todas as rotas, exceto `GET /health`. O servidor e o painel **recusam iniciar** sem `DOMAINHUNTER_API_TOKEN`. Clientes existentes (scripts, integrações) precisam enviar `Authorization: Bearer <token>`; veja [Autenticação da API](#autenticação-da-api).

Antes de iniciar, gere e exporte o token de administração (o mesmo valor para o servidor e o painel):

```bash
export DOMAINHUNTER_API_TOKEN="$(openssl rand -base64 48)"
pnpm dev
```

Só para desenvolvimento local, é possível desligar a autenticação de forma explícita com `DOMAINHUNTER_API_AUTH=disabled` (o servidor registra um aviso bem visível na inicialização). Não existe modo desligado por omissão.

Sem `DOMAINHUNTER_PASSWORD`, o painel usa a senha padrão `domainhunter`; defina uma senha própria antes de permitir acesso de outras pessoas.

## Configuração

Resumo semanal, e-mail/SMTP (sem a senha), monitoramento de DNS e SSL e a URL pública também podem ser editados na tela `/settings`, sem reiniciar: valor salvo, depois variável de ambiente, depois padrão (veja [Configurar pela tela](docs/configuracao.md#configurar-pela-tela)). Senhas, tokens e webhooks continuam só no ambiente.

O arquivo [`.env.example`](./.env.example) lista as variáveis disponíveis. Para usar uma variável na execução local com `pnpm dev`, exporte-a no terminal antes de iniciar os processos; o `pnpm` não carrega `.env` automaticamente.

| Cenário | Variáveis necessárias |
| --- | --- |
| Teste local | `DOMAINHUNTER_API_TOKEN` (ou `DOMAINHUNTER_API_AUTH=disabled`, só em desenvolvimento) |
| Painel com senha própria | `DOMAINHUNTER_PASSWORD` |
| Docker Compose | `DOMAINHUNTER_PASSWORD` e `DOMAINHUNTER_API_TOKEN` (obrigatórias; o Compose recusa iniciar sem elas) |
| Alertas por e-mail | `DOMAINHUNTER_NOTIFICATION_EMAIL_TO`, `DOMAINHUNTER_SMTP_HOST` e `DOMAINHUNTER_SMTP_FROM`; usuário e senha se exigidos pelo servidor SMTP |

O servidor e o worker usam o mesmo caminho padrão para o banco local. No Docker Compose, o caminho compartilhado já está configurado. Assim, `DOMAINHUNTER_DB_PATH` só precisa ser definido se você escolher outro local de armazenamento.

| Variável | Uso |
| --- | --- |
| `DOMAINHUNTER_PASSWORD` | Senha do painel; obrigatória no Docker Compose; a sessão expira em 12 horas |
| `DOMAINHUNTER_API_TOKEN` | Token de administração da API (mínimo 32 caracteres, sem espaços). Obrigatório no servidor e no painel; o painel o envia em `Authorization: Bearer` e ele nunca chega ao navegador. Gere com `openssl rand -base64 48` |
| `DOMAINHUNTER_API_AUTH` | Único valor aceito: `disabled`, que desliga a autenticação da API (aviso na inicialização). Apenas para desenvolvimento local |
| `DOMAINHUNTER_TRUST_PROXY` | Opcional: `true` usa o primeiro valor de `X-Forwarded-For` como IP do cliente no limitador de falhas; padrão desligado. Só atrás de proxy confiável |
| `DOMAINHUNTER_PUBLIC_URL` | Opcional, no servidor da API: URL pública do painel (ex.: `https://painel.exemplo`, com prefixo se houver), base dos links do feed RSS. Sem ela, os itens não têm link |
| `DOMAINHUNTER_VERSION` | Opcional, no servidor da API: valor do rótulo `version` em `domainhunter_build_info` (padrão `0.1.0`) |
| `DOMAINHUNTER_DB_PATH` | Caminho do banco SQLite compartilhado pelo servidor e worker |
| `DOMAINHUNTER_API_URL` | Endereço da API usado pelo painel; padrão `http://127.0.0.1:3000` |
| `HOST` e `PORT` | Endereço e porta de escuta de cada processo |
| `INITIAL_CHECK_MIN_INTERVAL_MS` | Lido pelo worker: intervalo mínimo entre as consultas iniciais (jobs `INITIAL`, inclusive os enfileirados por lote e importação); padrão 500 ms. Ao receber `RATE_LIMIT` de uma fonte, o worker pausa 5 s (dobrando até 60 s) antes da próxima consulta; o domínio é mantido e o job é tentado de novo |
| `DOMAINHUNTER_POLL_MS` | Intervalo de consulta da fila pelo worker; padrão 5000 ms |
| `DOMAINHUNTER_NOTIFICATION_EMAIL_TO` | Destinatário dos alertas por e-mail |
| `DOMAINHUNTER_SMTP_*` | Configuração SMTP para envio por e-mail; sem host, os alertas ficam apenas no painel |
| `DOMAINHUNTER_WEEKLY_DIGEST_DAY`, `DOMAINHUNTER_WEEKLY_DIGEST_HOUR` | Lidas pelo worker: resumo semanal por e-mail. `DAY` de 0 (domingo) a 6 (sábado); ausente ou vazio desliga. `HOUR` de 0 a 23 no fuso America/Sao_Paulo, padrão 8. Valores inválidos desligam e registram aviso. Usa o mesmo SMTP e destinatário dos alertas; sem eles, não envia |
| `DOMAINHUNTER_DNS_MONITOR`, `DOMAINHUNTER_DNS_INTERVAL_HOURS`, `DOMAINHUNTER_DNS_SERVERS` | Monitoramento de DNS, opt-in. `DOMAINHUNTER_DNS_MONITOR=true` liga (padrão desligado; defina no worker e no servidor, para a API informar o estado). `INTERVAL_HOURS`: frequência por domínio, padrão 24, mínimo 1. `SERVERS`: servidores DNS separados por vírgula (opcional; padrão os do sistema). Só domínios ACTIVE; mudanças geram o evento `DNS_CHANGED` (prioridade média) |
| `DOMAINHUNTER_SSL_MONITOR`, `DOMAINHUNTER_SSL_INTERVAL_HOURS` | Monitoramento de certificado SSL, opt-in. `DOMAINHUNTER_SSL_MONITOR=true` liga (padrão desligado; defina no worker e no servidor). `INTERVAL_HOURS`: frequência por domínio, padrão 24, mínimo 1. Só lê o certificado na porta 443 (tempo limite de 8 s). Só domínios ACTIVE; gera `SSL_CHANGED`, `SSL_EXPIRING` (30, 14, 7 e 3 dias) e `SSL_INVALID` |
| `NTFY_URL`, `NTFY_TOPIC` | Canal ntfy (obrigatórias); autenticação opcional por `NTFY_TOKEN` (Bearer) ou `NTFY_USER` e `NTFY_PASSWORD` (Basic) |
| `DISCORD_WEBHOOK_URL` | Canal Discord: URL do webhook do canal |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Canal Telegram (ambas obrigatórias), via `sendMessage` da Bot API |
| `TELEGRAM_API_URL` | Opcional: base alternativa da Bot API (padrão `https://api.telegram.org`), usada em testes e atrás de proxies; só tem efeito com o canal Telegram configurado |
| `APPRISE_API_URL`, `APPRISE_URLS` ou `APPRISE_KEY` | Canal Apprise: endereço da API REST e as URLs de destino (separadas por vírgula) ou a chave de configuração; `APPRISE_TAG` é opcional |
| `WEB_PORT` | Porta local publicada pelo Docker Compose; padrão 6645 |
| `REGISTRO_BR_URL` | Endereço do Registro.br usado pelo painel |

No Docker Compose, as variáveis de canais de notificação são declaradas uma só vez (`x-notification-env`) e chegam ao `server`, que define quais canais a matriz de preferências oferece, e ao `automations`, que faz as entregas. Basta preenchê-las no `.env`; nenhum valor sensível fica no `docker-compose.yml`.

Cada canal de webhook (ntfy, Discord, Telegram e Apprise) só é ativado quando todas as suas variáveis obrigatórias estão presentes; os demais são ignorados sem erro. Eles recebem os mesmos alertas do e-mail (prioridade acima de baixa), com deduplicação e nova tentativa independentes por canal, de modo que a falha de um não afeta os outros. Cada requisição tem limite de 10 s; respostas HTTP 4xx (exceto 429) são falhas definitivas, e 429, 5xx, falhas de rede e timeouts são tentados de novo, até 5 tentativas, com espera crescente de 30 s, 2 min e 10 min entre elas; o cabeçalho `Retry-After` do servidor (em segundos ou data HTTP, limitado a 1 h) é respeitado quando pede uma espera maior. O envio de cada notificação é reservado antes de sair, então ciclos sobrepostos do worker nunca enviam duas vezes, e uma reserva abandonada por queda do worker é recuperada após 5 min. Tokens e URLs de webhook nunca são registrados nas mensagens de erro.

O painel armazena um e-mail de alerta e a antecedência de aviso de expiração. O envio pelo worker depende da configuração SMTP e de `DOMAINHUNTER_NOTIFICATION_EMAIL_TO` no ambiente.

## Publicar com Docker Compose

```bash
cp .env.example .env
# No arquivo .env, descomente DOMAINHUNTER_PASSWORD e escolha uma senha forte.
# Defina também DOMAINHUNTER_API_TOKEN (gere com: openssl rand -base64 48).
docker compose up -d --build
```

O Compose inicia painel, API e worker. O painel é publicado somente em `127.0.0.1:6645` por padrão; altere `WEB_PORT` se necessário. Para acesso externo, configure um proxy reverso com HTTPS apontando para essa porta. O Compose exige `DOMAINHUNTER_API_TOKEN` (sem valor padrão) e o repassa ao `server` e ao `web`. A API fica na rede interna do Compose. O volume `domainhunter-data` conserva o banco entre reinicializações.

## Logs

Server, painel e worker escrevem logs estruturados no stdout/stderr (`docker logs -f domainhunter-web`). Ajuste com `DOMAINHUNTER_LOG_LEVEL` (`debug`, `info`, `warn`, `error`, `silent`) e `DOMAINHUNTER_LOG_FORMAT` (`text` ou `json`). Detalhes e a lista de eventos em [docs/configuracao.md](docs/configuracao.md#logs-e-observabilidade).

## Verificação

```bash
bash scripts/verify.sh
```

O script instala dependências com o lockfile, verifica os tipos em todos os pacotes e executa os testes. A integração contínua roda o mesmo comando em pushes e pull requests.

## Autenticação da API

Todas as rotas exigem `Authorization: Bearer <token>`, exceto `GET /health` (público). O token vai **somente** no cabeçalho: query string e cookies são ignorados. Sem credencial, ou com token inválido, expirado ou revogado, a resposta é sempre a mesma: `401` com `WWW-Authenticate: Bearer` e corpo JSON genérico (não revela o motivo). Escopo insuficiente responde `403`.

- **Token de administração:** `DOMAINHUNTER_API_TOKEN`. Escopo total e o único que gerencia tokens. Gere um forte com `openssl rand -base64 48`. O servidor não sobe sem ele (nem com menos de 32 caracteres).
- **Tokens de API** (para scripts e integrações), criados com o token de administração ou pela página `/settings/tokens` do painel. Formato `dh_` + 32 bytes aleatórios em base64url, exibido **uma única vez** na criação. O banco guarda só o hash SHA-256, o prefixo (8 primeiros caracteres) e metadados; o token nunca é registrado em logs nem aparece nas listagens. Escopos: `read` (apenas `GET` e `HEAD`) e `write` (todos os métodos de domínio). Tokens do banco nunca acessam as rotas de gestão. Máximo de 50 tokens ativos; `last_used_at` é atualizado no máximo 1 vez por minuto.
- **Limite de falhas:** 20 tokens Bearer inválidos, expirados ou revogados por minuto, por IP de origem, resultam em `429` com `Retry-After` para as próximas requisições inválidas daquele IP. A credencial é sempre avaliada: um token válido passa mesmo com o IP bloqueado e zera o contador. Requisições sem cabeçalho `Authorization` respondem `401` e não contam como falha. O IP vem de `remoteAddress`; com `DOMAINHUNTER_TRUST_PROXY=true` usa-se o primeiro valor de `X-Forwarded-For`. **Ligue isso só atrás de um proxy confiável que sobrescreva o cabeçalho**; caso contrário qualquer cliente forja o próprio IP. A memória do limitador é limitada (10 mil IPs).
- **Painel:** envia o token de administração em todas as chamadas à API; ele existe só no servidor do painel. A página `/settings/tokens` (exige login) lista, cria e revoga tokens; os formulários rejeitam `Origin` diferente de `Host` além do cookie `SameSite=Lax`.

| Método e rota | Função (somente token de administração) |
| --- | --- |
| `POST /api-tokens` | Corpo `{ "name": "ci", "scope": "read" \| "write", "expiresInDays": 30 }` (`name` de 1 a 64 caracteres; `expiresInDays` opcional, de 1 a 3650). Responde `201` com o token em claro, uma única vez. `409` ao atingir 50 tokens ativos |
| `GET /api-tokens` | Lista sem segredo: `id`, `name`, `prefix`, `scope`, `createdAt`, `expiresAt`, `lastUsedAt`, `revokedAt` |
| `DELETE /api-tokens/:id` | Revoga o token (idempotente; `404` se o id não existe) |

```bash
export API=http://127.0.0.1:3000
export ADMIN="$DOMAINHUNTER_API_TOKEN"

# criar um token somente leitura, válido por 90 dias (guarde o campo "token")
curl -s -X POST "$API/api-tokens" -H "Authorization: Bearer $ADMIN" \
  -H 'content-type: application/json' \
  -d '{"name":"relatorio","scope":"read","expiresInDays":90}'

# listar e revogar
curl -s "$API/api-tokens" -H "Authorization: Bearer $ADMIN"
curl -s -X DELETE "$API/api-tokens/<id>" -H "Authorization: Bearer $ADMIN"

# usar o token criado
curl -s "$API/domains" -H "Authorization: Bearer dh_..."
```

O worker (`automations`) acessa apenas o banco e não usa a API, portanto não precisa do token.

## API

| Método e rota | Função |
| --- | --- |
| `GET /health` | Estado do servidor (público) |
| `POST /domains` | Cadastra um domínio `.br` e executa a consulta inicial. Um domínio removido anteriormente é reativado (mesmo `id`, monitoramento reiniciado, tags e notas substituídas, histórico de eventos preservado) |
| `POST /domains/batch` | Cadastra até 200 domínios: corpo `{ "domains": ["a.com.br", ...] }`. Responde 200 com `results`, um item por domínio: `{ domain, status: "created" \| "duplicate" \| "invalid", id?, error? }`. Um item inválido ou duplicado não impede os demais; o cadastro é imediato: as consultas iniciais não rodam na requisição, ficam enfileiradas como jobs `INITIAL` e o worker as executa espaçadas (veja `INITIAL_CHECK_MIN_INTERVAL_MS`), então os domínios aparecem com estado `UNKNOWN` até o worker consultá-los. Domínios removidos são reativados |
| `POST /domains/import` | Importa a partir do corpo cru (máx. 1 MB) em `text/csv` ou `application/json` (array de strings ou de objetos com `domain`, `priority`, `monitoring_state`, `tags`, `notes`). Mesmo relatório (e mesmo cadastro imediato com consultas enfileiradas) do lote, com `line` para CSV. Veja o formato abaixo |
| `GET /domains/export?format=csv\|json` | Exporta todos os domínios não removidos (padrão `csv`) como anexo (`Content-Disposition: attachment`). O arquivo pode ser reimportado |
| `GET /domains` | Lista domínios acompanhados, com `tags` e `notes`. Filtros combináveis na query string: `q` (trecho do domínio ou das notas), `tag` (repetível; o domínio precisa ter todas), `status`, `priority`, `monitoringState`; ordenação com `sort` (`domain`, `expiration_at`, `next_check_at`, `created_at`) e `order` (`asc` ou `desc`; valores nulos ficam no fim). Valor inválido responde 400 com `message` explicando o erro. Exemplo: `/domains?tag=cliente&priority=HIGH&sort=expiration_at&order=asc` |
| `GET /tags` | Lista as tags em uso com a contagem de domínios: `{ "tags": [{ "name": "cliente", "count": 3 }] }` |
| `GET /stats` | Números do dashboard em JSON: `generatedAt` (ISO 8601), `totals` (`domains`, `active`, `paused`, `available`), `byStatus`, `byPhase` (A a E) e `byPriority` (todas as chaves, com zero quando vazio), `byTag` (10 mais usadas), `upcomingExpirations` e `upcomingReleases` (10 mais próximas, com `daysLeft` e `daysUntilStart`), `expirationTimeline` (12 meses a partir do atual, `{ month: "2026-08", count }`) e `recentActivity` (30 dias, `{ date, total, critical, high }`). Considera só domínios não removidos e usa consultas agregadas (`GROUP BY`) |
| `GET /domains/:id` | Consulta um domínio |
| `GET /domains/:id/timeline` | Lista seus eventos |
| `GET /domains/:id/changes` | Alterações observadas entre consultas WHOIS/RDAP (titular, expiração, nameservers, status): `{ "changes": [{ observedAt, source, changes: [{ campo, antes, depois }] }] }`, mais novas primeiro; `limit` de 1 a 100 (padrão 20). Veja [docs/api.md](docs/api.md) |
| `GET /domains/:id/dns` | DNS atual e histórico de mudanças: `{ enabled, intervalHours, current: { observedAt, records } \| null, history: [{ observedAt, changes: [{ tipo, antes, depois, adicionados, removidos }] }] }`, mais novas primeiro; `limit` de 1 a 50 (padrão 20). Registros A, AAAA, MX, NS, TXT e CNAME. Sem monitoramento ligado, `enabled` é `false` e não há dados. Veja [docs/api.md](docs/api.md) |
| `GET /domains/:id/ssl` | Certificado SSL atual e histórico: `{ enabled, intervalHours, current: { observedAt, state, daysRemaining, certificate } \| null, history: [{ observedAt, state, fingerprint, validTo }] }`. `state` é `valid`, `expiring` (30 dias ou menos), `invalid` ou `none` (sem HTTPS); `limit` de 1 a 50 (padrão 20). Sem monitoramento ligado, `enabled` é `false` e não há dados. Veja [docs/api.md](docs/api.md) |
| `POST /domains/:id/check` | Enfileira uma consulta manual |
| `PATCH /domains/:id` | Aceita `monitoringState` (`ACTIVE` ou `PAUSED`), `tags` (lista que substitui o conjunto) e `notes` (texto ou `null`), juntos ou separados. Tags: até 10 por domínio, 1 a 32 caracteres (letras, números, hífen e underscore), normalizadas em minúsculas. Notas: até 2000 caracteres. Entrada inválida responde 400 |
| `DELETE /domains/:id` | Remove o acompanhamento |
| `GET /notifications` | Lista notificações do painel |
| `GET /calendar.ics` | Exporta um calendário iCalendar (`text/calendar`) com um evento de dia inteiro por expiração (com alarmes nas antecedências configuradas) e por janela de liberação (candidaturas e resultado). Domínios pausados entram; removidos não. Use `?domain=<id>` para um domínio só. O painel serve o mesmo conteúdo em `/calendar.ics` (exige login) e oferece o link "Exportar calendário (.ics)" na lista e na página do domínio |
| `GET /events.rss` | Feed RSS 2.0 (`application/rss+xml`) com os 50 eventos notificáveis mais recentes (os mesmos tipos das preferências; sem `CHECK_SUCCEEDED` e `NOTIFICATION_SENT`), título em português, `guid` estável (id do evento, `isPermaLink="false"`), `pubDate` RFC 822 e link para a página do domínio no painel (exige `DOMAINHUNTER_PUBLIC_URL`). `?domain=<id>` filtra um domínio. O painel serve o mesmo feed em `/events.rss` (exige login). Veja [Feed RSS e métricas](docs/api.md#feed-rss-e-métricas) |
| `GET /metrics` | Métricas Prometheus (texto 0.0.4): domínios por estado, fase, prioridade e monitoramento, expirações em 7/30/90 dias, notificações por status, consultas pendentes, eventos por tipo (últimos 30 dias), certificados SSL por estado (`domainhunter_ssl_certificates`) e `domainhunter_build_info`. Escopo de leitura, com Bearer |
| `GET /settings` | Consulta as configurações de notificação (e-mail, `expirationNoticeDays` como inteiro com a maior antecedência, para compatibilidade, e `expirationNoticeDaysList` com a lista completa, padrão `[90, 30, 7, 2]`) |
| `GET /app-settings` | Lista as configurações editáveis pela tela, com valor, origem (`db`, `env` ou `default`), padrão e variável de ambiente correspondente, e quais segredos do ambiente estão definidos (`configured`, nunca o valor) |
| `PUT /app-settings` | Escrita. `{ "settings": { "chave": valor \| null } }`; `null` volta ao ambiente; tudo ou nada, com `400` e mensagem por chave. Segredos são recusados |
| `POST /app-settings/test-email` | Escrita. Envia um e-mail de teste: 202, 409 sem SMTP/destinatário, 502 se o envio falhar (mensagem sem segredos) |
| `POST /digest/send` | Pede o envio imediato do resumo semanal para teste (escopo de escrita): 202 com `{ status: "queued", requestId }`, ou 409 se SMTP e `DOMAINHUNTER_NOTIFICATION_EMAIL_TO` não estão configurados. O worker entrega no próximo ciclo; pedidos pendentes são reaproveitados. O painel oferece o botão "Enviar resumo agora" em `/settings` |
| `PUT /settings` | Atualiza e-mail e antecedências dos avisos de expiração: lista de 1 a 10 inteiros positivos, sem repetição, ordenada de forma decrescente; aceita `expirationNoticeDaysList` (lista) ou `expirationNoticeDays` (lista ou inteiro único, tratado como lista de um item); se ambos forem enviados, a lista vence |

| `GET /notification-preferences` | Preferências globais de alerta: `{ "channels": [...], "preferences": [{ "eventType", "channel", "enabled", "inherited" }] }`, uma entrada por evento e canal ativo. `inherited: true` indica que o valor vem do padrão (nenhuma regra salva) |
| `PUT /notification-preferences` | Substitui o conjunto de regras globais: `{ "preferences": [{ "eventType", "channel", "enabled" }] }`. `eventType` e `channel` desconhecidos, regras repetidas ou `enabled` não booleano respondem 400 |
| `GET /domains/:id/notification-preferences` | Valores efetivos para o domínio; `inherited: true` quando vêm do padrão global (ou do comportamento padrão, habilitado) |
| `PUT /domains/:id/notification-preferences` | Substitui as sobrescritas do domínio (mesmo corpo do `PUT` global) |
| `DELETE /domains/:id/notification-preferences` | Remove as sobrescritas do domínio, que volta a herdar o padrão global |
| `POST /notification-preferences/bulk` | Aplica uma regra a vários domínios: `{ "domainIds": [...], "eventType", "channel", "enabled" }`, no máximo 500 ids. Responde `{ "applied": n, "unknown": [ids não encontrados] }` |

As respostas listam só os canais ativos na instância: `dashboard` (painel) sempre; `email` com `DOMAINHUNTER_SMTP_HOST` e `DOMAINHUNTER_NOTIFICATION_EMAIL_TO`; `ntfy`, `discord`, `telegram` e `apprise` quando as variáveis obrigatórias de cada um estão presentes.

### Regra de herança dos alertas

Para um evento, um domínio e um canal, o worker decide nesta ordem:

1. O canal `dashboard` (painel) nunca é desativado para eventos de prioridade `CRITICAL` ou `HIGH`, mesmo que exista regra em contrário, para não silenciar alertas críticos por engano.
2. Vale a regra do próprio domínio, se existir.
3. Senão, a regra global.
4. Senão, o comportamento anterior: o canal fica habilitado.

Um evento sem nenhum canal habilitado não gera notificação, mas continua na linha do tempo do domínio. No painel web, `/notifications/preferences` edita o padrão global, a página de cada domínio mostra as células "herdado do padrão" com o botão "Restaurar padrão", e a lista de domínios permite selecionar vários e usar "Definir alerta".

### Formato do CSV de importação e exportação

- Cabeçalho obrigatório `domain`; colunas opcionais `priority` (`CRITICAL`, `HIGH`, `MEDIUM`, `LOW`; padrão `LOW`), `priority_manual` (`true`/`false`), `monitoring_state` (`ACTIVE`, `PAUSED`; padrão `ACTIVE`), `tags` (separadas por `;`, ex.: `cliente;vip`) e `notes` (texto livre). Os nomes de colunas não diferenciam maiúsculas de minúsculas e colunas desconhecidas são ignoradas.
- Separador `,` ou `;` (detectado no cabeçalho), BOM UTF-8, campos entre aspas (`""` escapa aspas) e linhas em branco são aceitos.
- Valor inválido em `priority`, `monitoring_state`, `tags` ou `notes` marca só aquela linha como `invalid`.
- A exportação gera as colunas `domain, status, priority, priority_manual, monitoring_state, phase, expiration_at, current_holder, next_check_at, created_at, tags, notes`, com escape correto e proteção contra injeção de fórmulas (células iniciadas por `=`, `+`, `-`, `@`, TAB ou CR recebem `'` na frente; uma nota legítima que já começa com `'` seguido de um desses caracteres também recebe o marcador, para que a importação devolva exatamente o valor original). Esse CSV pode ser reimportado como está; domínios já monitorados voltam como `duplicate`.
- `priority_manual` diz se a prioridade foi fixada pelo usuário: a exportação grava `true` só para prioridades manuais, e a importação só fixa a prioridade (que deixa de ser recalculada pelo estado) quando a coluna é `true`. Em arquivos sem a coluna, uma `priority` informada continua valendo como manual. Assim, reimportar uma exportação não congela prioridades calculadas automaticamente.
- No painel, `/domains/import` (exige login) aceita uma lista colada (um domínio por linha ou CSV) ou um arquivo e mostra o relatório por linha; a lista de domínios traz os links "Importar", "Exportar CSV" e "Exportar JSON".

- No painel, a lista de domínios tem busca (domínio ou notas) e filtros por estado, prioridade e tag, mantidos na URL (`/domains?q=...&tag=...&status=...&priority=...`); as tags aparecem como chips e a página do domínio permite editar tags e notas. Todo texto de usuário é escapado.

- No painel, a página inicial `/` é o dashboard de estatísticas (exige login): cartões de totais, barras por estado, fase, prioridade e tag, gráficos de expirações por mês e de eventos dos últimos 30 dias (SVG gerado no servidor, sem JavaScript de terceiros) e listas de próximas expirações e liberações com link para cada domínio. A lista de domínios fica em `/domains` (item "Domínios" do menu).
