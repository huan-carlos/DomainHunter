# Arquitetura

## Visão geral

```text
navegador ──► apps/web (SSR, sessão) ──Bearer──► apps/server (API HTTP) ──┐
scripts   ───────────────────────────Bearer──────►                        ├─► SQLite (arquivo único)
                                       apps/automations (worker) ─────────┘
                                          └─► WHOIS / RDAP / ISAVAIL / listas de liberação
                                          └─► e-mail, ntfy, Discord, Telegram, Apprise
```

O servidor e o worker compartilham o mesmo arquivo SQLite (`DOMAINHUNTER_DB_PATH`). O worker acessa apenas o banco e não usa a API. O painel fala com a API enviando o token de administração, que nunca chega ao navegador.

## Estrutura do monorepo

| Diretório | Conteúdo |
| --- | --- |
| `apps/server` | API HTTP em `node:http`. `src/http/app.ts` (rotas), `src/http/auth.ts` (autenticação e limitador), `src/application/` (cadastro, lote, importação e exportação, consultas, CSV), `src/domain/br-domain.ts` (validação de `.br`) |
| `apps/web` | Painel SSR. Uma `*-page.ts` por tela, `design-system.ts` (CSS e componentes), `api.ts` (cliente da API), `auth.ts` (sessão) |
| `apps/automations` | `worker.ts` (fila de consultas e entregas), `release-scan.ts` (listas de liberação), `initial-check-limiter.ts` (espaçamento e pausa em `RATE_LIMIT`) |
| `packages/domain-core` | Entidades, máquina de estados, política de frequência, eventos, preferências, tags, estatísticas, iCal, tokens e o banco (conexão, migrações) |
| `packages/providers` | Clientes `whois`, `rdap`, `isavail` e `release`, cada um com contrato em `*-provider.ts` |
| `packages/notifications` | Orquestração de envio, deduplicação, e-mail (SMTP e mock), webhooks |

Tecnologias: Node 24, TypeScript (execução com `--experimental-strip-types`), `node:sqlite`, `node:test`, nodemailer. Sem ORM e sem framework HTTP.

## Fluxo de uma consulta

1. O cadastro grava o domínio e enfileira um job `INITIAL` em `scheduled_jobs`.
2. O worker reserva o job, consulta as fontes (respeitando o intervalo mínimo) e passa o resultado à máquina de estados.
3. A máquina de estados devolve o novo estado e os eventos; o motor de eventos grava a trilha em `domain_events`.
3a. Para cada fonte cadastral (WHOIS, RDAP) que respondeu com sucesso, o instantâneo normalizado é gravado em `domain_snapshots` só se diferir do último da mesma fonte; falha de consulta não grava nada.
3b. Com `DOMAINHUNTER_DNS_MONITOR=true`, o worker agenda um job `DNS` por domínio ACTIVE a cada intervalo (`dns_snapshots`, migração 10). O job usa o provider `node:dns/promises` (tempo limite de 5 s, uma tentativa), compara os registros ordenados com o último instantâneo e só grava se mudou; a primeira leitura é linha de base sem evento, uma mudança gera `DNS_CHANGED` (prioridade média) e falha não grava nada. O DNS nunca altera o estado do domínio.
3c. Com `DOMAINHUNTER_SSL_MONITOR=true`, o mesmo agendador cria um job `SSL` por domínio ACTIVE a cada intervalo (`ssl_snapshots`, migração 11). O job abre uma conexão TLS na porta 443 (SNI, tempo limite de 8 s, `rejectUnauthorized: false` só para ler o certificado; a confiança vem de `authorized`), compara o fingerprint SHA-256 com o último instantâneo e só grava se mudou ou se a confiança mudou. Certificado novo gera `SSL_CHANGED` (baixa), certificado não confiável gera `SSL_INVALID` (média, uma vez por fingerprint) e a proximidade do fim da validade gera `SSL_EXPIRING` (30, 14, 7 e 3 dias; alta aos 7 e 3; uma vez por domínio, fingerprint e antecedência). Domínio sem HTTPS (conexão recusada, tempo esgotado, sem TLS) grava "sem certificado" sem evento; erro transitório não grava nada. O SSL nunca altera o estado do domínio.
4. A política de frequência calcula `next_check_at` pela fase (A a E).
5. Para cada evento notificável, as preferências decidem os canais; o serviço de notificações cria registros deduplicados, reserva o envio e entrega com novas tentativas.

