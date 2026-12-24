# Configuração e publicação

O arquivo [`.env.example`](../.env.example) lista as variáveis com comentários. O `pnpm` não carrega `.env`; exporte as variáveis no terminal ou use o Docker Compose.

## Configurar pela tela

Parte das opções pode ser editada em `/settings`, sem reiniciar: o valor salvo vale mais que a variável de ambiente, que vale mais que o padrão. Cada campo mostra a origem do valor ("definido aqui", "vindo do ambiente" ou "padrão") e o botão "Restaurar padrão do ambiente" remove a sobrescrita. Servidor e worker releem a configuração a cada requisição e a cada ciclo. As mesmas opções existem em `GET`/`PUT /app-settings`.

| Opção | Tela | Ambiente |
| --- | --- | --- |
| Resumo semanal: dia e hora | sim | `DOMAINHUNTER_WEEKLY_DIGEST_DAY`, `_HOUR` |
| E-mail: destinatário, servidor, porta, TLS, usuário, remetente | sim | `DOMAINHUNTER_NOTIFICATION_EMAIL_TO`, `DOMAINHUNTER_SMTP_HOST`, `_PORT`, `_SECURE`, `_USER`, `_FROM` |
| Monitoramento de DNS (liga, intervalo, servidores) e de SSL (liga, intervalo) | sim | `DOMAINHUNTER_DNS_MONITOR`, `_INTERVAL_HOURS`, `DOMAINHUNTER_DNS_SERVERS`, `DOMAINHUNTER_SSL_MONITOR`, `_INTERVAL_HOURS` |
| URL pública do painel (links do RSS) | sim | `DOMAINHUNTER_PUBLIC_URL` |
| Senha do SMTP, tokens e webhooks (`DOMAINHUNTER_SMTP_PASS`, `NTFY_TOKEN`, `NTFY_PASSWORD`, `DISCORD_WEBHOOK_URL`, `TELEGRAM_BOT_TOKEN`, `APPRISE_*`) | não (a tela só mostra "configurado" ou "não configurado") | sim |
| `DOMAINHUNTER_API_TOKEN`, `DOMAINHUNTER_PASSWORD`, `DOMAINHUNTER_DB_PATH`, `HOST`, `PORT`, `DOMAINHUNTER_TRUST_PROXY`, `DOMAINHUNTER_API_URL`, `DOMAINHUNTER_WORKER_ID`, `DOMAINHUNTER_POLL_MS`, `INITIAL_CHECK_MIN_INTERVAL_MS` | não | sim |

As sobrescritas ficam na tabela `app_settings` do SQLite (migração 12), que nunca guarda segredos. Para ter o e-mail de teste e os alertas funcionando, a senha do SMTP precisa estar no ambiente do `server` e do `automations`; o Compose já repassa as variáveis dos canais aos dois. Sem nada salvo, o comportamento é o das variáveis de ambiente, como antes.

## Variáveis de ambiente

### Essenciais

| Variável | Uso | Padrão |
| --- | --- | --- |
| `DOMAINHUNTER_API_TOKEN` | Token de administração da API (mínimo 32 caracteres, sem espaços). Obrigatório no servidor e no painel | nenhum |
| `DOMAINHUNTER_PASSWORD` | Senha do painel. Obrigatória no Compose; fora dele, sem valor vale `domainhunter`, **troque antes de expor** | `domainhunter` |
| `DOMAINHUNTER_API_AUTH` | `disabled` desliga a autenticação da API. Só para desenvolvimento local | ligada |
| `DOMAINHUNTER_PUBLIC_URL` | URL pública do painel (servidor da API); base dos links de `/events.rss`. Sem ela, os itens não têm link | vazio |
| `DOMAINHUNTER_VERSION` | Rótulo `version` de `domainhunter_build_info` (servidor da API) | `0.1.0` |
| `DOMAINHUNTER_TRUST_PROXY` | `true` usa o primeiro `X-Forwarded-For` como IP do cliente. Só atrás de proxy confiável | `false` |

### Processos e banco

| Variável | Uso | Padrão |
| --- | --- | --- |
| `DOMAINHUNTER_DB_PATH` | Arquivo SQLite compartilhado por servidor e worker | `data/domainhunter.sqlite` (`/data/domainhunter.sqlite` no Compose) |
| `DOMAINHUNTER_API_URL` | Endereço da API usado pelo painel | `http://127.0.0.1:3000` (`http://server:3000` no Compose) |
| `HOST`, `PORT` | Endereço e porta de escuta | `127.0.0.1`; `3000` (API) e `8080` (painel) |
| `WEB_PORT` | Porta local publicada pelo Compose | `6645` |
| `REGISTRO_BR_URL` | Base de links para o Registro.br | `https://registro.br/dominio/` |

