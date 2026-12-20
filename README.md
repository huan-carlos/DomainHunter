# DomainHunter

Aplicação para acompanhar domínios `.br`. O painel permite cadastrar domínios, consultar o estado observado, ver o histórico de eventos, solicitar uma verificação, pausar o acompanhamento e configurar notificações.

O cadastro consulta WHOIS, RDAP e ISAVAIL do Registro.br. A disponibilidade só é confirmada por uma resposta válida do ISAVAIL. Erros de consulta preservam o último estado confirmado.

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

**Nenhuma variável de ambiente é obrigatória para testar localmente.** Sem `DOMAINHUNTER_PASSWORD`, o painel usa a senha padrão `domainhunter`; defina uma senha própria antes de permitir acesso de outras pessoas. A API não possui autenticação própria; mantenha-a acessível apenas na rede interna ou no endereço local.

## Configuração

O arquivo [`.env.example`](./.env.example) lista as variáveis disponíveis. Para usar uma variável na execução local com `pnpm dev`, exporte-a no terminal antes de iniciar os processos; o `pnpm` não carrega `.env` automaticamente.

| Cenário | Variáveis necessárias |
| --- | --- |
| Teste local com valores padrão | Nenhuma |
| Painel com senha própria | `DOMAINHUNTER_PASSWORD` |
| Docker Compose | `DOMAINHUNTER_PASSWORD` (obrigatória; o Compose recusa iniciar sem ela) |
| Alertas por e-mail | `DOMAINHUNTER_NOTIFICATION_EMAIL_TO`, `DOMAINHUNTER_SMTP_HOST` e `DOMAINHUNTER_SMTP_FROM`; usuário e senha se exigidos pelo servidor SMTP |

O servidor e o worker usam o mesmo caminho padrão para o banco local. No Docker Compose, o caminho compartilhado já está configurado. Assim, `DOMAINHUNTER_DB_PATH` só precisa ser definido se você escolher outro local de armazenamento.