## Configurações salvas na tela

`resolveSetting(chave, db, env)` devolve `{ value, source }` com a precedência valor salvo (`db`), variável de ambiente (`env`) e padrão (`default`). O servidor e o worker montam, a cada requisição e a cada ciclo (sem cache), um ambiente efetivo (`effectiveEnv`) com os valores salvos sobrepostos às variáveis; os leitores de configuração já existentes (SMTP, resumo semanal, DNS, SSL, URL pública) continuam os mesmos. O worker reconstrói o serviço de notificações e o do resumo quando SMTP, destinatário ou agenda mudam. Segredos (senha SMTP, tokens, webhooks) ficam só no ambiente e não existem no registro de chaves.

## Banco de dados

Migrações em `packages/domain-core/src/db/migrations.ts`, controladas por `PRAGMA user_version`:

| Versão | Nome | O que faz |
| --- | --- | --- |
| 1 | `baseline` | Tabelas `release_processes`, `domain_watches`, `domain_events`, `scheduled_jobs`, `notifications`, `notification_settings` |
| 2 | `notification_settings_notice_days_list` | Lista de antecedências de aviso (padrão `90,30,7,2`) |
| 3 | `domain_notes_and_tags` | Notas, `tags` e `domain_watch_tags` |
| 4 | `notification_preferences` | Preferências por evento, canal e escopo |
| 5 | `domain_watch_priority_manual` | Prioridade fixada manualmente |
| 6 | `notification_dispatch_reservation_and_backoff` | `locked_at` e `next_attempt_at` para reserva e espera entre tentativas |
| 7 | `api_tokens` | Tokens de API (hash, prefixo, escopo, expiração, uso, revogação) |
| 8 | `domain_snapshots` | Instantâneos normalizados de WHOIS/RDAP por domínio e fonte, para o diff de alterações (máximo de 50 por domínio) |
| 9 | `weekly_digest` | `weekly_digests` (semana ISO já enviada, reserva, tentativas e espera) e `digest_requests` (pedidos de envio manual feitos pela API) |
| 10 | `dns_snapshots` | Instantâneos de DNS por domínio (registros A, AAAA, MX, NS, TXT e CNAME normalizados em JSON; máximo de 50 por domínio) |
| 11 | `ssl_snapshots` | Instantâneos do certificado SSL por domínio (fingerprint, emissor, assunto, SANs, validade, confiança; fingerprint nulo = sem certificado; máximo de 50 por domínio) |
| 12 | `app_settings` | Sobrescritas de configuração feitas na tela (`key` primária, `value` em texto, `updated_at`). Só aceita as chaves do registro em `packages/domain-core/src/app-settings`, nenhuma delas secreta |

As migrações rodam na abertura do banco e nunca são reescritas; mudanças novas entram como uma nova versão.

## Decisões importantes

- **Disponibilidade só pelo ISAVAIL.** WHOIS e RDAP informam titular e datas, mas não confirmam disponibilidade.
- **Erro não muda estado.** Uma falha de consulta gera `CHECK_FAILED` e preserva o último estado confirmado.
- **Falha fechada na autenticação.** Sem `DOMAINHUNTER_API_TOKEN` válido, API e painel recusam iniciar.
- **Envio reservado antes de sair.** Evita notificações duplicadas com ciclos sobrepostos.
- **Painel nunca silenciado em alertas críticos.** Protege contra regras de preferência feitas por engano.