### Worker

| Variável | Uso | Padrão |
| --- | --- | --- |
| `DOMAINHUNTER_POLL_MS` | Intervalo de leitura da fila | `5000` |
| `DOMAINHUNTER_WORKER_ID` | Identificador do worker nas reservas | `automations-1` |
| `INITIAL_CHECK_MIN_INTERVAL_MS` | Intervalo mínimo entre consultas iniciais; em `RATE_LIMIT` pausa 5 s, dobrando até 60 s | `500` |

### Canais de notificação

| Canal | Variáveis (obrigatórias em negrito) |
| --- | --- |
| E-mail | **`DOMAINHUNTER_NOTIFICATION_EMAIL_TO`**, **`DOMAINHUNTER_SMTP_HOST`**, `DOMAINHUNTER_SMTP_PORT` (587), `DOMAINHUNTER_SMTP_SECURE` (`false`), `DOMAINHUNTER_SMTP_USER`, `DOMAINHUNTER_SMTP_PASS`, `DOMAINHUNTER_SMTP_FROM` |
| ntfy | **`NTFY_URL`**, **`NTFY_TOPIC`**, `NTFY_TOKEN` ou `NTFY_USER` e `NTFY_PASSWORD` |
| Discord | **`DISCORD_WEBHOOK_URL`** |
| Telegram | **`TELEGRAM_BOT_TOKEN`**, **`TELEGRAM_CHAT_ID`**, `TELEGRAM_API_URL` |
| Apprise | **`APPRISE_API_URL`** e (**`APPRISE_URLS`** ou **`APPRISE_KEY`**), `APPRISE_TAG` |

### Monitoramento de DNS

Opt-in e leve: consulta A, AAAA, MX, NS, TXT e CNAME de cada domínio ACTIVE e avisa quando algo muda. Desligado por padrão.

| Variável | Função |
| --- | --- |
| `DOMAINHUNTER_DNS_MONITOR` | `true` liga o monitoramento. Defina no `automations` (quem consulta) e no `server` (para a API e o painel informarem que está ligado); o Compose já repassa aos dois |
| `DOMAINHUNTER_DNS_INTERVAL_HOURS` | Intervalo entre consultas de um mesmo domínio, em horas; padrão 24, mínimo 1 |
| `DOMAINHUNTER_DNS_SERVERS` | Servidores DNS separados por vírgula (`1.1.1.1,8.8.8.8`, porta opcional `ip:porta`); opcional, padrão os do sistema. Entradas inválidas são ignoradas com aviso |

Cada consulta tem tempo limite de 5 s e uma tentativa. Os jobs seguem a fila do worker e usam o mesmo espaçamento das consultas iniciais (`INITIAL_CHECK_MIN_INTERVAL_MS`), sem rajadas. Falha de consulta é repetida pela fila e nunca grava dados nem evento.

### Monitoramento de SSL

Opt-in e leve: lê o certificado de cada domínio ACTIVE na porta 443 e avisa quando ele muda, está perto de expirar ou não é confiável. Desligado por padrão. Só faz o handshake TLS (nenhum dado é enviado, nenhuma requisição HTTP).

| Variável | Função |
| --- | --- |
| `DOMAINHUNTER_SSL_MONITOR` | `true` liga o monitoramento. Defina no `automations` (quem consulta) e no `server` (para a API e o painel informarem que está ligado); o Compose já repassa aos dois |
| `DOMAINHUNTER_SSL_INTERVAL_HOURS` | Intervalo entre leituras de um mesmo domínio, em horas; padrão 24, mínimo 1 |

Cada leitura tem tempo limite de 8 s. Os jobs seguem a fila do worker (a mesma do DNS) e usam o mesmo espaçamento das consultas iniciais (`INITIAL_CHECK_MIN_INTERVAL_MS`). Domínio sem HTTPS vira "sem certificado" (sem evento); falha transitória é repetida pela fila e nunca altera o último instantâneo.

### Resumo semanal

O worker envia uma vez por semana um e-mail com expirações dos próximos 30 dias, janelas e liberações, mudanças de estado da semana, contagem por estado e notificações com falha. Usa o SMTP e o destinatário do canal de e-mail.

| Variável | Função |
| --- | --- |
| `DOMAINHUNTER_WEEKLY_DIGEST_DAY` | Dia da semana, de 0 (domingo) a 6 (sábado). Ausente ou vazio desliga o envio automático |
| `DOMAINHUNTER_WEEKLY_DIGEST_HOUR` | Hora de 0 a 23 no fuso America/Sao_Paulo; padrão 8 |

Valores inválidos desligam o resumo e registram um aviso no log do worker. No Compose, as duas variáveis chegam ao `automations`.

