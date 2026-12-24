# Notas de versão

O projeto ainda não usa versões numeradas. As entradas seguem os pull requests mesclados na `main`, da mais recente para a mais antiga.

## Configurações na tela

- Configurações editáveis em `/settings` (resumo semanal, e-mail/SMTP sem a senha, DNS e SSL, URL pública), salvas no SQLite (migração v12, tabela `app_settings`). Precedência: valor salvo, variável de ambiente, padrão. Servidor e worker releem a cada requisição e a cada ciclo, o que elimina a divergência de DNS/SSL entre os dois. Segredos continuam só no ambiente. Novas rotas `GET`/`PUT /app-settings` e `POST /app-settings/test-email`; `apps/server` passou a depender do pacote `@domainhunter/notifications` (para o e-mail de teste).

## Fase 2

- Diff de WHOIS e RDAP: seção "Alterações observadas" na página do domínio e rota `GET /domains/:id/changes`, com instantâneos normalizados por consulta (migração v8, retenção de 50 por domínio).

- Resumo semanal por e-mail enviado pelo worker (`DOMAINHUNTER_WEEKLY_DIGEST_DAY` e `_HOUR`), idempotente por semana ISO, com `POST /digest/send` e botão em `/settings` (migração v9).

- Feed RSS de eventos (`GET /events.rss` na API e no painel) e métricas Prometheus (`GET /metrics`), com `DOMAINHUNTER_PUBLIC_URL` para os links do feed.

- Monitoramento de DNS opt-in (`DOMAINHUNTER_DNS_MONITOR`, `_INTERVAL_HOURS`, `_SERVERS`): registros A, AAAA, MX, NS, TXT e CNAME dos domínios ACTIVE, evento `DNS_CHANGED`, `GET /domains/:id/dns` e seção "DNS" na página do domínio (migração v10).

- Monitoramento de SSL opt-in (`DOMAINHUNTER_SSL_MONITOR`, `_INTERVAL_HOURS`): certificado dos domínios ACTIVE na porta 443, eventos `SSL_CHANGED`, `SSL_EXPIRING` (30, 14, 7 e 3 dias) e `SSL_INVALID`, `GET /domains/:id/ssl`, seção "Certificado SSL" na página do domínio e métrica `domainhunter_ssl_certificates` (migração v11).

## Logs e observabilidade

Antes, o projeto quase não registrava nada: respostas 4xx/5xx e falhas ao cadastrar um domínio não deixavam rastro em `docker logs`. Agora cada requisição HTTP, cada movimentação de domínio, cada job do worker e cada falha (com a causa real de erros de rede) viram uma linha de log estruturada.

Novidades:
- Logger compartilhado em `packages/domain-core` (`DOMAINHUNTER_LOG_LEVEL`, `DOMAINHUNTER_LOG_FORMAT`), com máscara automática de tokens, senhas e cookies.
- Access log no `server` e no `web`; log das chamadas do painel à API; log de login, 401/403 e gestão de tokens.
- O `automations` registra inicialização, início/fim/falha de cada job e resultado dos envios de notificação.
- O worker passou a tratar a falha de um ciclo (`worker.tick_failed`) em vez de deixar uma rejeição não tratada derrubar o processo.
- Rotação de logs no Compose (10 MB, 5 arquivos por serviço).

Não há mudança incompatível: sem as variáveis novas, o nível é `info` e o formato é texto. Veja [Logs e observabilidade](configuracao.md#logs-e-observabilidade).

## Autenticação por token na API (PR #2)

**Mudança incompatível.** A API passou a exigir `Authorization: Bearer` em todas as rotas, exceto `GET /health`. Servidor e painel recusam iniciar sem `DOMAINHUNTER_API_TOKEN`, e o Docker Compose exige a variável.

**Como atualizar:** gere um token (`openssl rand -base64 48`), defina-o no servidor e no painel e ajuste scripts e integrações para enviar o cabeçalho. Crie tokens individuais `read` ou `write` em `/settings/tokens`.

Novidades:
- Token de administração e tokens `dh_…` com escopo, expiração e revogação; o banco guarda só o hash SHA-256 (migração v7).
- Rotas `POST /api-tokens`, `GET /api-tokens` e `DELETE /api-tokens/:id`, e página `/settings/tokens` no painel.
- Limitador de falhas por IP (20 por minuto) que nunca bloqueia credencial válida, com memória limitada e `DOMAINHUNTER_TRUST_PROXY` opcional.
- `DOMAINHUNTER_API_AUTH=disabled` apenas para desenvolvimento, com aviso na inicialização.

## Evolução inspirada no Domain Locker (PR #1)

Funcionalidades:
- Avisos de expiração em várias antecedências (padrão 90, 30, 7 e 2 dias) (migração v2).
- Notas e tags por domínio, com busca e filtros na API e no painel (migração v3).
- Canais de notificação ntfy, Discord, Telegram e Apprise, além do e-mail.
- Preferências de alerta por evento, canal e domínio, com padrão global e ação em lote (migração v4).
- Exportação iCal de expirações e janelas de liberação.
- Importação e exportação em CSV e JSON, e cadastro em lote.
- Dashboard de estatísticas em `/` e `GET /stats`.
- Prioridade definida manualmente (migração v5).
- Limitador de consultas iniciais com pausa em `RATE_LIMIT`.
- Migrações de banco versionadas por `PRAGMA user_version`.

Correções feitas na revisão:
- O servidor agora recebe as variáveis dos canais de notificação, para a matriz de preferências refletir os canais ativos.
- Despacho de notificações com reserva atômica (`locked_at`) e novas tentativas com espera crescente e `Retry-After` (migração v6).
- O primeiro aviso de expiração não se perde mais quando o domínio já está dentro da janela.
- Domínio removido pode ser cadastrado de novo e é reativado.
- Lote e importação não estouram mais o tempo da requisição: as consultas iniciais vão para a fila.
- Proteção de fórmulas em CSV cobre TAB e CR, e a importação devolve o valor original das notas.
- Reimportar uma exportação não fixa mais prioridades calculadas (`priority_manual`).
- `claimNext` passou a respeitar `next_retry_at`.

## Limitações conhecidas

- Duas instâncias abrindo um banco novo ao mesmo tempo podem disputar a migração (sem `busy_timeout`).
- Após atualizar, um aviso de expiração já enviado pode ser repetido uma vez.
- Os feeds `.ics` e RSS exigem cookie ou token, então não pode ser assinado direto por apps de calendário que não enviam cabeçalhos.
- Falha parcial ao gravar tags em lote é reportada como `invalid`.
- `DELETE` das preferências de um domínio também apaga regras de canais hoje inativos.
- O limitador de consultas iniciais espaça por domínio novo, não por fonte.

## Próximas fases (não implementadas)

Preço máximo, uptime e subdomínios, multiusuário e SSO, internacionalização e outros TLDs.