| Variável | Uso |
| --- | --- |
| `DOMAINHUNTER_PASSWORD` | Senha do painel; obrigatória no Docker Compose; a sessão expira em 12 horas |
| `DOMAINHUNTER_DB_PATH` | Caminho do banco SQLite compartilhado pelo servidor e worker |
| `DOMAINHUNTER_API_URL` | Endereço da API usado pelo painel; padrão `http://127.0.0.1:3000` |
| `HOST` e `PORT` | Endereço e porta de escuta de cada processo |
| `INITIAL_CHECK_MIN_INTERVAL_MS` | Lido pelo worker: intervalo mínimo entre as consultas iniciais (jobs `INITIAL`, inclusive os enfileirados por lote e importação); padrão 500 ms. Ao receber `RATE_LIMIT` de uma fonte, o worker pausa 5 s (dobrando até 60 s) antes da próxima consulta; o domínio é mantido e o job é tentado de novo |
| `DOMAINHUNTER_POLL_MS` | Intervalo de consulta da fila pelo worker; padrão 5000 ms |
| `DOMAINHUNTER_NOTIFICATION_EMAIL_TO` | Destinatário dos alertas por e-mail |
| `DOMAINHUNTER_SMTP_*` | Configuração SMTP para envio por e-mail; sem host, os alertas ficam apenas no painel |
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
docker compose up -d --build
```

O Compose inicia painel, API e worker. O painel é publicado somente em `127.0.0.1:6645` por padrão; altere `WEB_PORT` se necessário. Para acesso externo, configure um proxy reverso com HTTPS apontando para essa porta. A API fica na rede interna do Compose. O volume `domainhunter-data` conserva o banco entre reinicializações.

## Verificação

```bash
bash scripts/verify.sh
```

O script instala dependências com o lockfile, verifica os tipos em todos os pacotes e executa os testes. A integração contínua roda o mesmo comando em pushes e pull requests.

## API

| Método e rota | Função |
| --- | --- |
| `GET /health` | Estado do servidor |
| `POST /domains` | Cadastra um domínio `.br` e executa a consulta inicial. Um domínio removido anteriormente é reativado (mesmo `id`, monitoramento reiniciado, tags e notas substituídas, histórico de eventos preservado) |
| `POST /domains/batch` | Cadastra até 200 domínios: corpo `{ "domains": ["a.com.br", ...] }`. Responde 200 com `results`, um item por domínio: `{ domain, status: "created" \| "duplicate" \| "invalid", id?, error? }`. Um item inválido ou duplicado não impede os demais; o cadastro é imediato: as consultas iniciais não rodam na requisição, ficam enfileiradas como jobs `INITIAL` e o worker as executa espaçadas (veja `INITIAL_CHECK_MIN_INTERVAL_MS`), então os domínios aparecem com estado `UNKNOWN` até o worker consultá-los. Domínios removidos são reativados |
| `POST /domains/import` | Importa a partir do corpo cru (máx. 1 MB) em `text/csv` ou `application/json` (array de strings ou de objetos com `domain`, `priority`, `monitoring_state`, `tags`, `notes`). Mesmo relatório (e mesmo cadastro imediato com consultas enfileiradas) do lote, com `line` para CSV. Veja o formato abaixo |
| `GET /domains/export?format=csv\|json` | Exporta todos os domínios não removidos (padrão `csv`) como anexo (`Content-Disposition: attachment`). O arquivo pode ser reimportado |
| `GET /domains` | Lista domínios acompanhados, com `tags` e `notes`. Filtros combináveis na query string: `q` (trecho do domínio ou das notas), `tag` (repetível; o domínio precisa ter todas), `status`, `priority`, `monitoringState`; ordenação com `sort` (`domain`, `expiration_at`, `next_check_at`, `created_at`) e `order` (`asc` ou `desc`; valores nulos ficam no fim). Valor inválido responde 400 com `message` explicando o erro. Exemplo: `/domains?tag=cliente&priority=HIGH&sort=expiration_at&order=asc` |
| `GET /tags` | Lista as tags em uso com a contagem de domínios: `{ "tags": [{ "name": "cliente", "count": 3 }] }` |
| `GET /stats` | Números do dashboard em JSON: `generatedAt` (ISO 8601), `totals` (`domains`, `active`, `paused`, `available`), `byStatus`, `byPhase` (A a E) e `byPriority` (todas as chaves, com zero quando vazio), `byTag` (10 mais usadas), `upcomingExpirations` e `upcomingReleases` (10 mais próximas, com `daysLeft` e `daysUntilStart`), `expirationTimeline` (12 meses a partir do atual, `{ month: "2026-08", count }`) e `recentActivity` (30 dias, `{ date, total, critical, high }`). Considera só domínios não removidos e usa consultas agregadas (`GROUP BY`) |
| `GET /domains/:id` | Consulta um domínio |
| `GET /domains/:id/timeline` | Lista seus eventos |
| `POST /domains/:id/check` | Enfileira uma consulta manual |
| `PATCH /domains/:id` | Aceita `monitoringState` (`ACTIVE` ou `PAUSED`), `tags` (lista que substitui o conjunto) e `notes` (texto ou `null`), juntos ou separados. Tags: até 10 por domínio, 1 a 32 caracteres (letras, números, hífen e underscore), normalizadas em minúsculas. Notas: até 2000 caracteres. Entrada inválida responde 400 |
| `DELETE /domains/:id` | Remove o acompanhamento |
| `GET /notifications` | Lista notificações do painel |
| `GET /calendar.ics` | Exporta um calendário iCalendar (`text/calendar`) com um evento de dia inteiro por expiração (com alarmes nas antecedências configuradas) e por janela de liberação (candidaturas e resultado). Domínios pausados entram; removidos não. Use `?domain=<id>` para um domínio só. O painel serve o mesmo conteúdo em `/calendar.ics` (exige login) e oferece o link "Exportar calendário (.ics)" na lista e na página do domínio |
| `GET /settings` | Consulta as configurações de notificação (e-mail, `expirationNoticeDays` como inteiro com a maior antecedência, para compatibilidade, e `expirationNoticeDaysList` com a lista completa, padrão `[90, 30, 7, 2]`) |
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