Um canal só é ativado quando todas as suas variáveis obrigatórias estão presentes. No Compose, elas são declaradas uma vez em `x-notification-env` e chegam ao `server` (que decide quais canais a matriz de preferências oferece) e ao `automations` (que entrega).

## Execução local

```bash
pnpm install
export DOMAINHUNTER_API_TOKEN="$(openssl rand -base64 48)"
pnpm dev          # painel :8080, API :3000 e worker
```

Requer Node 24 ou superior e pnpm 9 ou superior.

## Docker Compose

```bash
cp .env.example .env     # defina DOMAINHUNTER_PASSWORD e DOMAINHUNTER_API_TOKEN
docker compose up -d --build
```

O Compose recusa iniciar sem `DOMAINHUNTER_API_TOKEN` e `DOMAINHUNTER_PASSWORD`. O painel é publicado só em `127.0.0.1:${WEB_PORT:-6645}`; a API fica na rede interna. O volume `domainhunter-data` guarda o banco.

## Publicação atrás de proxy (exemplo: Dokploy/Traefik)

1. Crie um serviço Compose apontando para o repositório e para `./docker-compose.yml`.
2. Defina `DOMAINHUNTER_API_TOKEN` e `DOMAINHUNTER_PASSWORD` nas variáveis de ambiente do serviço (nunca no repositório).
3. Aponte o domínio para o serviço `web`, porta `8080`, com HTTPS.
4. Opcional: ative o deploy automático por webhook de push na `main`.
5. Se ligar `DOMAINHUNTER_TRUST_PROXY=true`, garanta que o proxy sobrescreva `X-Forwarded-For`.

Guarde a senha e o token em um gerenciador de senhas. Para trocá-los, altere as variáveis e faça um novo deploy.

## Logs e observabilidade

Os três serviços escrevem uma linha por evento no stdout (`debug` e `info`) ou no stderr (`warn` e `error`), então tudo aparece em `docker logs`:

```bash
docker logs -f domainhunter-web
docker logs -f domainhunter-server
docker logs -f domainhunter-automations
```

Formato de texto (padrão): `timestamp NÍVEL componente evento campo=valor ...`. Com `DOMAINHUNTER_LOG_FORMAT=json`, cada linha é um objeto JSON, pronto para Loki, ELK ou `jq`.

| Variável | Uso | Padrão |
| --- | --- | --- |
| `DOMAINHUNTER_LOG_LEVEL` | `debug`, `info`, `warn`, `error` ou `silent` | `info` |
| `DOMAINHUNTER_LOG_FORMAT` | `text` ou `json` | `text` |

O que é registrado:

- **Toda requisição HTTP** (`http.request`) no `server` e no `web`: método, caminho (sem query string), status e duração. 4xx saem como `warn` e 5xx como `error`; `GET /health` só aparece em `debug`.
- **Chamadas do painel à API** (`api.request.*`): status e duração; em falha de rede, a causa real (`cause`, `causeCode`, como `ENOTFOUND` ou `ECONNREFUSED`).
- **Domínios**: `domain.registered`, `domain.reactivated`, `domain.register.duplicate`, `domain.register.rejected`, `domain.register.failed` (painel), `domain.updated`, `domain.removed`, `domain.check.queued`, `domain.batch.done`, além de `initial_check.source_failed` (falha de cada provedor) e `initial_check.done`.
- **Jobs do worker**: `job.started`, `job.succeeded`, `job.failed_will_retry` (com `nextRetryAt`) e `job.failed`; envios em `notification.dispatch`; falhas de ciclo em `worker.tick_failed`.
- **Acesso**: `auth.login.success`, `auth.login.failed`, `auth.unauthorized` (com o motivo), `auth.forbidden`, `auth.blocked`, criação e revogação de tokens.
- **Erros inesperados** (`http.unexpected_error`, `process.unhandled_rejection`) incluem a stack.

Campos cujo nome contém `token`, `password`, `senha`, `secret`, `authorization`, `cookie` ou `api key` saem como `[redacted]` (identificadores como `tokenId` não). O Compose rotaciona os logs do container (10 MB, 5 arquivos).

Exemplo de falha ao cadastrar um domínio com a API inacessível:

```text
INFO  web domain.register.requested domain=exemplo.com.br
ERROR web api.request.network_error method=POST path=/domains apiUrl=http://server:3000 error="fetch failed" cause="getaddrinfo ENOTFOUND server" causeCode=ENOTFOUND
ERROR web domain.register.failed domain=exemplo.com.br apiStatus=0 apiCode=network_error
ERROR web http.request method=POST path=/domains status=502 durationMs=584
```

## Backup

Todo o estado está no arquivo SQLite (volume `domainhunter-data`). Copie-o com os processos parados, ou use `sqlite3 <arquivo> ".backup <destino>"`.
